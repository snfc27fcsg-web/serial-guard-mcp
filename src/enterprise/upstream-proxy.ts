// ============================================================================
// Universal Transparent MCP Security Reverse Proxy Manager
// Mounts external Stdio or Streamable HTTP MCP servers (Postgres, Filesystem,
// SSH, K8s, custom automation), discovers their tools, forwards guarded
// `tools/call` traffic, and streams a real-time Wireshark-style traffic log.
// ============================================================================

import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { EnterpriseSqliteStore, UpstreamMcpConfig } from "./sqlite-store.js";

export interface DiscoveredUpstreamTool {
  upstreamId: string;
  upstreamName: string;
  originalName: string;
  proxiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface UpstreamMcpStatus {
  config: UpstreamMcpConfig;
  connected: boolean;
  lastError: string | null;
  latencyMs: number | null;
  toolCount: number;
  tools: Array<{ originalName: string; proxiedName: string; description: string }>;
}

export interface TrafficEvent {
  id: string;
  ts: string;
  source: "builtin" | "upstream";
  upstreamId: string;
  tool: string;
  callerRole: string;
  argsPreview: string;
  verdict: "ALLOW" | "BLOCKED" | "HITL" | "XPIA_REDACTED" | "ERROR";
  ruleId: string;
  latencyMs: number;
  xpiaFlagged: boolean;
  responsePreview: string;
}

interface UpstreamSession {
  config: UpstreamMcpConfig;
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport;
  tools: DiscoveredUpstreamTool[];
  connected: boolean;
  lastError: string | null;
  latencyMs: number | null;
}

function sanitizeToolPart(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_+/g, "_");
}

export class UpstreamMcpProxyManager {
  private sessions = new Map<string, UpstreamSession>();
  private trafficLog: TrafficEvent[] = [];
  private readonly maxTraffic = 200;
  private trafficListeners = new Set<(ev: TrafficEvent) => void>();

  constructor(private readonly store: EnterpriseSqliteStore) {
    try {
      this.trafficLog = this.store.listTrafficLog(this.maxTraffic).reverse();
    } catch {
      this.trafficLog = [];
    }
  }

  onTraffic(cb: (ev: TrafficEvent) => void): () => void {
    this.trafficListeners.add(cb);
    return () => this.trafficListeners.delete(cb);
  }

  recordTraffic(input: Omit<TrafficEvent, "id" | "ts">): TrafficEvent {
    const ev: TrafficEvent = {
      id: `trf_${crypto.randomUUID().slice(0, 8)}`,
      ts: new Date().toISOString(),
      ...input,
      argsPreview: input.argsPreview.slice(0, 320),
      responsePreview: input.responsePreview.slice(0, 360),
    };
    this.trafficLog.push(ev);
    if (this.trafficLog.length > this.maxTraffic) {
      this.trafficLog.shift();
    }
    try {
      this.store.appendTrafficLog(ev);
    } catch {
      /* ignore persistence error if db closed during shutdown */
    }
    for (const cb of this.trafficListeners) {
      try {
        cb(ev);
      } catch {
        /* ignore subscriber errors */
      }
    }
    return ev;
  }

  listTraffic(limit = 80): TrafficEvent[] {
    return this.trafficLog.slice(-limit).reverse();
  }

  async connectAllEnabled(): Promise<void> {
    const configs = this.store.listUpstreams().filter((c) => c.enabled);
    for (const cfg of configs) {
      await this.connectUpstream(cfg.id);
    }
  }

  async addAndConnect(
    input: Omit<UpstreamMcpConfig, "createdAt">
  ): Promise<UpstreamMcpStatus> {
    const saved = this.store.upsertUpstream(input);
    if (saved.enabled) {
      return await this.connectUpstream(saved.id);
    }
    await this.disconnectUpstream(saved.id);
    return this.getStatusForConfig(saved);
  }

  async removeUpstream(id: string): Promise<boolean> {
    await this.disconnectUpstream(id);
    return this.store.deleteUpstream(id);
  }

  async disconnectUpstream(id: string): Promise<void> {
    const existing = this.sessions.get(id);
    if (!existing) return;
    this.sessions.delete(id);
    try {
      await existing.transport.close();
    } catch {
      /* ignore */
    }
    try {
      await existing.client.close();
    } catch {
      /* ignore */
    }
  }

  async connectUpstream(id: string): Promise<UpstreamMcpStatus> {
    const cfg = this.store.getUpstream(id);
    if (!cfg) {
      throw new Error(`Upstream MCP '${id}' not found`);
    }

    await this.disconnectUpstream(id);

    const t0 = performance.now();
    const client = new Client({ name: "serialguard-mcp-proxy", version: "5.1.0" });
    let transport: StdioClientTransport | StreamableHTTPClientTransport;

    try {
      if (cfg.transport === "stdio") {
        if (!cfg.command) throw new Error("Stdio upstream requires a command executable");
        transport = new StdioClientTransport({
          command: cfg.command,
          args: cfg.args ?? [],
          env: Object.keys(cfg.env ?? {}).length > 0 ? { ...process.env, ...cfg.env } as Record<string, string> : undefined,
        });
      } else {
        if (!cfg.url) throw new Error("HTTP upstream requires a Streamable HTTP URL");
        transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
          requestInit: Object.keys(cfg.headers ?? {}).length > 0 ? { headers: cfg.headers } : undefined,
        });
      }

      await client.connect(transport);
      const { tools } = await client.listTools();
      const latencyMs = Number((performance.now() - t0).toFixed(1));

      const discovered: DiscoveredUpstreamTool[] = tools.map((t) => ({
        upstreamId: cfg.id,
        upstreamName: cfg.name,
        originalName: t.name,
        proxiedName: `${sanitizeToolPart(cfg.id)}__${sanitizeToolPart(t.name)}`,
        description: `[Upstream: ${cfg.name}] ${t.description || t.name}`,
        inputSchema: (t.inputSchema as Record<string, unknown>) || { type: "object", properties: {} },
      }));

      this.sessions.set(cfg.id, {
        config: cfg,
        client,
        transport,
        tools: discovered,
        connected: true,
        lastError: null,
        latencyMs,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.sessions.set(cfg.id, {
        config: cfg,
        client,
        transport: undefined as unknown as StdioClientTransport,
        tools: [],
        connected: false,
        lastError: msg,
        latencyMs: Number((performance.now() - t0).toFixed(1)),
      });
    }

    return this.getStatusForConfig(cfg);
  }

  private getStatusForConfig(cfg: UpstreamMcpConfig): UpstreamMcpStatus {
    const sess = this.sessions.get(cfg.id);
    if (!sess) {
      return {
        config: cfg,
        connected: false,
        lastError: cfg.enabled ? "Not connected" : "Disabled",
        latencyMs: null,
        toolCount: 0,
        tools: [],
      };
    }
    return {
      config: cfg,
      connected: sess.connected,
      lastError: sess.lastError,
      latencyMs: sess.latencyMs,
      toolCount: sess.tools.length,
      tools: sess.tools.map((t) => ({
        originalName: t.originalName,
        proxiedName: t.proxiedName,
        description: t.description,
      })),
    };
  }

  listStatuses(): UpstreamMcpStatus[] {
    return this.store.listUpstreams().map((cfg) => this.getStatusForConfig(cfg));
  }

  getAllProxiedTools(): DiscoveredUpstreamTool[] {
    const out: DiscoveredUpstreamTool[] = [];
    for (const sess of this.sessions.values()) {
      if (sess.connected) {
        out.push(...sess.tools);
      }
    }
    return out;
  }

  async callUpstreamTool(
    upstreamId: string,
    originalName: string,
    args: Record<string, unknown>
  ): Promise<{ isError: boolean; text: string }> {
    const sess = this.sessions.get(upstreamId);
    if (!sess || !sess.connected) {
      throw new Error(`Upstream MCP '${upstreamId}' is not connected`);
    }
    const res = await sess.client.callTool(
      { name: originalName, arguments: args },
      undefined,
      { timeout: 60_000 }
    );
    const text = Array.isArray(res.content)
      ? res.content
          .map((c) => ("text" in c ? String(c.text) : JSON.stringify(c)))
          .join("\n")
      : JSON.stringify(res);
    return { isError: Boolean(res.isError), text };
  }

  async closeAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys());
    for (const id of ids) {
      await this.disconnectUpstream(id);
    }
  }
}
