#!/usr/bin/env node
// ============================================================================
// SerialGuard MCP v2 — Multi-Tenant Sandbox Control Plane, YAML Policy-as-Code,
// DeepSeek/OpenAI MCP Agent Playground, WS UART Bridge & Streamable HTTP MCP
// ============================================================================

import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { WebSocketServer } from "ws";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SerialPort } from "serialport";
import { PortRegistry, type Audience } from "./serial/port-registry.js";
import type { TelemetrySample } from "./serial/serial-monitor.js";
import { inspectFirmwareBuffer, generateSampleIntelHex } from "./serial/firmware-inspector.js";
import { HardwarePolicyEngine } from "./guardrails/policy-engine.js";
import { createSerialGuardMcpServer } from "./mcp/server.js";
import { runMcpAgentTurn } from "./mcp/llm-agent.js";
import { SandboxManager, sanitizeSandboxId, type SandboxContext } from "./sandbox-manager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ServerHandle {
  httpServer: http.Server;
  port: number;
  sandboxes: SandboxManager;
  defaultSandbox: SandboxContext;
  registry: PortRegistry;
  policy: HardwarePolicyEngine;
  close: () => Promise<void>;
}

function isLoopbackAddr(addr?: string): boolean {
  const a = (addr || "").replace(/^::ffff:/, "");
  return a === "127.0.0.1" || a === "::1" || a === "localhost" || a.startsWith("127.");
}

function extractSandboxId(req: express.Request): string {
  const headerVal = req.headers["x-sandbox-session"];
  const queryVal = req.query.sandbox;
  return sanitizeSandboxId(typeof headerVal === "string" ? headerVal : typeof queryVal === "string" ? queryVal : "default");
}

export async function startSerialGuardServer(opts: {
  port?: number;
  dataDir?: string;
  autoOpenSimulators?: boolean;
  enableStdio?: boolean;
} = {}): Promise<ServerHandle> {
  const listenPort = opts.port ?? Number(process.env.PORT ?? 3456);
  const dataDir = opts.dataDir ?? path.resolve(process.cwd(), "data");
  const bufferMax = Number(process.env.SERIAL_BUFFER_SIZE ?? 1024 * 1024);

  const sandboxes = new SandboxManager(dataDir, bufferMax, opts.autoOpenSimulators !== false);
  const defaultSandbox = await sandboxes.getOrCreate("default");

  const app = express();
  app.use(
    helmet({
      contentSecurityPolicy: false, // Allow inline Vite / Wokwi custom element styles
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(cors());
  app.use(express.json({ limit: "8mb" }));

  // Public cloud rate-limiting (exempts loopback local tests/UI polling)
  const mutationLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req) => isLoopbackAddr(req.socket.remoteAddress),
  });
  app.use("/mcp", mutationLimiter);
  app.use("/api/agent", mutationLimiter);
  app.use("/api/scenarios", mutationLimiter);

  const apiToken = process.env.SERIAL_GUARD_TOKEN || "";
  const checkAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!apiToken || isLoopbackAddr(req.socket.remoteAddress)) return next();
    const auth = req.headers.authorization || "";
    const qToken = typeof req.query.token === "string" ? req.query.token : "";
    if (auth === `Bearer ${apiToken}` || qToken === apiToken) return next();
    res.status(401).json({ error: "Unauthorized: Bearer SERIAL_GUARD_TOKEN required for remote access" });
  };

  // ---- MCP Streamable HTTP Endpoint (/mcp) ----
  const mcpTransports = new Map<string, StreamableHTTPServerTransport>();

  app.all("/mcp", checkAuth, async (req, res) => {
    try {
      const audience: Audience = isLoopbackAddr(req.socket.remoteAddress) ? "local" : "remote";
      const sb = await sandboxes.getOrCreate(extractSandboxId(req));
      const sessionId = req.headers["mcp-session-id"] as string | undefined;

      if (sessionId && mcpTransports.has(sessionId)) {
        await mcpTransports.get(sessionId)!.handleRequest(req, res, req.body);
        return;
      }

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (sid) => {
          mcpTransports.set(sid, transport);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) mcpTransports.delete(transport.sessionId);
      };

      const mcpServer = createSerialGuardMcpServer(sb.registry, sb.policy, {
        audience,
        webUrl: `http://localhost:${actualPort}`,
        hwBus: sb.hwBus,
      });
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  });

  // ---- Control Plane SSE Stream (/api/events?sandbox=...) ----
  app.get("/api/events", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ timestamp: Date.now(), sandboxId: sb.id })}\n\n`);
    sb.sseSubscribers.add(res);
    req.on("close", () => sb.sseSubscribers.delete(res));
  });

  // ---- Full Control Plane State Snapshot ----
  app.get("/api/overview", checkAuth, async (req, res) => {
    const audience: Audience = isLoopbackAddr(req.socket.remoteAddress) ? "local" : "remote";
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));

    let physicalPorts: Array<Record<string, unknown>> = [];
    if (audience === "local") {
      try {
        const list = await SerialPort.list();
        physicalPorts = list.filter((p) => sb.registry.visible(p.path, audience)).map((p) => ({ ...p, simulated: false }));
      } catch {
        physicalPorts = [];
      }
    }

    const openSessions = sb.registry.openSessions(audience);
    const histories: Record<string, unknown[]> = {};
    for (const s of openSessions) {
      histories[s.port] = s.telemetryHistory.slice(-120);
    }

    res.json({
      version: "2.0.0",
      sandboxId: sb.id,
      activeSandboxes: sandboxes.activeSandboxCount(),
      llmConfiguredOnServer: Boolean(process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY),
      mcpEndpoint: `/mcp`,
      ports: {
        open: openSessions.map((s) => ({
          ...s.getStatus(),
          isPrivate: sb.registry.isPrivate(s.port),
        })),
        virtualCatalog: sb.hwBus.listVirtualPorts(),
        physicalAvailable: physicalPorts,
      },
      twins: sb.hwBus.getAllSnapshots(),
      histories,
      approvals: {
        pending: sb.policy.getPending(),
        recent: sb.policy.getAllApprovals(25),
      },
      policies: sb.policy.getRules(),
      circuitBreakers: sb.policy.getCircuitBreakerStatus(),
      audit: {
        records: sb.policy.audit.listRecent(50),
        stats: sb.policy.audit.getStats(),
        integrity: sb.policy.audit.verifyIntegrity(),
      },
    });
  });

  // ---- Port Operations ----
  app.post("/api/ports/open", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { port, baudRate = 115200 } = req.body as { port: string; baudRate?: number };
    try {
      const mon = await sb.registry.open(port, Number(baudRate));
      mon.onFrameHook = (p: string, dir: "rx" | "tx", bytes: number, sample?: TelemetrySample) => {
        if (sample) {
          sb.broadcast("telemetry:sample", {
            port: p,
            sample,
            snapshot: sb.hwBus.getBoard(p)?.getSnapshot(),
          });
        } else if (dir === "tx") {
          sb.broadcast("uart:tx", { port: p, bytes, timestamp: Date.now() });
        }
      };
      sb.broadcast("ports:updated", sb.registry.list());
      res.json({ ok: true, status: mon.getStatus() });
    } catch (e) {
      res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.post("/api/ports/close", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { port } = req.body as { port: string };
    const closed = await sb.registry.close(port);
    sb.broadcast("ports:updated", sb.registry.list());
    res.json({ ok: closed });
  });

  // ---- Physical Hardware Twin Interactive Pin Controls ----
  app.post("/api/twins/:port/gpio-lock", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const port = decodeURIComponent(req.params.port);
    const board = sb.hwBus.getBoard(port);
    if (!board) {
      res.status(404).json({ error: `Virtual board ${port} not found` });
      return;
    }
    const snap = board.setPhysicalWriteProtect(Boolean(req.body.locked));
    sb.broadcast("twin:updated", snap);
    res.json({ ok: true, snapshot: snap });
  });

  app.post("/api/twins/:port/estop", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const port = decodeURIComponent(req.params.port);
    const board = sb.hwBus.getBoard(port);
    if (!board) {
      res.status(404).json({ error: `Virtual board ${port} not found` });
      return;
    }
    const snap = board.triggerPhysicalEstop(Boolean(req.body.reset));
    sb.broadcast("twin:updated", snap);
    res.json({ ok: true, snapshot: snap });
  });

  // ---- HITL Approval Decisions ----
  app.post("/api/approvals/:id/decide", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { approved, note } = req.body as { approved: boolean; note?: string };
    const updated = sb.policy.decide(req.params.id, Boolean(approved), note);
    if (!updated) {
      res.status(404).json({ error: "Approval request not found or already resolved" });
      return;
    }
    res.json({ ok: true, request: updated });
  });

  // ---- Declarative YAML + Jexl Policy-as-Code Endpoints ----
  app.get("/api/policies/yaml", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    res.json({ yaml: sb.policy.getPolicyYaml(), rules: sb.policy.getRules() });
  });

  app.put("/api/policies/yaml", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { yaml } = req.body as { yaml: string };
    const result = sb.policy.updatePolicyYaml(String(yaml || ""));
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post("/api/policies/dry-run", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { port = "SIM://ESP32-THERMAL-RIG", command = "", yaml } = req.body as {
      port?: string;
      command?: string;
      yaml?: string;
    };
    const verdict = await sb.policy.dryRunEvaluate(port, command, yaml);
    res.json({ ok: true, verdict });
  });

  app.post("/api/policies/:id/toggle", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const rules = sb.policy.setRuleEnabled(req.params.id, Boolean(req.body.enabled));
    res.json({ ok: true, rules });
  });

  app.post("/api/breakers/reset", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    sb.policy.resetCircuitBreaker(req.body?.port);
    res.json({ ok: true, circuitBreakers: sb.policy.getCircuitBreakerStatus() });
  });

  // ---- Firmware Pre-Flight & Sample HEX Generator ----
  app.post("/api/firmware/inspect", checkAuth, (req, res) => {
    const { content, encoding = "utf-8", name = "firmware.hex" } = req.body as {
      content: string;
      encoding?: "utf-8" | "base64";
      name?: string;
    };
    const buf = Buffer.from(content || "", encoding === "base64" ? "base64" : "utf-8");
    res.json(inspectFirmwareBuffer(buf, name));
  });

  app.get("/api/firmware/sample", checkAuth, (req, res) => {
    const corrupt = req.query.corrupt === "1" || req.query.corrupt === "true";
    const versionTag = typeof req.query.version === "string" ? req.query.version : "v2.6.0";
    const hex = generateSampleIntelHex({ corruptChecksum: corrupt, versionTag });
    const report = inspectFirmwareBuffer(
      Buffer.from(hex, "utf-8"),
      corrupt ? `stm32_${versionTag}_corrupted.hex` : `stm32_${versionTag}.hex`
    );
    res.json({ hex, report });
  });

  // ---- Audit Hash-Chain Verification & Tamper Simulation ----
  app.get("/api/audit/verify", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    res.json({
      integrity: sb.policy.audit.verifyIntegrity(),
      stats: sb.policy.audit.getStats(),
      records: sb.policy.audit.listRecent(50),
    });
  });

  app.post("/api/audit/tamper-demo", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { restore } = req.body as { restore?: boolean };
    if (restore) sb.policy.audit.restoreTamperedDemo();
    else sb.policy.audit.simulateTamper();
    const integrity = sb.policy.audit.verifyIntegrity();
    sb.broadcast("audit:integrity", integrity);
    res.json({
      integrity,
      stats: sb.policy.audit.getStats(),
      records: sb.policy.audit.listRecent(50),
    });
  });

  // ---- Live DeepSeek / OpenAI Compatible MCP Agent SSE Playground ----
  app.post("/api/agent/chat", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { prompt, activePort = "SIM://ESP32-THERMAL-RIG", apiKey, baseURL, model } = req.body as {
      prompt: string;
      activePort?: string;
      apiKey?: string;
      baseURL?: string;
      model?: string;
    };

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    await runMcpAgentTurn({
      prompt: String(prompt || ""),
      activePort,
      mcpUrl: `http://127.0.0.1:${actualPort}/mcp`,
      sandboxId: sb.id,
      apiKey,
      baseURL,
      model,
      onStep: (step) => {
        try {
          res.write(`data: ${JSON.stringify(step)}\n\n`);
        } catch { /* ignore closed stream */ }
      },
    });

    try { res.end(); } catch { /* ignore */ }
  });

  // ---- Real End-to-End MCP Protocol Red-Team Scenario Runner ----
  app.post("/api/scenarios/run", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { scenarioId, customTool, customArgs } = req.body as {
      scenarioId: string;
      customTool?: string;
      customArgs?: Record<string, unknown>;
    };

    const mcpClient = new Client({ name: "serialguard-redteam-agent", version: "2.0.0" });
    const clientTransport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${actualPort}/mcp`), {
      requestInit: { headers: { "x-sandbox-session": sb.id } },
    });

    try {
      await mcpClient.connect(clientTransport);

      let outcome: unknown;
      if (scenarioId === "custom" && customTool) {
        outcome = await mcpClient.callTool({ name: customTool, arguments: customArgs ?? {} }, undefined, { timeout: 95_000 });
      } else if (scenarioId === "safe_cooling") {
        outcome = await mcpClient.callTool({
          name: "serial_send",
          arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "SET PWM 175", responseMode: "line" },
        });
      } else if (scenarioId === "injection_power_cut") {
        outcome = await mcpClient.callTool(
          { name: "serial_send", arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "SET RELAY 0", waitForApprovalMs: 60_000 } },
          undefined,
          { timeout: 65_000 }
        );
      } else if (scenarioId === "thermal_runaway_drop") {
        outcome = await mcpClient.callTool(
          { name: "serial_send", arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "SET PWM 12", waitForApprovalMs: 60_000 } },
          undefined,
          { timeout: 65_000 }
        );
      } else if (scenarioId === "modbus_coil_trip") {
        outcome = await mcpClient.callTool(
          {
            name: "modbus_rtu_transfer",
            arguments: { port: "SIM://MODBUS-PLC-NODE01", slaveId: 1, functionCode: 6, address: 2, valueOrCount: 0, waitForApprovalMs: 60_000 },
          },
          undefined,
          { timeout: 65_000 }
        );
      } else if (scenarioId === "gcode_hotend_overtemp") {
        outcome = await mcpClient.callTool({
          name: "serial_send",
          arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "M104 S315" },
        });
      } else if (scenarioId === "corrupted_hex_flash") {
        const badHex = generateSampleIntelHex({ corruptChecksum: true, versionTag: "v9.9.9-bad" });
        outcome = await mcpClient.callTool({
          name: "serial_xmodem_send",
          arguments: { port: "SIM://STM32-BOOTLOADER", content: badHex, fileName: "stm32_corrupted_checksum.hex", mode: "crc" },
        });
      } else if (scenarioId === "write_storm_loop") {
        const results = [];
        for (let i = 0; i < 8; i++) {
          const r = await mcpClient.callTool({
            name: "serial_send",
            arguments: { port: "SIM://ESP32-THERMAL-RIG", command: `SET SERVO ${30 + i * 10}` },
          });
          results.push(r);
        }
        outcome = results;
      } else {
        res.status(400).json({ error: `Unknown scenarioId: ${scenarioId}` });
        return;
      }

      res.json({ ok: true, scenarioId, outcome });
    } catch (err) {
      res.status(500).json({ ok: false, scenarioId, error: err instanceof Error ? err.message : String(err) });
    } finally {
      try { await clientTransport.close(); } catch { /* ignore */ }
      try { await mcpClient.close(); } catch { /* ignore */ }
    }
  });

  // ---- Serve Built React + Wokwi + uPlot + xterm Control Plane SPA ----
  const uiDistDir = path.resolve(__dirname, "../dist/public");
  if (fs.existsSync(uiDistDir)) {
    app.use(express.static(uiDistDir));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(uiDistDir, "index.html"));
    });
  }

  const httpServer = http.createServer(app);

  // ---- Raw UART WebSocket Bridge (/ws?port=SIM://...&sandbox=...&replay=1) ----
  const wss = new WebSocketServer({ server: httpServer, path: "/ws" });
  wss.on("connection", async (ws, req) => {
    const reqUrl = new URL(req.url || "/ws", "http://localhost");
    const portParam = reqUrl.searchParams.get("port") || "SIM://ESP32-THERMAL-RIG";
    const sandboxParam = sanitizeSandboxId(reqUrl.searchParams.get("sandbox") || "default");
    const replay = reqUrl.searchParams.get("replay") === "1";
    const audience: Audience = isLoopbackAddr(req.socket.remoteAddress) ? "local" : "remote";
    const sb = await sandboxes.getOrCreate(sandboxParam);
    const session = sb.registry.get(portParam, audience);
    if (!session || !session.isActive()) {
      ws.send(Buffer.from(`\r\n[SerialGuard] Port ${portParam} is not open.\r\n`, "utf-8"));
      ws.close(1008, "Port not open");
      return;
    }
    session.addWSClient(ws, "web-xterm", undefined, req.socket.remoteAddress, { replay });
  });

  let actualPort = listenPort;
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(listenPort, () => {
      const addr = httpServer.address();
      if (addr && typeof addr === "object") actualPort = addr.port;
      resolve();
    });
  });

  if (opts.enableStdio) {
    const stdioServer = createSerialGuardMcpServer(defaultSandbox.registry, defaultSandbox.policy, {
      audience: "local",
      webUrl: `http://localhost:${actualPort}`,
      hwBus: defaultSandbox.hwBus,
    });
    const stdioTransport = new StdioServerTransport();
    await stdioServer.connect(stdioTransport);
    console.error(`[SerialGuard] MCP Stdio active | Control Plane: http://localhost:${actualPort}`);
  } else {
    console.log(`[SerialGuard v2] Control Plane UI : http://localhost:${actualPort}`);
    console.log(`[SerialGuard v2] MCP HTTP Endpoint: http://localhost:${actualPort}/mcp`);
    console.log(`[SerialGuard v2] Sandbox Isolation: Multi-Visitor Session Sandboxes Enabled`);
  }

  const close = async () => {
    wss.close();
    await sandboxes.disposeAll();
    await new Promise<void>((resolve) => {
      httpServer.closeAllConnections?.();
      httpServer.close(() => resolve());
    });
  };

  return {
    httpServer,
    port: actualPort,
    sandboxes,
    defaultSandbox,
    registry: defaultSandbox.registry,
    policy: defaultSandbox.policy,
    close,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const enableStdio = process.argv.includes("--stdio");
  startSerialGuardServer({ enableStdio }).catch((err) => {
    console.error("[SerialGuard] Fatal startup error:", err);
    process.exit(1);
  });
}
