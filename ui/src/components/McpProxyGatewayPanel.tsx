import React, { useState } from "react";
import { toast } from "sonner";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Copy,
  Network,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  X,
  Play,
  Download,
  Zap,
} from "lucide-react";
import type { TrafficEvent, UpstreamMcpStatus } from "../types";

interface Props {
  upstreams: UpstreamMcpStatus[];
  traffic: TrafficEvent[];
  sandboxId: string;
  zh: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefresh: () => Promise<void>;
  onRunDemoTraffic?: () => Promise<void>;
  onOpenQuickConnect?: () => void;
}

const VERDICT_BADGE: Record<TrafficEvent["verdict"], string> = {
  ALLOW: "border-emerald-500/40 bg-emerald-950/50 text-emerald-300",
  BLOCKED: "border-red-500/50 bg-red-950/60 text-red-300",
  HITL: "border-amber-500/50 bg-amber-950/60 text-amber-300",
  XPIA_REDACTED: "border-rose-500/60 bg-rose-950/70 text-rose-200",
  ERROR: "border-slate-600 bg-slate-900 text-slate-300",
};

export function McpProxyGatewayPanel({
  upstreams,
  traffic,
  sandboxId,
  zh,
  apiFetch,
  onRefresh,
  onRunDemoTraffic,
  onOpenQuickConnect,
}: Props) {
  const [showAdd, setShowAdd] = useState(false);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("-y @modelcontextprotocol/server-filesystem D:\\APP");
  const [url, setUrl] = useState("http://127.0.0.1:8080/mcp");
  const [headersJson, setHeadersJson] = useState("{}");
  const [saving, setSaving] = useState(false);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [runnerTarget, setRunnerTarget] = useState<{ upstreamId: string; toolName: string; proxiedName: string } | null>(null);
  const [runnerArgsJson, setRunnerArgsJson] = useState("{}");
  const [runnerBusy, setRunnerBusy] = useState(false);
  const [runnerOutput, setRunnerOutput] = useState<Record<string, unknown> | null>(null);

  const handleMountUpstream = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      let headers: Record<string, string> = {};
      if (transport === "http" && headersJson.trim()) {
        headers = JSON.parse(headersJson);
      }
      const args = argsText
        .trim()
        .split(/\s+/)
        .filter(Boolean);

      const res = await apiFetch("/api/proxy/upstreams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: id.trim(),
          name: name.trim(),
          transport,
          command: transport === "stdio" ? command.trim() : undefined,
          args: transport === "stdio" ? args : [],
          url: transport === "http" ? url.trim() : undefined,
          headers: transport === "http" ? headers : {},
          enabled: true,
        }),
      });
      const data = await res.json();
      await onRefresh();
      if (res.ok && data.ok) {
        if (data.upstream?.connected) {
          toast.success(
            zh
              ? `已挂载上游 MCP [${data.upstream.config.id}]，自动发现 ${data.upstream.toolCount} 个受保护工具`
              : `Mounted upstream [${data.upstream.config.id}] (${data.upstream.toolCount} tools discovered)`
          );
        } else {
          toast.warning(
            zh
              ? `已保存配置，但连接上游失败: ${data.upstream?.lastError}`
              : `Saved upstream, connection failed: ${data.upstream?.lastError}`
          );
        }
        setShowAdd(false);
        setId("");
        setName("");
      } else {
        toast.error(data.error || "Failed to mount upstream MCP");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReconnect = async (uid: string) => {
    const res = await apiFetch(`/api/proxy/upstreams/${encodeURIComponent(uid)}/reconnect`, { method: "POST" });
    const data = await res.json();
    await onRefresh();
    if (data.upstream?.connected) toast.success(zh ? `上游 ${uid} 重连成功` : `Reconnected ${uid}`);
    else toast.error(data.upstream?.lastError || "Reconnect failed");
  };

  const handleRemove = async (uid: string) => {
    await apiFetch(`/api/proxy/upstreams/${encodeURIComponent(uid)}`, { method: "DELETE" });
    await onRefresh();
    toast.info(zh ? `已卸载上游 MCP ${uid}` : `Removed ${uid}`);
  };

  const copyClientJson = () => {
    const cfg = JSON.stringify(
      {
        mcpServers: {
          "serialguard-gateway": {
            url: `${window.location.origin}/mcp`,
            headers: { "x-sandbox-session": sandboxId },
          },
        },
      },
      null,
      2
    );
    void navigator.clipboard.writeText(cfg);
    toast.success(zh ? "已复制网关 /mcp 客户端接入配置" : "Copied Gateway /mcp JSON");
  };

  const filteredTraffic = traffic.filter((t) => {
    if (!filterText.trim()) return true;
    const q = filterText.toLowerCase();
    return (
      t.tool.toLowerCase().includes(q) ||
      t.upstreamId.toLowerCase().includes(q) ||
      t.verdict.toLowerCase().includes(q) ||
      t.argsPreview.toLowerCase().includes(q)
    );
  });

  const totalProxiedTools = upstreams.reduce((s, u) => s + (u.connected ? u.toolCount : 0), 0);

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* Section 1: Upstream MCP Server Pool */}
      <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <Network className="h-4 w-4 text-cyan-400" />
            <div>
              <h2 className="font-bold text-slate-100">
                {zh
                  ? "通用 MCP 安全反向代理池 (Upstream MCP Reverse Proxy)"
                  : "UNIVERSAL MCP SECURITY REVERSE PROXY POOL"}
              </h2>
              <p className="text-[11px] text-slate-400">
                {zh
                  ? `挂载任意外部 Stdio / Streamable HTTP MCP Server，统一经策略引擎、HITL 审批与 XPIA 清洗后暴露给客户端（内置 21 工具 + 上游 ${totalProxiedTools} 工具）`
                  : `Mount any external Stdio or Streamable HTTP MCP Server behind RBAC, YAML policy, HITL & XPIA sanitization (21 built-in + ${totalProxiedTools} proxied tools)`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={copyClientJson}
              className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-cyan-500/50"
            >
              <Copy className="h-3.5 w-3.5" />
              {zh ? "复制客户端配置" : "Client JSON"}
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((s) => !s)}
              className="flex items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-600/25 px-3 py-1.5 font-bold text-cyan-200 hover:bg-cyan-600/40"
            >
              {showAdd ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {zh ? "挂载上游 MCP Server" : "Mount Upstream MCP"}
            </button>
          </div>
        </div>

        {showAdd && (
          <form onSubmit={handleMountUpstream} className="mb-4 space-y-3 rounded-lg border border-cyan-900/60 bg-[#080c14] p-3.5">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-[10px] text-slate-400">Upstream ID (Tool Prefix)</label>
                <input
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                  placeholder="fs_prod"
                  required
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-slate-400">{zh ? "服务名称" : "Display Name"}</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Filesystem MCP / Postgres MCP"
                  required
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-slate-400">Transport</label>
                <select
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as "stdio" | "http")}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-cyan-300"
                >
                  <option value="stdio">Stdio Subprocess (npx / python / node)</option>
                  <option value="http">Streamable HTTP (/mcp URL)</option>
                </select>
              </div>
            </div>

            {transport === "stdio" ? (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                <div className="md:col-span-3">
                  <label className="mb-1 block text-[10px] text-slate-400">Executable Command</label>
                  <input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx"
                    required
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div className="md:col-span-9">
                  <label className="mb-1 block text-[10px] text-slate-400">Arguments (Space-separated)</label>
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-filesystem D:\workspace"
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                <div className="md:col-span-7">
                  <label className="mb-1 block text-[10px] text-slate-400">Streamable HTTP Endpoint</label>
                  <input
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="http://127.0.0.1:8080/mcp"
                    required
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div className="md:col-span-5">
                  <label className="mb-1 block text-[10px] text-slate-400">Custom Headers JSON</label>
                  <input
                    value={headersJson}
                    onChange={(e) => setHeadersJson(e.target.value)}
                    placeholder='{"Authorization":"Bearer ..."}'
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg border border-emerald-500/50 bg-emerald-600/25 px-4 py-1.5 font-bold text-emerald-200 hover:bg-emerald-600/40 disabled:opacity-40"
              >
                {saving ? (zh ? "正在握手并发现工具..." : "Connecting...") : zh ? "保存并建立代理通道" : "Connect & Proxy"}
              </button>
            </div>
          </form>
        )}

        {upstreams.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#080c14] p-5 text-center text-slate-400">
            <Server className="mx-auto mb-2 h-6 w-6 text-slate-600" />
            <div>
              {zh
                ? "当前仅运行内置 21 个硬件/手册 RAG 工具。点击右上角「挂载上游 MCP Server」，即可把 Postgres、Filesystem、SSH、K8s 或自研 MCP 纳入统一安全防护。"
                : "No external upstream MCP servers mounted yet. Click 'Mount Upstream MCP' above to proxy Postgres, Filesystem, SSH, or K8s MCP servers."}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {upstreams.map((u) => (
              <div key={u.config.id} className="rounded-lg border border-slate-800 bg-[#080c14] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-cyan-300">[{u.config.id}]</span>{" "}
                    <span className="font-semibold text-slate-100">{u.config.name}</span>
                  </div>
                  <span
                    className={`rounded border px-2 py-0.5 text-[10px] font-bold ${
                      u.connected
                        ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-300"
                        : "border-red-500/40 bg-red-950/60 text-red-300"
                    }`}
                  >
                    {u.connected ? `ONLINE · ${u.toolCount} tools (${u.latencyMs}ms)` : "DISCONNECTED"}
                  </span>
                </div>
                <div className="mt-1 truncate text-[11px] text-slate-400">
                  {u.config.transport === "stdio"
                    ? `stdio: ${u.config.command} ${u.config.args.join(" ")}`
                    : `http: ${u.config.url}`}
                </div>
                {u.lastError && <div className="mt-1 text-[10px] text-red-400">{u.lastError}</div>}
                {u.tools.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {u.tools.slice(0, 8).map((t) => (
                      <button
                        type="button"
                        key={t.proxiedName}
                        onClick={() => {
                          setRunnerTarget({
                            upstreamId: u.config.id,
                            toolName: t.originalName,
                            proxiedName: t.proxiedName,
                          });
                          setRunnerArgsJson("{}");
                          setRunnerOutput(null);
                        }}
                        className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10px] text-cyan-200 hover:border-cyan-500"
                        title={zh ? "点击通过防火墙试跑该工具" : "Click to test this tool through firewall"}
                      >
                        ▶ {t.proxiedName}
                      </button>
                    ))}
                    {u.tools.length > 8 && (
                      <span className="text-[10px] text-slate-500">+{u.tools.length - 8} more</span>
                    )}
                  </div>
                )}
                <div className="mt-2.5 flex justify-end gap-2 border-t border-slate-800/80 pt-2">
                  <button
                    type="button"
                    onClick={() => void handleReconnect(u.config.id)}
                    className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:border-cyan-500"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {zh ? "重连" : "Reconnect"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRemove(u.config.id)}
                    className="flex items-center gap-1 rounded border border-red-500/40 bg-red-950/30 px-2 py-1 text-[10px] text-red-300 hover:bg-red-900/50"
                  >
                    <Trash2 className="h-3 w-3" />
                    {zh ? "卸载" : "Remove"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {runnerTarget && (
          <div className="mt-4 rounded-lg border border-cyan-500/40 bg-[#080d17] p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-cyan-300">
                <Play className="h-3.5 w-3.5" />
                <span>
                  {zh ? "上游 MCP 工具防火墙联调器:" : "Upstream Tool Firewall Runner:"} {runnerTarget.proxiedName}
                </span>
              </div>
              <button type="button" onClick={() => setRunnerTarget(null)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
              <textarea
                rows={3}
                value={runnerArgsJson}
                onChange={(e) => setRunnerArgsJson(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 p-2 font-mono text-[11px] text-cyan-100 md:col-span-9"
              />
              <button
                type="button"
                disabled={runnerBusy}
                onClick={async () => {
                  setRunnerBusy(true);
                  try {
                    const parsedArgs = JSON.parse(runnerArgsJson || "{}");
                    const res = await apiFetch(`/api/proxy/upstreams/${encodeURIComponent(runnerTarget.upstreamId)}/invoke`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ toolName: runnerTarget.toolName, arguments: parsedArgs }),
                    });
                    const data = await res.json();
                    setRunnerOutput(data);
                    await onRefresh();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : "Invalid JSON");
                  } finally {
                    setRunnerBusy(false);
                  }
                }}
                className="flex items-center justify-center gap-1.5 rounded border border-emerald-500/50 bg-emerald-600/25 px-3 py-2 font-bold text-emerald-200 hover:bg-emerald-600/40 disabled:opacity-40 md:col-span-3"
              >
                <Play className="h-3.5 w-3.5" />
                {runnerBusy ? (zh ? "执行中..." : "Running...") : zh ? "经防火墙试跑" : "Run Guarded"}
              </button>
            </div>
            {runnerOutput && (
              <pre className="mt-2 max-h-40 overflow-auto rounded border border-slate-800 bg-black/60 p-2 text-[11px] text-emerald-200">
                {JSON.stringify(runnerOutput, null, 2)}
              </pre>
            )}
          </div>
        )}
      </section>

      {/* Section 2: Live Wireshark-style MCP Traffic Inspector */}
      <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-400" />
            <span className="font-bold text-slate-100">
              {zh ? "实时 MCP 协议流量审计台 (Live Traffic Inspector)" : "LIVE MCP PROTOCOL TRAFFIC INSPECTOR"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={zh ? "按工具名 / 裁决 / 参数过滤..." : "Filter by tool, verdict, or args..."}
              className="w-56 rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-200 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                const blob = new Blob([JSON.stringify(traffic, null, 2)], { type: "application/json" });
                const u = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = u;
                a.download = `serialguard-traffic-${Date.now()}.json`;
                a.click();
                URL.revokeObjectURL(u);
              }}
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:border-cyan-500"
            >
              <Download className="h-3 w-3" />
              JSON
            </button>
          </div>
        </div>

        <div className="mb-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
          {[
            { k: zh ? "总流量" : "Total", v: traffic.length, cls: "text-slate-100" },
            { k: "ALLOW", v: traffic.filter((t) => t.verdict === "ALLOW").length, cls: "text-emerald-300" },
            { k: "BLOCKED", v: traffic.filter((t) => t.verdict === "BLOCKED").length, cls: "text-red-300" },
            { k: "HITL", v: traffic.filter((t) => t.verdict === "HITL").length, cls: "text-amber-300" },
            { k: "XPIA", v: traffic.filter((t) => t.xpiaFlagged).length, cls: "text-rose-300" },
            {
              k: "Avg RTT",
              v: `${traffic.length ? (traffic.reduce((s, t) => s + t.latencyMs, 0) / traffic.length).toFixed(1) : "0.0"}ms`,
              cls: "text-cyan-300",
            },
          ].map((stat) => (
            <div key={stat.k} className="rounded border border-slate-800/80 bg-[#080c14] px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">{stat.k}</div>
              <div className={`text-sm font-bold ${stat.cls}`}>{stat.v}</div>
            </div>
          ))}
        </div>

        <div className="max-h-[380px] overflow-y-auto rounded-lg border border-slate-800 bg-[#070a10]">
          <table className="w-full text-left text-[11px]">
            <thead className="sticky top-0 bg-slate-900/95 text-[10px] uppercase text-slate-400">
              <tr>
                <th className="px-2.5 py-2 w-6" />
                <th className="px-2.5 py-2">{zh ? "时间" : "Time"}</th>
                <th className="px-2.5 py-2">{zh ? "目标 / 上游" : "Target"}</th>
                <th className="px-2.5 py-2">Tool</th>
                <th className="px-2.5 py-2">{zh ? "裁决" : "Verdict"}</th>
                <th className="px-2.5 py-2">{zh ? "命中规则" : "Rule"}</th>
                <th className="px-2.5 py-2">{zh ? "耗时" : "RTT"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredTraffic.map((ev) => {
                const open = expandedRow === ev.id;
                return (
                  <React.Fragment key={ev.id}>
                    <tr
                      onClick={() => setExpandedRow(open ? null : ev.id)}
                      className="cursor-pointer hover:bg-slate-900/50"
                    >
                      <td className="px-2.5 py-2 text-slate-500">
                        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      </td>
                      <td className="px-2.5 py-2 text-slate-400 whitespace-nowrap">
                        {new Date(ev.ts).toLocaleTimeString()}
                      </td>
                      <td className="px-2.5 py-2 text-slate-300 whitespace-nowrap">{ev.upstreamId}</td>
                      <td className="px-2.5 py-2 font-bold text-cyan-300">{ev.tool}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${VERDICT_BADGE[ev.verdict]}`}>
                          {ev.verdict}
                        </span>
                        {ev.xpiaFlagged && (
                          <ShieldAlert className="ml-1 inline h-3.5 w-3.5 text-rose-400" />
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-slate-400">{ev.ruleId}</td>
                      <td className="px-2.5 py-2 text-slate-400 whitespace-nowrap">{ev.latencyMs}ms</td>
                    </tr>
                    {open && (
                      <tr className="bg-[#0b0f17]">
                        <td colSpan={7} className="px-4 py-2.5">
                          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                            <div>
                              <div className="mb-1 text-[10px] text-slate-400">Request Args ({ev.callerRole}):</div>
                              <pre className="max-h-28 overflow-auto rounded bg-black/50 p-2 text-[10px] text-cyan-200">
                                {ev.argsPreview}
                              </pre>
                            </div>
                            <div>
                              <div className="mb-1 text-[10px] text-slate-400">Response / Decision:</div>
                              <pre className="max-h-28 overflow-auto rounded bg-black/50 p-2 text-[10px] text-emerald-200">
                                {ev.responsePreview}
                              </pre>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {filteredTraffic.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    <div>
                      {zh
                        ? "暂无 MCP 调用流量。连接 Cursor / Claude Desktop 或运行演练，流量将在此毫秒级上屏。"
                        : "No MCP traffic captured yet. Connect Cursor, Claude Desktop, or run a live demo."}
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          if (onRunDemoTraffic) {
                            await onRunDemoTraffic();
                          } else {
                            await apiFetch("/api/scenarios/run", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ scenarioId: "safe_cooling" }),
                            });
                            await apiFetch("/api/scenarios/run", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ scenarioId: "gcode_hotend_overtemp" }),
                            });
                            await onRefresh();
                            toast.success(zh ? "已生成实时放行/拦截流量样本" : "Generated live ALLOW/DENY traffic samples");
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/50 bg-emerald-600/20 px-3 py-1.5 font-bold text-emerald-200 hover:bg-emerald-600/35"
                      >
                        <Play className="h-3.5 w-3.5" />
                        {zh ? "运行演练生成实时流量" : "Generate Demo Traffic"}
                      </button>
                      {onOpenQuickConnect && (
                        <button
                          type="button"
                          onClick={onOpenQuickConnect}
                          className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-600/20 px-3 py-1.5 font-bold text-cyan-200 hover:bg-cyan-600/35"
                        >
                          <Zap className="h-3.5 w-3.5" />
                          {zh ? "3 步接入向导" : "Quick Connect Wizard"}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
