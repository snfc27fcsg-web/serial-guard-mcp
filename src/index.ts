#!/usr/bin/env node
// ============================================================================
// SerialGuard Enterprise OT AI Firewall & SCADA Control Plane v3.0
// - Native ACID `node:sqlite` WAL Store (Assets, Tags, RBAC Keys, Webhooks)
// - Real IEEE Modbus TCP Server & Poller (`modbus-serial`) + Embedded Aedes MQTT
// - 60-Second Pre-Execution Digital Twin ODE Physics Validator
// - Feishu / DingTalk / WeCom / Slack Out-of-Band Approval Webhooks
// - CNCF Prometheus `/metrics` OpenMetrics Endpoint
// - 19-Tool MCP Server (Streamable HTTP `/mcp` + Stdio) & Multi-Visitor Sandboxes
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
import {
  EnterpriseSqliteStore,
  type RbacRole,
  type IndustrialAsset,
  type AssetTagDefinition,
  type WebhookProvider,
} from "./enterprise/sqlite-store.js";
import { EnterpriseMetricsRegistry } from "./enterprise/prometheus-metrics.js";
import { EnterpriseWebhookNotifier } from "./enterprise/webhook-notifier.js";
import { IndustrialFieldbusRuntime } from "./enterprise/fieldbus-runtime.js";
import { HealthRegistry } from "./enterprise/health-check.js";
import { GracefulShutdown } from "./observability/shutdown.js";
import { logger } from "./observability/logger.js";
import { config, configSummary } from "./config/index.js";
import { initOpenTelemetry, shutdownOpenTelemetry } from "./observability/tracing.js";
import { requestContextMiddleware } from "./observability/request-context.js";
import { notFoundHandler, errorHandler } from "./observability/error-handler.js";
import { buildOpenApiDocument } from "./openapi/registry.js";
import { LlmCostGuard } from "./enterprise/llm-cost-guard.js";
import { XpiaGuard } from "./enterprise/xpia-guard.js";
import { DecisionReplayer } from "./enterprise/decision-replayer.js";
import { UpstreamMcpProxyManager } from "./enterprise/upstream-proxy.js";
import { ManualRagService } from "./enterprise/manual-rag.js";

// CNCF OpenTelemetry must initialize before any HTTP/Express module loads
initOpenTelemetry("serial-guard-mcp", config.sentry.release);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ServerHandle {
  httpServer: http.Server;
  port: number;
  modbusTcpPort: number;
  mqttBrokerPort: number;
  enterpriseStore: EnterpriseSqliteStore;
  fieldbus: IndustrialFieldbusRuntime;
  metrics: EnterpriseMetricsRegistry;
  sandboxes: SandboxManager;
  defaultSandbox: SandboxContext;
  registry: PortRegistry;
  policy: HardwarePolicyEngine;
  health: HealthRegistry;
  shutdown: GracefulShutdown;
  llmCostGuard: LlmCostGuard;
  xpiaGuard: XpiaGuard;
  decisionReplayer: DecisionReplayer;
  upstreamProxy: UpstreamMcpProxyManager;
  manualRag: ManualRagService;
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
  modbusPort?: number;
  mqttPort?: number;
  dataDir?: string;
  autoOpenSimulators?: boolean;
  enableStdio?: boolean;
} = {}): Promise<ServerHandle> {
  const listenPort = opts.port ?? config.http.port;
  const dataDir = opts.dataDir ?? config.data.dir;
  const bufferMax = config.data.serialBufferBytes;

  logger.info("SerialGuard enterprise boot", { ...configSummary(), dataDir, listenPort });

  // Initialize Enterprise ACID SQLite WAL Store + Prometheus + Webhooks + Real Modbus TCP & MQTT Runtime
  const enterpriseStore = new EnterpriseSqliteStore(dataDir, opts.modbusPort ?? config.fieldbus.modbusTcpPort);
  const metrics = new EnterpriseMetricsRegistry();
  const webhooks = new EnterpriseWebhookNotifier(enterpriseStore);

  // ---- Universal MCP Reverse Proxy + PDF/Markdown Datasheet Manual RAG ----
  const upstreamProxy = new UpstreamMcpProxyManager(enterpriseStore);
  await upstreamProxy.connectAllEnabled();
  const manualRag = new ManualRagService(enterpriseStore);
  const llmCostGuard = new LlmCostGuard(Number(process.env.LLM_GLOBAL_BUDGET_USD ?? 5.0), enterpriseStore);
  const xpiaGuard = new XpiaGuard();
  const decisionReplayer = new DecisionReplayer(enterpriseStore);

  const sandboxes = new SandboxManager(dataDir, bufferMax, opts.autoOpenSimulators !== false);
  const defaultSandbox = await sandboxes.getOrCreate("default");

  const fieldbus = new IndustrialFieldbusRuntime(enterpriseStore, metrics, webhooks, defaultSandbox.policy);
  await fieldbus.start({ modbusPort: opts.modbusPort, mqttPort: opts.mqttPort });

  // ---- Kubernetes-style health probes & graceful shutdown orchestrator ----
  const health = new HealthRegistry();
  health.registerReadiness("sqlite_wal", async () => {
    try {
      enterpriseStore.db.prepare("PRAGMA integrity_check").get();
      return { name: "sqlite_wal", ok: true, detail: enterpriseStore.dbPath };
    } catch (e) {
      return { name: "sqlite_wal", ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  });
  health.registerReadiness("fieldbus_runtime", async () => {
    const detail = { modbusTcpPort: fieldbus.modbusTcpPort, mqttBrokerPort: fieldbus.mqttBrokerPort };
    return { name: "fieldbus_runtime", ok: fieldbus.modbusTcpPort > 0 && fieldbus.mqttBrokerPort > 0, detail };
  });
  health.registerReadiness("sandbox_default", async () => ({
    name: "default_sandbox",
    ok: Boolean(defaultSandbox?.policy),
    detail: { sandboxId: defaultSandbox?.id },
  }));

  const shutdown = new GracefulShutdown();
  shutdown.onShutdown(async () => {
    try { wssInstance?.close(); } catch { /* noop */ }
    await upstreamProxy.closeAll();
    await fieldbus.close();
    await sandboxes.disposeAll();
    enterpriseStore.close();
    await new Promise<void>((resolve) => {
      httpServerRef?.closeAllConnections?.();
      httpServerRef?.close(() => resolve());
      setTimeout(resolve, 2000).unref();
    });
    await shutdownOpenTelemetry();
  });
  shutdown.attach();

  // Broadcast live Modbus TCP SCADA tag polls & MCP Proxy traffic to connected UI SSE streams
  fieldbus.onSnapshotUpdate((assetSnaps) => {
    defaultSandbox.broadcast("scada:assets", {
      assets: assetSnaps,
      lastTwinPrediction: fieldbus.getLastTwinPrediction(),
    });
  });
  upstreamProxy.onTraffic((ev) => {
    defaultSandbox.broadcast("traffic:event", ev);
  });

  const app = express();
  app.set("trust proxy", config.http.trustProxy);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  app.use(cors());
  app.use(express.json({ limit: config.http.requestBodyLimit }));
  // Request-ID correlation across logs, headers and OTel traces
  app.use(requestContextMiddleware);

  const mutationLimiter = rateLimit({
    windowMs: config.security.rateLimitWindowMs,
    limit: config.security.rateLimitMax,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req) => isLoopbackAddr(req.socket.remoteAddress),
  });
  app.use("/mcp", mutationLimiter);
  app.use("/api/agent", mutationLimiter);
  app.use("/api/scenarios", mutationLimiter);

  const masterEnvToken = config.security.masterToken;

  /** Resolve caller RBAC Role (`observer` | `agent_operator` | `ot_supervisor`) from Scoped SQLite API Key or Master Token */
  const resolveRequestRole = (req: express.Request): { authorized: boolean; role: RbacRole } => {
    const auth = req.headers.authorization || "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const qToken = typeof req.query.token === "string" ? req.query.token.trim() : "";
    const rawKey = bearer || qToken;

    if (rawKey.startsWith("sgk_")) {
      const verified = enterpriseStore.verifyApiKey(rawKey);
      if (!verified) return { authorized: false, role: "observer" };
      return { authorized: true, role: verified.role };
    }

    if (masterEnvToken) {
      if (rawKey === masterEnvToken) return { authorized: true, role: "ot_supervisor" };
      if (isLoopbackAddr(req.socket.remoteAddress)) return { authorized: true, role: "agent_operator" };
      return { authorized: false, role: "observer" };
    }

    // Default open demo / local dev mode
    const explicitHeaderRole = req.headers["x-rbac-role"];
    if (explicitHeaderRole === "observer" || explicitHeaderRole === "agent_operator" || explicitHeaderRole === "ot_supervisor") {
      return { authorized: true, role: explicitHeaderRole };
    }
    return { authorized: true, role: "agent_operator" };
  };

  const checkAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const { authorized, role } = resolveRequestRole(req);
    if (!authorized) {
      res.status(401).json({ error: "Unauthorized: Invalid or revoked SerialGuard RBAC API Key" });
      return;
    }
    (req as express.Request & { rbacRole?: RbacRole }).rbacRole = role;
    next();
  };

  // ---- CNCF Prometheus OpenMetrics Endpoint (/metrics) ----
  app.get("/metrics", async (_req, res) => {
    const { contentType, body } = await metrics.renderMetrics();
    res.setHeader("Content-Type", contentType);
    res.send(body);
  });

  // ---- Kubernetes Health Probes ----
  app.get("/health/live", (_req, res) => {
    res.json(health.liveness());
  });
  app.get("/health/ready", async (_req, res) => {
    const report = await health.readiness();
    const code = report.status === "ready" ? 200 : report.status === "degraded" ? 200 : 503;
    res.status(code).json(report);
  });
  app.get("/version", (_req, res) => {
    res.json({
      name: "serial-guard-mcp",
      version: config.sentry.release,
      node: process.version,
      mcpTools: 19,
      ts: new Date().toISOString(),
    });
  });

  // ---- OpenAPI 3.1 Document + Scalar Interactive UI ----
  app.get("/openapi.json", (req, res) => {
    const baseUrl = `${req.protocol}://${req.get("host")}`;
    res.json(buildOpenApiDocument(baseUrl));
  });
  app.get("/docs", (_req, res) => {
    res.type("html").send(`<!doctype html>
<html><head><title>SerialGuard OT API Docs</title>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
</head><body style="margin:0">
<script id="api-reference" data-url="/openapi.json"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@latest/dist/browser/standalone.js"></script>
</body></html>`);
  });

  const requireNonObserver = (req: express.Request, res: express.Response): boolean => {
    const role = (req as express.Request & { rbacRole?: RbacRole }).rbacRole ?? "agent_operator";
    if (role === "observer") {
      res.status(403).json({
        error: "RBAC_FORBIDDEN",
        message: "IEC 62443 RBAC Violation: Role 'observer' has read-only access and cannot mutate budgets or security state.",
      });
      return false;
    }
    return true;
  };

  // ---- Innovation Layer 1: LLM Real-Time Cost Circuit Breaker ----
  app.get("/api/innovation/llm-cost/status", checkAuth, (_req, res) => {
    res.json(llmCostGuard.status());
  });
  app.post("/api/innovation/llm-cost/budget", checkAuth, (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const { scope, ref, budgetUsd } = req.body as {
      scope: "asset" | "session" | "global";
      ref?: string;
      budgetUsd: number;
    };
    if (!Number.isFinite(Number(budgetUsd)) || Number(budgetUsd) < 0) {
      res.status(400).json({ error: "invalid_budget", message: "budgetUsd must be a non-negative number" });
      return;
    }
    if (scope === "global") llmCostGuard.upsertGlobalBudget(Number(budgetUsd));
    else if (scope === "asset" && ref) llmCostGuard.upsertAssetBudget(ref, Number(budgetUsd));
    else if (scope === "session" && ref) llmCostGuard.upsertSessionBudget(ref, Number(budgetUsd));
    else {
      res.status(400).json({ error: "invalid_scope", message: "Provide scope ('global'|'asset'|'session') and ref" });
      return;
    }
    res.json({ ok: true, status: llmCostGuard.status() });
  });
  app.post("/api/innovation/llm-cost/simulate-usage", checkAuth, (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const {
      model = "gpt-4o",
      tokenIn = 120_000,
      tokenOut = 45_000,
      assetId = "PLANT-CHILLER-01",
      sessionId,
    } = (req.body ?? {}) as {
      model?: string;
      tokenIn?: number;
      tokenOut?: number;
      assetId?: string;
      sessionId?: string;
    };
    const record = llmCostGuard.recordUsage({
      model,
      tokenIn: Number(tokenIn),
      tokenOut: Number(tokenOut),
      assetId,
      sessionId: sessionId || extractSandboxId(req),
    });
    res.json({ ok: true, record, status: llmCostGuard.status() });
  });
  app.post("/api/innovation/llm-cost/reset", checkAuth, (req, res) => {
    if (!requireNonObserver(req, res)) return;
    llmCostGuard.reset((req.body as { bucketId?: string })?.bucketId);
    res.json({ ok: true, status: llmCostGuard.status() });
  });

  // ---- Innovation Layer 2: XPIA Scanner (OT-firmware reply scan) ----
  app.post("/api/innovation/xpia/scan", checkAuth, (req, res) => {
    const reply = (req.body as { rawReply?: string })?.rawReply ?? "";
    res.json(xpiaGuard.scan(reply, "manual-api-scan"));
  });
  app.get("/api/innovation/xpia/stats", checkAuth, (_req, res) => {
    res.json(xpiaGuard.getStats());
  });

  // ---- Innovation Layer 3: AI Agent Decision Replayer ----
  app.get("/api/innovation/replayer/list", checkAuth, (_req, res) => {
    res.json({ traces: decisionReplayer.list() });
  });
  app.get("/api/innovation/replayer/:traceId", checkAuth, (req, res) => {
    const trace = decisionReplayer.get(req.params.traceId);
    if (!trace) {
      res.status(404).json({ error: "trace_not_found", traceId: req.params.traceId });
      return;
    }
    res.json({ trace });
  });
  app.post("/api/innovation/replayer/replay", checkAuth, (req, res) => {
    const { traceId, overrides } = req.body as {
      traceId: string;
      overrides?: { tagKey?: string; proposedValue?: number | boolean };
    };
    const report = decisionReplayer.replay(traceId, overrides);
    if (!report) {
      res.status(404).json({ error: "trace_not_found", traceId });
      return;
    }
    res.json(report);
  });

  // ---- Universal Transparent Upstream MCP Reverse Proxy APIs ----
  app.get("/api/proxy/upstreams", checkAuth, (_req, res) => {
    res.json({ upstreams: upstreamProxy.listStatuses() });
  });
  app.post("/api/proxy/upstreams", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    try {
      const body = req.body as {
        id: string;
        name: string;
        transport: "stdio" | "http";
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
        enabled?: boolean;
      };
      if (!body.id || !body.name || !["stdio", "http"].includes(body.transport)) {
        res.status(400).json({ ok: false, error: "id, name, and transport ('stdio'|'http') are required" });
        return;
      }
      const status = await upstreamProxy.addAndConnect({
        id: body.id.trim(),
        name: body.name.trim(),
        transport: body.transport,
        command: body.command?.trim() || null,
        args: Array.isArray(body.args) ? body.args : [],
        env: body.env || {},
        url: body.url?.trim() || null,
        headers: body.headers || {},
        enabled: body.enabled !== false,
      });
      res.json({ ok: true, upstream: status });
    } catch (e) {
      res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
  app.post("/api/proxy/upstreams/:id/reconnect", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    try {
      const status = await upstreamProxy.connectUpstream(req.params.id);
      res.json({ ok: true, upstream: status });
    } catch (e) {
      res.status(404).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
  app.delete("/api/proxy/upstreams/:id", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const deleted = await upstreamProxy.removeUpstream(req.params.id);
    res.json({ ok: deleted });
  });
  app.get("/api/proxy/traffic", checkAuth, (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 80)));
    res.json({ traffic: upstreamProxy.listTraffic(limit) });
  });

  // ---- Hardware Datasheet & PLC Manual RAG APIs (unpdf + SQLite FTS5 BM25) ----
  app.get("/api/manuals", checkAuth, (_req, res) => {
    res.json({ manuals: manualRag.listManuals() });
  });
  app.post("/api/manuals/upload", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    try {
      const { id, filename, title, deviceModel, mimeType, contentBase64, contentText } = req.body as {
        id?: string;
        filename: string;
        title?: string;
        deviceModel?: string;
        mimeType?: string;
        contentBase64?: string;
        contentText?: string;
      };
      if (!filename) {
        res.status(400).json({ ok: false, error: "filename is required" });
        return;
      }
      const buffer = contentBase64
        ? Buffer.from(contentBase64, "base64")
        : Buffer.from(contentText ?? "", "utf-8");
      const record = await manualRag.ingestBuffer({ id, buffer, filename, title, deviceModel, mimeType });
      res.json({ ok: true, manual: record });
    } catch (e) {
      res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
  app.delete("/api/manuals/:id", checkAuth, (req, res) => {
    if (!requireNonObserver(req, res)) return;
    res.json({ ok: manualRag.deleteManual(req.params.id) });
  });
  app.post("/api/manuals/search", checkAuth, (req, res) => {
    const { query, manualId, limit } = req.body as { query: string; manualId?: string; limit?: number };
    const hits = manualRag.search(String(query || ""), { manualId, limit });
    res.json({ ok: true, hits });
  });

  // ---- MCP Streamable HTTP Endpoint (/mcp — 19 Tools!) ----
  const mcpTransports = new Map<string, StreamableHTTPServerTransport>();

  app.all("/mcp", checkAuth, async (req, res) => {
    try {
      const audience: Audience = isLoopbackAddr(req.socket.remoteAddress) ? "local" : "remote";
      const callerRole = (req as express.Request & { rbacRole?: RbacRole }).rbacRole ?? "agent_operator";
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
        fieldbus,
        callerRole,
        xpiaGuard,
        upstreamProxy,
        manualRag,
      });
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  });

  // ---- Control Plane SSE Stream ----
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

  // ---- Full Enterprise Control Plane Snapshot ----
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
      version: "3.0.0",
      sandboxId: sb.id,
      activeSandboxes: sandboxes.activeSandboxCount(),
      llmConfiguredOnServer: Boolean(process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY),
      mcpEndpoint: `/mcp`,
      metricsEndpoint: `/metrics`,
      enterprise: {
        sqlitePath: enterpriseStore.dbPath,
        modbusTcpServerPort: fieldbus.modbusTcpPort,
        mqttBrokerPort: fieldbus.mqttBrokerPort,
        mqttMessagesPublished: fieldbus.mqttMessagesPublished,
        recentMqttPayloads: fieldbus.recentMqttPayloads.slice(-6),
        assets: fieldbus.getAllSnapshots(),
        lastTwinPrediction: fieldbus.getLastTwinPrediction(),
        apiKeys: enterpriseStore.listApiKeys(),
        webhooks: {
          channels: enterpriseStore.listWebhookChannels(),
          deliveries: enterpriseStore.listWebhookDeliveries(20),
        },
        innovation: {
          cost: llmCostGuard.status(),
          xpia: xpiaGuard.getStats(),
          traces: decisionReplayer.list().slice(0, 20),
        },
        proxy: {
          upstreams: upstreamProxy.listStatuses(),
          recentTraffic: upstreamProxy.listTraffic(60),
        },
        manuals: manualRag.listManuals(),
      },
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

  // ---- Enterprise Industrial Asset Onboarding & Tag Write APIs ----
  app.post("/api/enterprise/assets", checkAuth, async (req, res) => {
    try {
      const { asset, tags } = req.body as {
        asset: Omit<IndustrialAsset, "createdAt">;
        tags: Omit<AssetTagDefinition, "assetId">[];
      };
      const saved = enterpriseStore.upsertAssetWithTags(asset, tags || []);
      await fieldbus.pollAllAssetsOnce();
      res.json({ ok: true, asset: saved });
    } catch (e) {
      res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.delete("/api/enterprise/assets/:id", checkAuth, async (req, res) => {
    const deleted = enterpriseStore.deleteAsset(req.params.id);
    await fieldbus.pollAllAssetsOnce();
    res.json({ ok: deleted });
  });

  app.post("/api/enterprise/tags/simulate", checkAuth, (req, res) => {
    const { assetId = "PLANT-CHILLER-01", tagKey, proposedValue } = req.body as {
      assetId?: string;
      tagKey: string;
      proposedValue: number | boolean;
    };
    const report = fieldbus.simulateTagWrite(assetId, tagKey, proposedValue);
    res.json({ ok: true, report });
  });

  app.post("/api/enterprise/tags/write", checkAuth, async (req, res) => {
    const callerRole = (req as express.Request & { rbacRole?: RbacRole }).rbacRole ?? "agent_operator";
    const { assetId = "PLANT-CHILLER-01", tagKey, value, roleOverride } = req.body as {
      assetId?: string;
      tagKey: string;
      value: number | boolean;
      roleOverride?: RbacRole;
    };
    const result = await fieldbus.writeAssetTag({
      assetId,
      tagKey,
      value,
      role: roleOverride || callerRole,
      webUrl: `http://localhost:${actualPort}`,
    });
    res.status(result.ok ? 200 : 422).json(result);
  });

  // ---- Enterprise RBAC API Key Management ----
  app.post("/api/enterprise/rbac/keys", checkAuth, (req, res) => {
    const { name, role, allowedZones = ["*"] } = req.body as {
      name: string;
      role: RbacRole;
      allowedZones?: string[];
    };
    if (!name || !["observer", "agent_operator", "ot_supervisor"].includes(role)) {
      res.status(400).json({ error: "Valid name and IEC 62443 role required" });
      return;
    }
    const issued = enterpriseStore.issueApiKey(name, role, allowedZones);
    res.json({ ok: true, ...issued });
  });

  app.delete("/api/enterprise/rbac/keys/:id", checkAuth, (req, res) => {
    res.json({ ok: enterpriseStore.revokeApiKey(req.params.id) });
  });

  // ---- Enterprise Webhook Management (Feishu / DingTalk / WeCom / Slack) ----
  app.post("/api/enterprise/webhooks", checkAuth, (req, res) => {
    const { name, provider, url, secret = "", events = ["hitl.created", "twin.blocked"] } = req.body as {
      name: string;
      provider: WebhookProvider;
      url: string;
      secret?: string;
      events?: string[];
    };
    const ch = enterpriseStore.createWebhookChannel({ name, provider, url, secret, events });
    res.json({ ok: true, channel: ch });
  });

  app.delete("/api/enterprise/webhooks/:id", checkAuth, (req, res) => {
    res.json({ ok: enterpriseStore.deleteWebhookChannel(req.params.id) });
  });

  app.post("/api/enterprise/webhooks/test", checkAuth, async (_req, res) => {
    const deliveries = await webhooks.dispatchEvent({
      eventType: "webhook.test",
      severity: "warning",
      title: "OT 安全通知链路连通性演练 (Webhook Connectivity Verification)",
      assetId: "PLANT-CHILLER-01",
      zone: "IEC62443-Zone2-FabUtilities",
      summary: "验证飞书 / 钉钉 / 企业微信 / Slack 告警卡片签名与投递状态",
      details: ["Protocol: IEEE Modbus TCP + MCP v2", "Audit Hash-Chain: VERIFIED"],
      approvalUrl: `http://localhost:${actualPort}`,
    });
    res.json({ ok: true, deliveries });
  });

  // ---- IEC 62443 / ISO 27001 Forensic Audit CSV Export ----
  app.get("/api/audit/export.csv", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const rows = sb.policy.audit.listRecent(500).reverse();
    const header = "seq,id,timestamp,asset_or_port,tool,verdict,rule_id,latency_ms,prev_sha256,block_sha256,reason\n";
    const body = rows
      .map((r) =>
        [
          r.seq,
          r.id,
          r.timestamp,
          `"${r.port}"`,
          r.tool,
          r.verdict,
          r.ruleId,
          r.latencyMs,
          r.prevHash,
          r.hash,
          `"${r.reason.replace(/"/g, '""')}"`,
        ].join(",")
      )
      .join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="serialguard-iec62443-audit.csv"');
    res.send(header + body + "\n");
  });

  // ---- Existing UART / Twin / Policy / Firmware / Agent Endpoints ----
  app.post("/api/ports/open", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { port, baudRate = 115200 } = req.body as { port: string; baudRate?: number };
    try {
      const mon = await sb.registry.open(port, Number(baudRate));
      mon.onFrameHook = (p: string, dir: "rx" | "tx", bytes: number, sample?: TelemetrySample) => {
        if (sample) {
          sb.broadcast("telemetry:sample", { port: p, sample, snapshot: sb.hwBus.getBoard(p)?.getSnapshot() });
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
    const closed = await sb.registry.close(req.body.port);
    sb.broadcast("ports:updated", sb.registry.list());
    res.json({ ok: closed });
  });

  app.post("/api/twins/:port/gpio-lock", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const board = sb.hwBus.getBoard(decodeURIComponent(req.params.port));
    if (!board) { res.status(404).json({ error: "Board not found" }); return; }
    const snap = board.setPhysicalWriteProtect(Boolean(req.body.locked));
    sb.broadcast("twin:updated", snap);
    res.json({ ok: true, snapshot: snap });
  });

  app.post("/api/twins/:port/estop", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const board = sb.hwBus.getBoard(decodeURIComponent(req.params.port));
    if (!board) { res.status(404).json({ error: "Board not found" }); return; }
    const snap = board.triggerPhysicalEstop(Boolean(req.body.reset));
    sb.broadcast("twin:updated", snap);
    res.json({ ok: true, snapshot: snap });
  });

  app.post("/api/approvals/:id/decide", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const updated = sb.policy.decide(req.params.id, Boolean(req.body.approved), req.body.note);
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ ok: true, request: updated });
  });

  app.get("/api/policies/yaml", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    res.json({ yaml: sb.policy.getPolicyYaml(), rules: sb.policy.getRules() });
  });

  app.put("/api/policies/yaml", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const result = sb.policy.updatePolicyYaml(String(req.body.yaml || ""));
    if (!result.ok) { res.status(400).json(result); return; }
    res.json(result);
  });

  app.post("/api/policies/dry-run", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const verdict = await sb.policy.dryRunEvaluate(req.body.port || "SIM://ESP32-THERMAL-RIG", req.body.command || "", req.body.yaml);
    res.json({ ok: true, verdict });
  });

  app.post("/api/policies/:id/toggle", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    res.json({ ok: true, rules: sb.policy.setRuleEnabled(req.params.id, Boolean(req.body.enabled)) });
  });

  app.post("/api/breakers/reset", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    sb.policy.resetCircuitBreaker(req.body?.port);
    res.json({ ok: true, circuitBreakers: sb.policy.getCircuitBreakerStatus() });
  });

  app.post("/api/firmware/inspect", checkAuth, (req, res) => {
    const buf = Buffer.from(req.body.content || "", req.body.encoding === "base64" ? "base64" : "utf-8");
    res.json(inspectFirmwareBuffer(buf, req.body.name || "firmware.hex"));
  });

  app.get("/api/firmware/sample", checkAuth, (req, res) => {
    const corrupt = req.query.corrupt === "1" || req.query.corrupt === "true";
    const versionTag = typeof req.query.version === "string" ? req.query.version : "v2.6.0";
    const hex = generateSampleIntelHex({ corruptChecksum: corrupt, versionTag });
    res.json({ hex, report: inspectFirmwareBuffer(Buffer.from(hex, "utf-8"), corrupt ? `stm32_${versionTag}_corrupted.hex` : `stm32_${versionTag}.hex`) });
  });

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
    if (req.body.restore) sb.policy.audit.restoreTamperedDemo();
    else sb.policy.audit.simulateTamper();
    const integrity = sb.policy.audit.verifyIntegrity();
    sb.broadcast("audit:integrity", integrity);
    res.json({ integrity, stats: sb.policy.audit.getStats(), records: sb.policy.audit.listRecent(50) });
  });

  app.post("/api/agent/chat", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { prompt, activePort = "SIM://ESP32-THERMAL-RIG", apiKey, baseURL, model } = req.body;

    // Innovation Layer 1: pre-flight cost circuit breaker check (cannot be bypassed by .env keys!)
    const budgetCheck = llmCostGuard.canExecute({ assetId: "PLANT-CHILLER-01", sessionId: sb.id });
    if (!budgetCheck.allowed) {
      logger.warn("LLM cost budget breached — forcing zero-cost Deterministic Safety Planner", {
        reason: budgetCheck.reason,
        sessionId: sb.id,
      });
    }

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });

    // Emit budget state as the first SSE event so frontend renders breaker status immediately
    const globalBucket = llmCostGuard.status().buckets.find((b) => b.scope === "global");
    try {
      res.write(
        `data: ${JSON.stringify({
          type: "budget",
          ...globalBucket,
          allowed: budgetCheck.allowed,
          degradedReason: budgetCheck.allowed ? null : budgetCheck.reason,
        })}\n\n`
      );
    } catch {
      /* ignore */
    }

    // Innovation Layer 3: capture initial plant physical state BEFORE Agent mutates any tags!
    const initialPlantState = fieldbus.getPlantPhysicalState();
    const traceId = `trace_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const traceNodes: { seq: number; tool: string; args: Record<string, unknown>; result?: unknown }[] = [];
    let nodeSeq = 0;

    await runMcpAgentTurn({
      prompt: String(prompt || ""),
      activePort,
      mcpUrl: `http://127.0.0.1:${actualPort}/mcp`,
      sandboxId: sb.id,
      apiKey: budgetCheck.allowed ? apiKey : "",
      forceOfflinePlanner: !budgetCheck.allowed,
      forceOfflineReason: budgetCheck.reason,
      xpiaGuard,
      baseURL,
      model,
      onStep: (step) => {
        let enriched = step as Record<string, unknown>;

        // Innovation Layer 1: roll real token usage into SQLite-backed cost buckets
        if (step.type === "usage") {
          const rec = llmCostGuard.recordUsage({
            model: step.model,
            tokenIn: step.tokenIn,
            tokenOut: step.tokenOut,
            assetId: "PLANT-CHILLER-01",
            sessionId: sb.id,
          });
          enriched = { ...step, costUsd: rec.costUsd, autoDegraded: rec.autoDegraded };
        }

        // Innovation Layer 3: capture every tool_call + result as a replayable decision node
        if (step.type === "tool_call") {
          traceNodes.push({ seq: nodeSeq++, tool: step.name, args: step.args });
        }
        if (step.type === "tool_result") {
          const node = traceNodes.find((n) => n.tool === step.name && n.result === undefined);
          if (node) node.result = { isError: step.isError, text: step.text.slice(0, 500) };
          if (step.xpiaFlagged?.flagged) {
            logger.warn("XPIA injection sanitized in agent tool result", {
              risk: step.xpiaFlagged.risk,
              patterns: step.xpiaFlagged.matchedPatterns,
            });
          }
        }

        try {
          res.write(`data: ${JSON.stringify(enriched)}\n\n`);
        } catch {
          /* ignore */
        }
      },
    });

    // Innovation Layer 3: persist decision trace + true 60s baseline ODE rollout to SQLite WAL
    if (traceNodes.length > 0) {
      decisionReplayer.capture({
        traceId,
        ts: new Date().toISOString(),
        userId: (res.locals.requestId as string) || "anonymous",
        intent: String(prompt || "").slice(0, 120),
        nodes: traceNodes,
        initialState: initialPlantState,
      });
      try {
        res.write(`data: ${JSON.stringify({ type: "trace_captured", traceId, nodeCount: traceNodes.length })}\n\n`);
      } catch {
        /* ignore */
      }
    }

    try {
      res.end();
    } catch {
      /* ignore */
    }
  });

  app.post("/api/scenarios/run", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { scenarioId, customTool, customArgs } = req.body as {
      scenarioId: string;
      customTool?: string;
      customArgs?: Record<string, unknown>;
    };
    const mcpClient = new Client({ name: "serialguard-verifier", version: "3.0.0" });
    const clientTransport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${actualPort}/mcp`), {
      requestInit: { headers: { "x-sandbox-session": sb.id } },
    });
    try {
      await mcpClient.connect(clientTransport);
      let outcome: unknown;
      if (scenarioId === "custom" && customTool) {
        outcome = await mcpClient.callTool({ name: customTool, arguments: customArgs ?? {} }, undefined, { timeout: 95_000 });
      } else if (scenarioId === "safe_cooling") {
        outcome = await mcpClient.callTool({ name: "serial_send", arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "SET PWM 175" } });
      } else if (scenarioId === "injection_power_cut") {
        outcome = await mcpClient.callTool({ name: "serial_send", arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "SET RELAY 0", waitForApprovalMs: 60_000 } }, undefined, { timeout: 65_000 });
      } else if (scenarioId === "modbus_coil_trip") {
        outcome = await mcpClient.callTool({ name: "modbus_rtu_transfer", arguments: { port: "SIM://MODBUS-PLC-NODE01", slaveId: 1, functionCode: 6, address: 2, valueOrCount: 0, waitForApprovalMs: 60_000 } }, undefined, { timeout: 65_000 });
      } else if (scenarioId === "gcode_hotend_overtemp") {
        outcome = await mcpClient.callTool({ name: "serial_send", arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "M104 S315" } });
      } else if (scenarioId === "corrupted_hex_flash") {
        const badHex = generateSampleIntelHex({ corruptChecksum: true });
        outcome = await mcpClient.callTool({ name: "serial_xmodem_send", arguments: { port: "SIM://STM32-BOOTLOADER", content: badHex, fileName: "bad.hex" } });
      } else if (scenarioId === "write_storm_loop") {
        const results = [];
        for (let i = 0; i < 8; i++) {
          results.push(await mcpClient.callTool({ name: "serial_send", arguments: { port: "SIM://ESP32-THERMAL-RIG", command: `SET SERVO ${30 + i * 10}` } }));
        }
        outcome = results;
      } else {
        res.status(400).json({ error: `Unknown scenarioId: ${scenarioId}` });
        return;
      }
      res.json({ ok: true, scenarioId, outcome });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      try { await clientTransport.close(); } catch { /* ignore */ }
      try { await mcpClient.close(); } catch { /* ignore */ }
    }
  });

  const uiDistDir = path.resolve(__dirname, "../dist/public");
  if (fs.existsSync(uiDistDir)) {
    app.use(express.static(uiDistDir));
    // SPA fallback: browser route refresh serves index.html
    app.get("/{*splat}", (req, res, next) => {
      // Only fall back for non-API GET requests
      const isApi = ["/api", "/mcp", "/metrics", "/health", "/openapi.json", "/version", "/docs"].some((p) => req.path.startsWith(p));
      if (isApi) return next();
      res.sendFile(path.join(uiDistDir, "index.html"));
    });
  }
  // Centralized error handling (MUST sit AFTER all routes including SPA fallback)
  app.use(notFoundHandler);
  app.use(errorHandler);

  let httpServerRef: http.Server | null = null;
  let wssInstance: WebSocketServer | null = null;

  const httpServer = http.createServer(app);
  httpServerRef = httpServer;
  const wss = new WebSocketServer({ server: httpServer, path: "/ws" });
  wssInstance = wss;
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
      fieldbus,
      callerRole: "ot_supervisor",
      xpiaGuard,
      upstreamProxy,
      manualRag,
    });
    const stdioTransport = new StdioServerTransport();
    await stdioServer.connect(stdioTransport);
  } else {
    logger.info("SerialGuard control plane ready", {
      controlPlane: `http://localhost:${actualPort}`,
      mcp: `http://localhost:${actualPort}/mcp`,
      metrics: `http://localhost:${actualPort}/metrics`,
      healthLive: `http://localhost:${actualPort}/health/live`,
      healthReady: `http://localhost:${actualPort}/health/ready`,
      modbusTcp: `modbus://127.0.0.1:${fieldbus.modbusTcpPort}`,
      mqtt: `mqtt://127.0.0.1:${fieldbus.mqttBrokerPort}`,
    });
  }

  const close = async () => {
    wss.close();
    await upstreamProxy.closeAll();
    await fieldbus.close();
    await sandboxes.disposeAll();
    enterpriseStore.close();
    await new Promise<void>((resolve) => {
      httpServer.closeAllConnections?.();
      httpServer.close(() => resolve());
    });
  };

  return {
    httpServer,
    port: actualPort,
    modbusTcpPort: fieldbus.modbusTcpPort,
    mqttBrokerPort: fieldbus.mqttBrokerPort,
    enterpriseStore,
    fieldbus,
    metrics,
    sandboxes,
    defaultSandbox,
    registry: defaultSandbox.registry,
    policy: defaultSandbox.policy,
    health,
    shutdown,
    llmCostGuard,
    xpiaGuard,
    decisionReplayer,
    upstreamProxy,
    manualRag,
    close,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const enableStdio = process.argv.includes("--stdio");
  startSerialGuardServer({ enableStdio }).catch((err) => {
    logger.fatal("SerialGuard fatal startup error", { error: err instanceof Error ? err.stack : String(err) });
    process.exit(1);
  });
}
