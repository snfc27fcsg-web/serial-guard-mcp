// ============================================================================
// OpenAPI 3.1 Document Generator (zod-to-openapi — official @asteasolutions)
// Single source of truth for REST endpoints; Scalar UI renders interactive docs.
// ============================================================================

import { OpenAPIRegistry, OpenApiGeneratorV31 } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

const registry = new OpenAPIRegistry();

registry.registerComponent("schemas", "ErrorResponse", {
  type: "object",
  required: ["error", "requestId"],
  properties: {
    error: { type: "string", example: "unauthorized" },
    message: { type: "string" },
    requestId: { type: "string", format: "uuid" },
  },
});

registry.registerComponent("schemas", "HealthLiveResponse", {
  type: "object",
  required: ["status", "uptimeSec", "hostname", "ts"],
  properties: {
    status: { type: "string", enum: ["ok"] },
    uptimeSec: { type: "integer" },
    hostname: { type: "string" },
    ts: { type: "string", format: "date-time" },
  },
});

registry.registerComponent("schemas", "HealthReadyResponse", {
  type: "object",
  required: ["status", "checks", "uptimeSec", "ts"],
  properties: {
    status: { type: "string", enum: ["ready", "degraded", "unavailable"] },
    checks: {
      type: "array",
      items: {
        type: "object",
        required: ["name", "ok", "latencyMs"],
        properties: {
          name: { type: "string" },
          ok: { type: "boolean" },
          detail: {},
          latencyMs: { type: "number" },
        },
      },
    },
    uptimeSec: { type: "integer" },
    ts: { type: "string", format: "date-time" },
  },
});

registry.registerComponent("schemas", "VersionResponse", {
  type: "object",
  required: ["name", "version", "node", "mcpTools", "ts"],
  properties: {
    name: { type: "string" },
    version: { type: "string" },
    node: { type: "string" },
    mcpTools: { type: "integer" },
    ts: { type: "string", format: "date-time" },
  },
});

registry.registerComponent("schemas", "McpToolDescriptor", {
  type: "object",
  required: ["name", "description"],
  properties: {
    name: { type: "string" },
    description: { type: "string" },
    inputSchema: { type: "object" },
  },
});

registry.registerPath({
  method: "get",
  path: "/health/live",
  tags: ["Operations"],
  summary: "Kubernetes liveness probe",
  responses: { 200: { description: "alive", content: { "application/json": { schema: { $ref: "#/components/schemas/HealthLiveResponse" } } } } },
});

registry.registerPath({
  method: "get",
  path: "/health/ready",
  tags: ["Operations"],
  summary: "Kubernetes readiness probe (sqlite + fieldbus + sandbox)",
  responses: {
    200: { description: "ready or degraded", content: { "application/json": { schema: { $ref: "#/components/schemas/HealthReadyResponse" } } } },
    503: { description: "unavailable", content: { "application/json": { schema: { $ref: "#/components/schemas/HealthReadyResponse" } } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/version",
  tags: ["Operations"],
  summary: "Service version and runtime info",
  responses: { 200: { description: "version", content: { "application/json": { schema: { $ref: "#/components/schemas/VersionResponse" } } } } },
});

registry.registerPath({
  method: "get",
  path: "/metrics",
  tags: ["Operations"],
  summary: "Prometheus OpenMetrics scrape endpoint",
  responses: { 200: { description: "text/openmetrics" } },
});

registry.registerPath({
  method: "post",
  path: "/mcp",
  tags: ["MCP"],
  summary: "Model Context Protocol Streamable HTTP endpoint (19 tools)",
  responses: { 200: { description: "MCP session stream" }, 401: { description: "unauthorized", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } } },
});

registry.registerPath({
  method: "get",
  path: "/api/overview",
  tags: ["Control Plane"],
  summary: "Full enterprise control-plane snapshot (assets, twins, audit, policies)",
  responses: { 200: { description: "overview snapshot" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "post",
  path: "/api/enterprise/assets",
  tags: ["Enterprise"],
  summary: "Upsert industrial asset + tag map",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "saved" }, 400: { description: "invalid payload" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "post",
  path: "/api/enterprise/rbac/keys",
  tags: ["Enterprise"],
  summary: "Issue scoped IEC 62443 RBAC API key",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "issued" }, 400: { description: "invalid role" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "get",
  path: "/api/audit/verify",
  tags: ["Compliance"],
  summary: "Verify SHA-256 tamper-evident audit chain integrity",
  responses: { 200: { description: "integrity report" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "get",
  path: "/api/audit/export.csv",
  tags: ["Compliance"],
  summary: "Export IEC 62443 / ISO 27001 forensic SHA-256 audit ledger as CSV",
  responses: { 200: { description: "text/csv" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "post",
  path: "/api/enterprise/tags/simulate",
  tags: ["Enterprise"],
  summary: "Run 60-second Pre-Execution Digital Twin ODE lookahead on a proposed PLC setpoint",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "60s trajectory forecast" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "post",
  path: "/api/enterprise/tags/write",
  tags: ["Enterprise"],
  summary: "Guarded IEEE Modbus TCP/RTU tag write (RBAC + Slew-Rate + 60s Twin + Feishu/DingTalk HITL)",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: {
    200: { description: "Modbus write committed" },
    422: { description: "Blocked by RBAC, Slew-Rate, 60s Digital Twin, or HITL" },
    401: { description: "unauthorized" },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/enterprise/webhooks",
  tags: ["Enterprise"],
  summary: "Register Feishu / DingTalk / WeCom / Slack / HMAC-SIEM out-of-band notification webhook",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "channel created" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "get",
  path: "/api/innovation/llm-cost/status",
  tags: ["AI Safety Innovation"],
  summary: "Inspect real-time SQLite-backed LLM Cost Circuit Breaker buckets and token spend",
  responses: { 200: { description: "cost breaker status" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "post",
  path: "/api/innovation/llm-cost/budget",
  tags: ["AI Safety Innovation"],
  summary: "Update global / asset / session USD budget threshold (non-observer RBAC required)",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "budget updated" }, 403: { description: "RBAC forbidden for observer" } },
});

registry.registerPath({
  method: "post",
  path: "/api/innovation/xpia/scan",
  tags: ["AI Safety Innovation"],
  summary: "Scan raw OT firmware / Modbus replies for indirect Cross-Domain Prompt Injection (XPIA)",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "sanitized scan report" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "get",
  path: "/api/innovation/replayer/list",
  tags: ["AI Safety Innovation"],
  summary: "List SQLite-persisted AI Agent decision graphs available for 60s sandbox replay",
  responses: { 200: { description: "captured traces" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "post",
  path: "/api/innovation/replayer/replay",
  tags: ["AI Safety Innovation"],
  summary: "Replay captured Agent decision trace across 60s ODE twin physics with optional counterfactual overrides",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "GraphDiff end-state report" }, 404: { description: "trace not found" } },
});

registry.registerPath({
  method: "get",
  path: "/api/auth/whoami",
  tags: ["Auth"],
  summary: "Inspect current authenticated RBAC role, key name, and allowedZones scope",
  responses: { 200: { description: "caller identity" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "get",
  path: "/api/proxy/upstreams",
  tags: ["MCP Proxy"],
  summary: "List mounted external Stdio / Streamable HTTP MCP upstreams and discovered tools",
  responses: { 200: { description: "upstream list" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "post",
  path: "/api/proxy/upstreams",
  tags: ["MCP Proxy"],
  summary: "Mount and connect an external Stdio or Streamable HTTP MCP server",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "upstream status" }, 403: { description: "RBAC forbidden" } },
});

registry.registerPath({
  method: "post",
  path: "/api/proxy/upstreams/{id}/invoke",
  tags: ["MCP Proxy"],
  summary: "Invoke a mounted upstream MCP tool through SerialGuard policy, RBAC zone scope, and XPIA guard",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "tool result" }, 403: { description: "zone scope denied" }, 422: { description: "guardrail blocked" } },
});

registry.registerPath({
  method: "get",
  path: "/api/proxy/traffic",
  tags: ["MCP Proxy"],
  summary: "Query SQLite-persisted Wireshark-style MCP proxy traffic events",
  responses: { 200: { description: "traffic events" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "get",
  path: "/api/manuals",
  tags: ["Hardware RAG"],
  summary: "List uploaded PDF/Markdown hardware datasheets & PLC manuals indexed in SQLite FTS5",
  responses: { 200: { description: "manual list" }, 401: { description: "unauthorized" } },
});

registry.registerPath({
  method: "post",
  path: "/api/manuals/upload",
  tags: ["Hardware RAG"],
  summary: "Upload base64 PDF/Markdown/TXT hardware manual into SQLite FTS5 BM25 index",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "indexed manual" }, 400: { description: "invalid payload" } },
});

registry.registerPath({
  method: "post",
  path: "/api/manuals/search",
  tags: ["Hardware RAG"],
  summary: "Search indexed hardware manuals using FTS5 BM25 + CJK hybrid retrieval",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  responses: { 200: { description: "search hits" } },
});

registry.registerPath({
  method: "get",
  path: "/api/policies/revisions",
  tags: ["Policies"],
  summary: "List historical YAML policy revisions stored in SQLite WAL",
  responses: { 200: { description: "policy revisions" } },
});

registry.registerPath({
  method: "post",
  path: "/api/policies/revisions/{id}/rollback",
  tags: ["Policies"],
  summary: "Rollback active guardrail policy YAML to a previous revision",
  responses: { 200: { description: "rolled back" }, 404: { description: "revision not found" } },
});

registry.registerPath({
  method: "get",
  path: "/api/approvals/{id}/callback",
  tags: ["HITL"],
  summary: "Cryptographically signed 1-click out-of-band approval/denial callback for Feishu/DingTalk/Slack",
  responses: { 200: { description: "HTML confirmation page" }, 403: { description: "invalid token" } },
});

registry.registerPath({
  method: "get",
  path: "/api/reports/executive",
  tags: ["Compliance"],
  summary: "Generate Executive Compliance & Risk Posture Report (JSON or ?format=html)",
  responses: { 200: { description: "executive report" }, 401: { description: "unauthorized" } },
});

export function buildOpenApiDocument(baseUrl: string): ReturnType<OpenApiGeneratorV31["generateDocument"]> {
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: "3.1.0",
    info: {
      title: "SerialGuard MCP — Enterprise OT Firewall API",
      version: "4.0.0",
      description: "Hardware-semantic AI Agent firewall & SCADA control plane. Bearer token = scoped RBAC key (sgk_*) or master SERIAL_GUARD_TOKEN.",
    },
    servers: [{ url: baseUrl }],
  });
}
