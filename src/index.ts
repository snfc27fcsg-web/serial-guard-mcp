#!/usr/bin/env node
// ============================================================================
// SerialGuard Enterprise OT AI Firewall & SCADA Control Plane v5.1
// - Native ACID `node:sqlite` WAL Store (Assets, Tags, RBAC Keys, Webhooks)
// - Real IEEE Modbus TCP Server & Poller (`modbus-serial`) + Embedded Aedes MQTT
// - 60-Second Pre-Execution Digital Twin ODE Physics Validator
// - Feishu / DingTalk / WeCom / Slack Out-of-Band Approval Webhooks
// - CNCF Prometheus `/metrics` OpenMetrics Endpoint
// - 21-Tool MCP Server (Streamable HTTP `/mcp` + Stdio) & Multi-Visitor Sandboxes
// ============================================================================

import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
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

  /** Resolve caller RBAC Role, Key Name & Allowed Zones from Scoped SQLite API Key or Master Token */
  interface ResolvedAuth {
    authorized: boolean;
    role: RbacRole;
    keyName: string;
    allowedZones: string[];
    authMode: "api_key" | "master_token" | "loopback" | "open_dev";
  }

  type AuthedRequest = express.Request & {
    rbacRole?: RbacRole;
    rbacKeyName?: string;
    rbacAllowedZones?: string[];
    rbacAuthMode?: ResolvedAuth["authMode"];
  };

  const resolveAuthFromParts = (
    headers: http.IncomingHttpHeaders,
    remoteAddress: string | undefined,
    queryToken: string
  ): ResolvedAuth => {
    const auth = typeof headers.authorization === "string" ? headers.authorization : "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const rawKey = bearer || queryToken.trim();

    if (rawKey) {
      if (rawKey.startsWith("sgk_")) {
        const verified = enterpriseStore.verifyApiKey(rawKey);
        if (!verified) {
          return { authorized: false, role: "observer", keyName: "invalid", allowedZones: [], authMode: "api_key" };
        }
        return {
          authorized: true,
          role: verified.role,
          keyName: verified.name,
          allowedZones: verified.allowedZones?.length ? verified.allowedZones : ["*"],
          authMode: "api_key",
        };
      }
      if (masterEnvToken && rawKey === masterEnvToken) {
        return { authorized: true, role: "ot_supervisor", keyName: "master-token", allowedZones: ["*"], authMode: "master_token" };
      }
      return {
        authorized: false,
        role: "observer",
        keyName: "invalid",
        allowedZones: [],
        authMode: masterEnvToken ? "master_token" : "api_key",
      };
    }

    if (masterEnvToken) {
      if (isLoopbackAddr(remoteAddress)) {
        return { authorized: true, role: "agent_operator", keyName: "loopback-local", allowedZones: ["*"], authMode: "loopback" };
      }
      return { authorized: false, role: "observer", keyName: "anonymous", allowedZones: [], authMode: "master_token" };
    }

    // Default open demo / local dev mode
    const explicitHeaderRole = headers["x-rbac-role"];
    if (explicitHeaderRole === "observer" || explicitHeaderRole === "agent_operator" || explicitHeaderRole === "ot_supervisor") {
      return { authorized: true, role: explicitHeaderRole, keyName: `header:${explicitHeaderRole}`, allowedZones: ["*"], authMode: "open_dev" };
    }
    return { authorized: true, role: "agent_operator", keyName: "open-dev-operator", allowedZones: ["*"], authMode: "open_dev" };
  };

  const resolveRequestRole = (req: express.Request): ResolvedAuth => {
    const qToken = typeof req.query.token === "string" ? req.query.token : "";
    return resolveAuthFromParts(req.headers, req.socket.remoteAddress, qToken);
  };

  const checkAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const resolved = resolveRequestRole(req);
    if (!resolved.authorized) {
      res.status(401).json({ error: "Unauthorized: Invalid or revoked SerialGuard RBAC API Key" });
      return;
    }
    const authed = req as AuthedRequest;
    authed.rbacRole = resolved.role;
    authed.rbacKeyName = resolved.keyName;
    authed.rbacAllowedZones = resolved.allowedZones;
    authed.rbacAuthMode = resolved.authMode;
    next();
  };

  app.get("/api/auth/whoami", checkAuth, (req, res) => {
    const authed = req as AuthedRequest;
    res.json({
      authenticated: true,
      role: authed.rbacRole ?? "agent_operator",
      keyName: authed.rbacKeyName ?? "open-dev-operator",
      allowedZones: authed.rbacAllowedZones ?? ["*"],
      authMode: authed.rbacAuthMode ?? "open_dev",
      masterTokenConfigured: Boolean(masterEnvToken),
    });
  });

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
      mcpTools: 21,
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

  const ROLE_RANK: Record<RbacRole, number> = { observer: 0, agent_operator: 1, ot_supervisor: 2 };

  const requireNonObserver = (req: express.Request, res: express.Response): boolean => {
    const role = (req as AuthedRequest).rbacRole ?? "agent_operator";
    if (role === "observer") {
      res.status(403).json({
        error: "RBAC_FORBIDDEN",
        message: "IEC 62443 RBAC Violation: Role 'observer' has read-only access and cannot mutate budgets or security state.",
      });
      return false;
    }
    return true;
  };

  const requireRbacAdmin = (req: express.Request, res: express.Response): boolean => {
    const authed = req as AuthedRequest;
    const role = authed.rbacRole ?? "agent_operator";
    if (role === "observer") {
      res.status(403).json({
        error: "RBAC_FORBIDDEN",
        message: "IEC 62443 RBAC Violation: Role 'observer' cannot manage RBAC API keys.",
      });
      return false;
    }
    if (authed.rbacAuthMode === "api_key" && role !== "ot_supervisor") {
      res.status(403).json({
        error: "RBAC_FORBIDDEN",
        message: "IEC 62443 RBAC Violation: API key role 'ot_supervisor' is required to manage RBAC API keys.",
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

  app.post("/api/proxy/upstreams/:id/invoke", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const authed = req as AuthedRequest;
    const callerRole = authed.rbacRole ?? "agent_operator";
    const allowedZones = authed.rbacAllowedZones ?? ["*"];
    const upstreamId = String(req.params.id);
    const { toolName, arguments: rawArgs } = req.body as {
      toolName?: string;
      arguments?: Record<string, unknown>;
    };
    if (!toolName) {
      res.status(400).json({ ok: false, error: "toolName is required" });
      return;
    }
    if (!allowedZones.includes("*") && !allowedZones.includes(upstreamId)) {
      const msg = `IEC 62443 RBAC Zone Scope Violation: Key allowedZones=[${allowedZones.join(",")}] cannot invoke upstream '${upstreamId}'.`;
      upstreamProxy.recordTraffic({
        source: "upstream",
        upstreamId,
        tool: `${upstreamId}__${toolName}`,
        callerRole,
        argsPreview: JSON.stringify(rawArgs ?? {}),
        verdict: "BLOCKED",
        ruleId: "IEC62443_ZONE_SCOPE_DENIED",
        latencyMs: 0,
        xpiaFlagged: false,
        responsePreview: msg,
      });
      res.status(403).json({ ok: false, verdict: "BLOCKED", ruleId: "IEC62443_ZONE_SCOPE_DENIED", error: msg });
      return;
    }

    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const argsObj = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
    const commandText = JSON.stringify(argsObj);
    const t0 = performance.now();
    const proxiedName = `${upstreamId}__${toolName}`;

    try {
      const gated = await sb.policy.gateAndExecute({
        port: `UPSTREAM://${upstreamId}`,
        tool: proxiedName,
        commandPreview: `${toolName}(${commandText.slice(0, 140)})`,
        args: argsObj,
        commandText,
        waitForHumanMs: 0,
        execute: () => upstreamProxy.callUpstreamTool(upstreamId, toolName, argsObj),
      });
      const latencyMs = Number((performance.now() - t0).toFixed(1));

      if (gated.status === "blocked") {
        upstreamProxy.recordTraffic({
          source: "upstream",
          upstreamId,
          tool: proxiedName,
          callerRole,
          argsPreview: commandText,
          verdict: "BLOCKED",
          ruleId: gated.verdict.ruleId,
          latencyMs,
          xpiaFlagged: false,
          responsePreview: gated.verdict.summary,
        });
        res.status(422).json({
          ok: false,
          verdict: "BLOCKED",
          ruleId: gated.verdict.ruleId,
          reason: gated.verdict.summary,
          latencyMs,
        });
        return;
      }

      if (gated.status === "pending_token") {
        upstreamProxy.recordTraffic({
          source: "upstream",
          upstreamId,
          tool: proxiedName,
          callerRole,
          argsPreview: commandText,
          verdict: "HITL",
          ruleId: gated.request.ruleId,
          latencyMs,
          xpiaFlagged: false,
          responsePreview: gated.request.summary,
        });
        res.status(202).json({
          ok: false,
          verdict: "HITL",
          ruleId: gated.request.ruleId,
          request: gated.request,
          latencyMs,
        });
        return;
      }

      const scan = xpiaGuard.scan(gated.result.text, `upstream:${proxiedName}`);
      const safeText = scan.flagged ? scan.sanitizedReply : gated.result.text;
      upstreamProxy.recordTraffic({
        source: "upstream",
        upstreamId,
        tool: proxiedName,
        callerRole,
        argsPreview: commandText,
        verdict: scan.flagged ? "XPIA_REDACTED" : gated.result.isError ? "ERROR" : "ALLOW",
        ruleId: scan.flagged ? "XPIA_UPSTREAM_RESPONSE_INJECTION" : gated.auditRecord.ruleId,
        latencyMs,
        xpiaFlagged: scan.flagged,
        responsePreview: safeText,
      });
      res.json({
        ok: !gated.result.isError,
        verdict: scan.flagged ? "XPIA_REDACTED" : "ALLOW",
        ruleId: scan.flagged ? "XPIA_UPSTREAM_RESPONSE_INJECTION" : gated.auditRecord.ruleId,
        xpiaFlagged: scan.flagged,
        latencyMs,
        result: safeText,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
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

  // ---- MCP Streamable HTTP Endpoint (/mcp — 21 Tools!) ----
  const mcpTransports = new Map<string, StreamableHTTPServerTransport>();

  app.all("/mcp", checkAuth, async (req, res) => {
    try {
      const audience: Audience = isLoopbackAddr(req.socket.remoteAddress) ? "local" : "remote";
      const authed = req as AuthedRequest;
      const callerRole = authed.rbacRole ?? "agent_operator";
      const allowedZones = authed.rbacAllowedZones ?? ["*"];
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
        allowedZones,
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
      version: "5.1.0",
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
    if (!requireNonObserver(req, res)) return;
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
    if (!requireNonObserver(req, res)) return;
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
    const callerRole = (req as AuthedRequest).rbacRole ?? "agent_operator";
    const { assetId = "PLANT-CHILLER-01", tagKey, value, roleOverride } = req.body as {
      assetId?: string;
      tagKey: string;
      value: number | boolean;
      roleOverride?: RbacRole;
    };
    if (roleOverride !== undefined) {
      if (!(roleOverride in ROLE_RANK)) {
        res.status(400).json({ ok: false, stage: "RBAC", error: "INVALID_ROLE", reason: `Invalid roleOverride '${String(roleOverride)}'` });
        return;
      }
      if (ROLE_RANK[roleOverride] > ROLE_RANK[callerRole]) {
        res.status(403).json({
          ok: false,
          stage: "RBAC",
          error: "RBAC_FORBIDDEN",
          reason: `Cannot elevate role from '${callerRole}' to '${roleOverride}' via roleOverride.`,
        });
        return;
      }
    }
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
    if (!requireRbacAdmin(req, res)) return;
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
    if (!requireRbacAdmin(req, res)) return;
    res.json({ ok: enterpriseStore.revokeApiKey(req.params.id) });
  });

  // ---- Enterprise Webhook Management (Feishu / DingTalk / WeCom / Slack) ----
  app.post("/api/enterprise/webhooks", checkAuth, (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const { name, provider, url, secret = "", events } = req.body as {
      name?: unknown;
      provider?: unknown;
      url?: unknown;
      secret?: unknown;
      events?: unknown;
    };
    const validProviders: WebhookProvider[] = ["feishu", "dingtalk", "wecom", "slack", "generic-hmac"];
    const cleanName = typeof name === "string" ? name.trim() : "";
    const cleanUrl = typeof url === "string" ? url.trim() : "";
    if (!cleanName) {
      res.status(400).json({ ok: false, error: "Webhook name is required." });
      return;
    }
    if (typeof provider !== "string" || !validProviders.includes(provider as WebhookProvider)) {
      res.status(400).json({ ok: false, error: `Invalid provider. Must be one of: ${validProviders.join(", ")}` });
      return;
    }
    try {
      const parsedUrl = new URL(cleanUrl);
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        res.status(400).json({ ok: false, error: "Webhook URL must use http:// or https:// protocol." });
        return;
      }
    } catch {
      res.status(400).json({ ok: false, error: "Valid webhook URL is required." });
      return;
    }
    const cleanEvents = Array.isArray(events)
      ? events.filter((e): e is string => typeof e === "string" && e.trim().length > 0)
      : ["hitl.created", "twin.blocked"];
    try {
      const ch = enterpriseStore.createWebhookChannel({
        name: cleanName,
        provider: provider as WebhookProvider,
        url: cleanUrl,
        secret: typeof secret === "string" ? secret : "",
        events: cleanEvents.length > 0 ? cleanEvents : ["hitl.created", "twin.blocked"],
      });
      res.json({ ok: true, channel: ch });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/enterprise/webhooks/:id", checkAuth, (req, res) => {
    if (!requireNonObserver(req, res)) return;
    res.json({ ok: enterpriseStore.deleteWebhookChannel(req.params.id) });
  });

  app.post("/api/enterprise/webhooks/test", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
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
    if (!requireNonObserver(req, res)) return;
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
    if (!requireNonObserver(req, res)) return;
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const closed = await sb.registry.close(req.body.port);
    sb.broadcast("ports:updated", sb.registry.list());
    res.json({ ok: closed });
  });

  app.post("/api/twins/:port/gpio-lock", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const board = sb.hwBus.getBoard(decodeURIComponent(req.params.port));
    if (!board) { res.status(404).json({ error: "Board not found" }); return; }
    const snap = board.setPhysicalWriteProtect(Boolean(req.body.locked));
    sb.broadcast("twin:updated", snap);
    res.json({ ok: true, snapshot: snap });
  });

  app.post("/api/twins/:port/estop", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const board = sb.hwBus.getBoard(decodeURIComponent(req.params.port));
    if (!board) { res.status(404).json({ error: "Board not found" }); return; }
    const snap = board.triggerPhysicalEstop(Boolean(req.body.reset));
    sb.broadcast("twin:updated", snap);
    res.json({ ok: true, snapshot: snap });
  });

  app.post("/api/approvals/:id/decide", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const updated = sb.policy.decide(req.params.id, Boolean(req.body.approved), req.body.note);
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ ok: true, request: updated });
  });

  // Cryptographically signed 1-click out-of-band approval callback (Feishu / DingTalk / Slack)
  app.get("/api/approvals/:id/callback", async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
    const decision = typeof req.query.decision === "string" ? req.query.decision.toLowerCase() : "approve";
    if (!token || (decision !== "approve" && decision !== "deny")) {
      res.status(400).json({ ok: false, error: "Query params 'token' and 'decision=approve|deny' are required." });
      return;
    }
    const outcome = sb.policy.decideWithToken(
      String(req.params.id),
      token,
      decision === "approve",
      "Out-of-band signed callback"
    );
    if (!outcome.ok) {
      res.status(403).json({ ok: false, error: outcome.reason ?? "Invalid callback token" });
      return;
    }
    const approved = decision === "approve";
    res.type("html").send(`<!doctype html><html><head><meta charset="utf-8"><title>SerialGuard HITL Callback</title></head>
<body style="font-family:system-ui,sans-serif;background:#090d16;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
<div style="max-width:480px;padding:28px;border-radius:16px;border:1px solid ${approved ? "#10b981" : "#f43f5e"};background:#0f172a">
<h2 style="margin:0 0 8px;color:${approved ? "#34d399" : "#fb7185"}">${approved ? "HITL Approved" : "HITL Denied"}</h2>
<p style="margin:0 0 12px;font-size:14px;color:#94a3b8">Request <code>${String(req.params.id)}</code> has been ${approved ? "approved" : "denied"} via cryptographic single-use token.</p>
<pre style="background:#020617;padding:12px;border-radius:8px;font-size:12px;overflow:auto">${outcome.request?.summary ?? ""}</pre>
</div></body></html>`);
  });

  app.get("/api/policies/yaml", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    res.json({ yaml: sb.policy.getPolicyYaml(), rules: sb.policy.getRules() });
  });

  app.put("/api/policies/yaml", checkAuth, async (req, res) => {
    if (!requireRbacAdmin(req, res)) return;
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const prevYaml = sb.policy.getPolicyYaml();
    if (enterpriseStore.listPolicyRevisions(1).length === 0) {
      enterpriseStore.savePolicyRevision("system", "Initial baseline policy", prevYaml);
    }
    const nextYaml = String(req.body.yaml || "");
    if (!req.body?.allowEmptyRules) {
      try {
        const parsed = parseYaml(nextYaml) as { rules?: unknown } | null;
        if (parsed && Array.isArray(parsed.rules) && parsed.rules.length === 0) {
          res.status(400).json({
            ok: false,
            errors: ["Policy must define at least 1 guardrail rule (pass allowEmptyRules: true to clear all rules)."],
          });
          return;
        }
      } catch {
        /* invalid YAML syntax will be reported by updatePolicyYaml */
      }
    }
    const result = sb.policy.updatePolicyYaml(nextYaml);
    if (!result.ok) { res.status(400).json(result); return; }
    const role = (req as AuthedRequest).rbacRole ?? "agent_operator";
    const note = typeof req.body.note === "string" && req.body.note.trim() ? req.body.note.trim() : "Policy YAML update";
    const revision = enterpriseStore.savePolicyRevision(role, note, nextYaml);
    res.json({ ...result, revision });
  });

  app.get("/api/policies/revisions", checkAuth, (_req, res) => {
    res.json({ revisions: enterpriseStore.listPolicyRevisions(30) });
  });

  app.post("/api/policies/revisions/:id/rollback", checkAuth, async (req, res) => {
    if (!requireRbacAdmin(req, res)) return;
    const revId = Number(req.params.id);
    const rev = enterpriseStore.getPolicyRevision(revId);
    if (!rev) {
      res.status(404).json({ ok: false, error: `Policy revision #${revId} not found` });
      return;
    }
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const result = sb.policy.updatePolicyYaml(rev.yamlContent);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    const role = (req as AuthedRequest).rbacRole ?? "agent_operator";
    const saved = enterpriseStore.savePolicyRevision(role, `Rollback to #${rev.id}`, rev.yamlContent);
    res.json({ ...result, rolledBackTo: rev.id, revision: saved });
  });

  app.post("/api/policies/dry-run", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const verdict = await sb.policy.dryRunEvaluate(req.body.port || "SIM://ESP32-THERMAL-RIG", req.body.command || "", req.body.yaml);
    res.json({ ok: true, verdict });
  });

  app.post("/api/policies/:id/toggle", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    res.json({ ok: true, rules: sb.policy.setRuleEnabled(req.params.id, Boolean(req.body.enabled)) });
  });

  app.post("/api/breakers/reset", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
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
    if (!requireNonObserver(req, res)) return;
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    if (req.body.restore) sb.policy.audit.restoreTamperedDemo();
    else sb.policy.audit.simulateTamper();
    const integrity = sb.policy.audit.verifyIntegrity();
    sb.broadcast("audit:integrity", integrity);
    res.json({ integrity, stats: sb.policy.audit.getStats(), records: sb.policy.audit.listRecent(50) });
  });

  app.post("/api/agent/chat", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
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

  // ---- Executive Compliance & Risk Posture Report (CEO / ISO 27001 / IEC 62443) ----
  app.get("/api/reports/executive", checkAuth, async (req, res) => {
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const auditStats = sb.policy.audit.getStats();
    const auditIntegrity = sb.policy.audit.verifyIntegrity();
    const traffic = upstreamProxy.listTraffic(200);
    const upstreams = upstreamProxy.listStatuses();
    const assets = fieldbus.getAllSnapshots();
    const cost = llmCostGuard.status();
    const xpia = xpiaGuard.getStats();
    const keys = enterpriseStore.listApiKeys();
    const manuals = manualRag.listManuals();

    const verdictBreakdown = {
      ALLOW: traffic.filter((t) => t.verdict === "ALLOW").length,
      BLOCKED: traffic.filter((t) => t.verdict === "BLOCKED").length,
      HITL: traffic.filter((t) => t.verdict === "HITL").length,
      XPIA_REDACTED: traffic.filter((t) => t.verdict === "XPIA_REDACTED").length,
      ERROR: traffic.filter((t) => t.verdict === "ERROR").length,
    };

    const report = {
      generatedAt: new Date().toISOString(),
      version: "5.1.0",
      complianceStandards: ["IEC 62443-3-3", "OWASP MCP Top 10", "ISO/IEC 27001 Audit Trail"],
      auditChain: {
        totalRecords: auditStats.totalEvents,
        integrityValid: auditIntegrity.valid,
        checkedRecords: auditIntegrity.totalEntries,
        blockedTotal: auditStats.blockedOrHeld,
        allowedTotal: auditStats.allowed,
      },
      mcpGateway: {
        mountedUpstreams: upstreams.length,
        connectedUpstreams: upstreams.filter((u) => u.connected).length,
        discoveredTools: upstreams.reduce((acc, u) => acc + u.toolCount, 0),
        trafficSampleSize: traffic.length,
        verdictBreakdown,
        avgLatencyMs:
          traffic.length > 0
            ? Number((traffic.reduce((s, t) => s + t.latencyMs, 0) / traffic.length).toFixed(1))
            : 0,
      },
      securityPosture: {
        activeRbacKeys: keys.filter((k) => !k.revoked).length,
        xpiaBlockedCount: xpia.totalBlocked,
        llmCostBreachedBuckets: cost.buckets.filter((b) => b.breached).length,
        llmGlobalSpendUsd: cost.buckets.find((b) => b.scope === "global")?.spentUsd ?? 0,
        llmGlobalLimitUsd: cost.buckets.find((b) => b.scope === "global")?.budgetUsd ?? 0,
      },
      otAndKnowledge: {
        monitoredPlcAssets: Object.keys(assets).length,
        indexedManuals: manuals.length,
        indexedManualChunks: manuals.reduce((s, m) => s + m.chunkCount, 0),
      },
    };

    if (String(req.query.format || "").toLowerCase() === "html") {
      res.setHeader("Content-Disposition", 'attachment; filename="serialguard-executive-report.html"');
      res.type("html").send(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>SerialGuard v5.1 Executive Compliance Report</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:32px}
.wrap{max-width:920px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;border-radius:14px;padding:28px;box-shadow:0 4px 20px rgba(15,23,42,.06)}
h1{margin:0 0 6px;font-size:22px} .sub{color:#475569;font-size:13px;margin-bottom:22px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:22px}
.card{border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#f8fafc}
.k{font-size:11px;color:#64748b;text-transform:uppercase} .v{font-size:20px;font-weight:700;margin-top:4px}
table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}
th,td{border:1px solid #e2e8f0;padding:8px 10px;text-align:left} th{background:#f1f5f9}
</style></head><body><div class="wrap">
<h1>SerialGuard v5.1 — 企业级合规与零信任风险态势报告</h1>
<div class="sub">生成时间: ${report.generatedAt} | 对齐标准: ${report.complianceStandards.join(" · ")}</div>
<div class="grid">
  <div class="card"><div class="k">SHA-256 审计链</div><div class="v">${report.auditChain.integrityValid ? "VALID (完整)" : "BROKEN"}</div></div>
  <div class="card"><div class="k">高危拦截次数</div><div class="v">${report.auditChain.blockedTotal + report.mcpGateway.verdictBreakdown.BLOCKED}</div></div>
  <div class="card"><div class="k">XPIA 注入清洗</div><div class="v">${report.securityPosture.xpiaBlockedCount}</div></div>
  <div class="card"><div class="k">LLM 成本消耗</div><div class="v">$${report.securityPosture.llmGlobalSpendUsd.toFixed(4)} / $${report.securityPosture.llmGlobalLimitUsd.toFixed(2)}</div></div>
</div>
<h3>MCP 安全代理与设备运维摘要</h3>
<table>
  <tr><th>指标项</th><th>当前数值</th><th>指标项</th><th>当前数值</th></tr>
  <tr><td>已挂载上游 MCP</td><td>${report.mcpGateway.connectedUpstreams} / ${report.mcpGateway.mountedUpstreams}</td><td>纳管工具总数</td><td>${report.mcpGateway.discoveredTools}</td></tr>
  <tr><td>实时流量样本 (放行/拦截/HITL)</td><td>${verdictBreakdown.ALLOW} / ${verdictBreakdown.BLOCKED} / ${verdictBreakdown.HITL}</td><td>平均响应延迟</td><td>${report.mcpGateway.avgLatencyMs} ms</td></tr>
  <tr><td>有效 RBAC 密钥</td><td>${report.securityPosture.activeRbacKeys}</td><td>受控 PLC 资产数</td><td>${report.otAndKnowledge.monitoredPlcAssets}</td></tr>
  <tr><td>已索引技术手册</td><td>${report.otAndKnowledge.indexedManuals} 份 (${report.otAndKnowledge.indexedManualChunks} 片段)</td><td>合规放行总数</td><td>${report.auditChain.allowedTotal}</td></tr>
</table>
</div></body></html>`);
      return;
    }

    res.json(report);
  });

  app.post("/api/scenarios/run", checkAuth, async (req, res) => {
    if (!requireNonObserver(req, res)) return;
    const sb = await sandboxes.getOrCreate(extractSandboxId(req));
    const { scenarioId, customTool, customArgs } = req.body as {
      scenarioId: string;
      customTool?: string;
      customArgs?: Record<string, unknown>;
    };
    const mcpClient = new Client({ name: "serialguard-verifier", version: "5.1.0" });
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
    const resolved = resolveAuthFromParts(
      req.headers,
      req.socket.remoteAddress,
      reqUrl.searchParams.get("token") || ""
    );
    if (!resolved.authorized) {
      ws.send(Buffer.from("\r\n[SerialGuard] Unauthorized (401): Invalid or missing RBAC token.\r\n", "utf-8"));
      ws.close(1008, "Unauthorized");
      return;
    }
    if (resolved.role === "observer") {
      ws.send(
        Buffer.from(
          "\r\n[SerialGuard] Forbidden (403): Role 'observer' is read-only and cannot attach interactive UART.\r\n",
          "utf-8"
        )
      );
      ws.close(1008, "RBAC Forbidden");
      return;
    }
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
