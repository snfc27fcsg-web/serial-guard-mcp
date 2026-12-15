import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  History,
  CheckCircle2,
  XCircle,
  Clock,
  Terminal,
  Network,
  GitBranch,
  RotateCcw,
  Download,
  Search,
  ChevronDown,
  ChevronRight,
  Play,
  RefreshCw,
} from "lucide-react";
import type { OverviewResponse, PolicyRevisionRecord, PendingApprovalRequest } from "../types";

interface Props {
  overview: OverviewResponse;
  zh: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefresh: () => Promise<void>;
  onJumpToReplay: (traceId: string) => void;
}

type HistorySubTab = "approvals" | "commands" | "traffic" | "changes";

const APPROVAL_STATUS_CLS: Record<PendingApprovalRequest["status"], string> = {
  approved: "border-emerald-500/40 bg-emerald-950/50 text-emerald-300",
  denied: "border-red-500/40 bg-red-950/50 text-red-300",
  expired: "border-slate-600 bg-slate-900 text-slate-400",
  toctou_aborted: "border-fuchsia-500/50 bg-fuchsia-950/50 text-fuchsia-300",
  pending: "border-amber-500/50 bg-amber-950/50 text-amber-300",
};

export function HistoryCenterPanel({ overview, zh, apiFetch, onRefresh, onJumpToReplay }: Props) {
  const [subTab, setSubTab] = useState<HistorySubTab>("approvals");
  const [cmdSearch, setCmdSearch] = useState("");
  const [verdictFilter, setVerdictFilter] = useState<string>("ALL");
  const [trafficSearch, setTrafficSearch] = useState("");
  const [expandedTrafficId, setExpandedTrafficId] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<PolicyRevisionRecord[]>([]);
  const [loadingRevs, setLoadingRevs] = useState(false);

  const loadRevisions = useCallback(async () => {
    setLoadingRevs(true);
    try {
      const res = await apiFetch("/api/policies/revisions");
      if (res.ok) {
        const data = await res.json();
        setRevisions(data.revisions || []);
      }
    } catch {
      /* ignore */
    } finally {
      setLoadingRevs(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    void loadRevisions();
  }, [loadRevisions]);

  const allApprovals = [...overview.approvals.pending, ...overview.approvals.recent].sort(
    (a, b) => b.createdAt - a.createdAt
  );
  const allAudit = [...overview.audit.records].reverse();
  const allTraffic = overview.enterprise?.proxy?.recentTraffic ?? [];
  const allTraces = overview.enterprise?.innovation?.traces ?? [];

  const filteredAudit = allAudit.filter((rec) => {
    if (verdictFilter !== "ALL" && rec.verdict !== verdictFilter) return false;
    if (!cmdSearch.trim()) return true;
    const q = cmdSearch.toLowerCase();
    return (
      rec.tool.toLowerCase().includes(q) ||
      rec.commandPreview.toLowerCase().includes(q) ||
      rec.ruleId.toLowerCase().includes(q) ||
      rec.port.toLowerCase().includes(q)
    );
  });

  const filteredTraffic = allTraffic.filter((t) => {
    if (!trafficSearch.trim()) return true;
    const q = trafficSearch.toLowerCase();
    return (
      t.tool.toLowerCase().includes(q) ||
      t.upstreamId.toLowerCase().includes(q) ||
      t.verdict.toLowerCase().includes(q) ||
      t.argsPreview.toLowerCase().includes(q)
    );
  });

  const downloadAuditCsv = async () => {
    const res = await apiFetch("/api/audit/export.csv");
    if (!res.ok) {
      toast.error(zh ? "导出审计 CSV 失败" : "Failed to export CSV");
      return;
    }
    const csv = await res.text();
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = `serialguard-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(dlUrl);
    toast.success(zh ? "已导出审计日志 CSV" : "Exported Audit CSV");
  };

  const handleRollback = async (revId: number) => {
    const res = await apiFetch(`/api/policies/revisions/${revId}/rollback`, { method: "POST" });
    if (res.ok) {
      toast.success(zh ? `已回滚至策略版本 #${revId}` : `Rolled back to revision #${revId}`);
      await loadRevisions();
      await onRefresh();
    } else {
      toast.error(zh ? "策略回滚失败" : "Rollback failed");
    }
  };

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* Header & Sub-Tab Switcher */}
      <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <History className="h-4 w-4 text-cyan-400" />
            <div>
              <h2 className="font-bold text-slate-100">
                {zh ? "全景历史记录中心 (History & Audit Center)" : "UNIFIED HISTORY & AUDIT CENTER"}
              </h2>
              <p className="text-[11px] text-slate-400">
                {zh
                  ? "集中回溯人工审批记录、硬件指令审计、MCP 代理流量、AI 决策轨迹与策略版本变更。"
                  : "Trace HITL approvals, hardware commands, MCP traffic, AI decision traces, and policy revisions."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              void onRefresh();
              void loadRevisions();
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-300 hover:border-cyan-500/50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {zh ? "刷新记录" : "Refresh"}
          </button>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSubTab("approvals")}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition ${
              subTab === "approvals"
                ? "border-amber-400/60 bg-amber-950/40 text-amber-200"
                : "border-slate-800 bg-[#080c14] text-slate-400 hover:text-slate-200"
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>{zh ? `人工审批历史 (${allApprovals.length})` : `HITL Approvals (${allApprovals.length})`}</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab("commands")}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition ${
              subTab === "commands"
                ? "border-cyan-400/60 bg-cyan-950/40 text-cyan-200"
                : "border-slate-800 bg-[#080c14] text-slate-400 hover:text-slate-200"
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>{zh ? `硬件指令审计 (${allAudit.length})` : `Hardware Commands (${allAudit.length})`}</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab("traffic")}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition ${
              subTab === "traffic"
                ? "border-emerald-400/60 bg-emerald-950/40 text-emerald-200"
                : "border-slate-800 bg-[#080c14] text-slate-400 hover:text-slate-200"
            }`}
          >
            <Network className="h-3.5 w-3.5" />
            <span>{zh ? `MCP 流量历史 (${allTraffic.length})` : `MCP Traffic (${allTraffic.length})`}</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab("changes")}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition ${
              subTab === "changes"
                ? "border-violet-400/60 bg-violet-950/40 text-violet-200"
                : "border-slate-800 bg-[#080c14] text-slate-400 hover:text-slate-200"
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>
              {zh
                ? `AI 轨迹与策略变更 (${allTraces.length + revisions.length})`
                : `Traces & Policy Changes (${allTraces.length + revisions.length})`}
            </span>
          </button>
        </div>
      </section>

      {/* Sub-tab 1: HITL Approvals History */}
      {subTab === "approvals" && (
        <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4">
          {allApprovals.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 bg-[#080c14] p-8 text-center text-slate-400">
              <Clock className="mx-auto mb-2 h-6 w-6 text-slate-600" />
              <div>
                {zh
                  ? "暂无人工审批历史记录。在「态势总览」触发高危断电演练或下发高危指令后，所有挂起、批准、拒绝及 TOCTOU 熔断记录都会在此留痕。"
                  : "No HITL approval history yet. Trigger a high-risk scenario to see approval records here."}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {allApprovals.map((item) => (
                <div key={item.id} className="rounded-lg border border-slate-800 bg-[#080c14] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-bold uppercase ${APPROVAL_STATUS_CLS[item.status]}`}>
                        {item.status}
                      </span>
                      <span className="font-bold text-cyan-300">{item.tool}</span>
                      <span className="text-slate-400">@ {item.port}</span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-amber-300">{item.ruleId}</span>
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {zh ? "发起:" : "Created:"} {new Date(item.createdAt).toLocaleString()}
                      {item.resolvedAt && ` · ${zh ? "裁决:" : "Resolved:"} ${new Date(item.resolvedAt).toLocaleTimeString()}`}
                    </div>
                  </div>
                  <div className="mt-1.5 text-slate-200">{item.summary}</div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded bg-black/50 px-2.5 py-1.5 text-[11px]">
                    <code className="text-amber-200">{item.commandPreview}</code>
                    <span className="text-[10px] text-slate-400">
                      {zh ? "硬件锚点:" : "Pinned HW:"} T={item.pinnedContext.temperatureC}°C · V={item.pinnedContext.voltageV}V · WP=
                      {item.pinnedContext.gpioWriteProtect ? "LOCKED" : "OPEN"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Sub-tab 2: Hardware Command & Audit History */}
      {subTab === "commands" && (
        <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {["ALL", "ALLOW", "DENY", "REQUIRE_APPROVAL"].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setVerdictFilter(v)}
                  className={`rounded border px-2.5 py-1 text-[10px] font-bold ${
                    verdictFilter === v
                      ? "border-cyan-400 bg-cyan-950/50 text-cyan-200"
                      : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                <input
                  value={cmdSearch}
                  onChange={(e) => setCmdSearch(e.target.value)}
                  placeholder={zh ? "搜索指令 / 端口 / 规则..." : "Search command, port, rule..."}
                  className="w-56 rounded border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-2.5 text-[11px] text-slate-200 focus:border-cyan-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => void downloadAuditCsv()}
                className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-300 hover:border-cyan-500/50"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </button>
            </div>
          </div>

          <div className="max-h-[440px] overflow-y-auto rounded-lg border border-slate-800 bg-[#070a10]">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-slate-900/95 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-2.5 py-2">#</th>
                  <th className="px-2.5 py-2">{zh ? "时间" : "Time"}</th>
                  <th className="px-2.5 py-2">{zh ? "裁决" : "Verdict"}</th>
                  <th className="px-2.5 py-2">{zh ? "工具 / 端口" : "Tool / Port"}</th>
                  <th className="px-2.5 py-2">{zh ? "指令载荷" : "Command"}</th>
                  <th className="px-2.5 py-2">{zh ? "规则" : "Rule"}</th>
                  <th className="px-2.5 py-2">SHA-256</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredAudit.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-900/50">
                    <td className="px-2.5 py-2 text-slate-500">{rec.seq}</td>
                    <td className="px-2.5 py-2 whitespace-nowrap text-slate-400">
                      {new Date(rec.timestamp).toLocaleTimeString()}
                    </td>
                    <td className="px-2.5 py-2 whitespace-nowrap">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                          rec.verdict === "ALLOW"
                            ? "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                            : rec.verdict === "REQUIRE_APPROVAL"
                              ? "border-amber-500/40 bg-amber-950/50 text-amber-300"
                              : "border-red-500/40 bg-red-950/50 text-red-300"
                        }`}
                      >
                        {rec.verdict}
                      </span>
                    </td>
                    <td className="px-2.5 py-2">
                      <div className="font-bold text-cyan-300">{rec.tool}</div>
                      <div className="text-[10px] text-slate-500">{rec.port}</div>
                    </td>
                    <td className="max-w-xs truncate px-2.5 py-2 text-slate-200" title={rec.commandPreview}>
                      {rec.commandPreview}
                    </td>
                    <td className="px-2.5 py-2 text-slate-400">{rec.ruleId}</td>
                    <td className="px-2.5 py-2 text-slate-500">{rec.hash.slice(0, 10)}…</td>
                  </tr>
                ))}
                {filteredAudit.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      {zh ? "暂无匹配的硬件指令审计记录" : "No matching hardware command records"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Sub-tab 3: MCP Proxy Traffic History */}
      {subTab === "traffic" && (
        <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-300">
              {zh ? "SQLite 持久化 MCP 代理历史流量" : "Persisted SQLite MCP Proxy Traffic"}
            </span>
            <input
              value={trafficSearch}
              onChange={(e) => setTrafficSearch(e.target.value)}
              placeholder={zh ? "过滤工具 / 裁决 / 参数..." : "Filter tool, verdict, args..."}
              className="w-60 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-200 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="max-h-[440px] overflow-y-auto rounded-lg border border-slate-800 bg-[#070a10]">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-slate-900/95 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="w-6 px-2.5 py-2" />
                  <th className="px-2.5 py-2">{zh ? "时间" : "Time"}</th>
                  <th className="px-2.5 py-2">{zh ? "上游" : "Upstream"}</th>
                  <th className="px-2.5 py-2">Tool</th>
                  <th className="px-2.5 py-2">{zh ? "裁决" : "Verdict"}</th>
                  <th className="px-2.5 py-2">{zh ? "耗时" : "RTT"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredTraffic.map((ev) => {
                  const open = expandedTrafficId === ev.id;
                  return (
                    <React.Fragment key={ev.id}>
                      <tr
                        onClick={() => setExpandedTrafficId(open ? null : ev.id)}
                        className="cursor-pointer hover:bg-slate-900/50"
                      >
                        <td className="px-2.5 py-2 text-slate-500">
                          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap text-slate-400">
                          {new Date(ev.ts).toLocaleTimeString()}
                        </td>
                        <td className="px-2.5 py-2 text-slate-300">{ev.upstreamId}</td>
                        <td className="px-2.5 py-2 font-bold text-cyan-300">{ev.tool}</td>
                        <td className="px-2.5 py-2">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                              ev.verdict === "ALLOW"
                                ? "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                                : ev.verdict === "HITL"
                                  ? "border-amber-500/40 bg-amber-950/50 text-amber-300"
                                  : "border-red-500/40 bg-red-950/50 text-red-300"
                            }`}
                          >
                            {ev.verdict}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 text-slate-400">{ev.latencyMs}ms</td>
                      </tr>
                      {open && (
                        <tr className="bg-[#0b0f17]">
                          <td colSpan={6} className="px-4 py-2.5">
                            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                              <pre className="max-h-28 overflow-auto rounded bg-black/50 p-2 text-[10px] text-cyan-200">
                                {ev.argsPreview}
                              </pre>
                              <pre className="max-h-28 overflow-auto rounded bg-black/50 p-2 text-[10px] text-emerald-200">
                                {ev.responsePreview}
                              </pre>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
                {filteredTraffic.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      {zh ? "暂无 MCP 代理流量历史" : "No MCP traffic history yet"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Sub-tab 4: AI Decision Traces & Policy Revisions */}
      {subTab === "changes" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4 lg:col-span-6">
            <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="font-bold text-slate-100">
                {zh ? `AI 决策轨迹记录 (${allTraces.length})` : `AI Decision Traces (${allTraces.length})`}
              </span>
            </div>
            {allTraces.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-[#080c14] p-6 text-center text-slate-500">
                {zh
                  ? "暂无 AI 决策轨迹。在「硬件协同工作台」使用 AI 副驾下发指令后将自动记录轨迹。"
                  : "No AI decision traces yet. Use the AI Copilot in Hardware Workbench."}
              </div>
            ) : (
              <div className="max-h-80 space-y-2 overflow-y-auto">
                {allTraces.map((tr) => (
                  <div key={tr.traceId} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#080c14] p-2.5">
                    <div className="min-w-0">
                      <div className="truncate font-bold text-cyan-300">{tr.intent || tr.traceId}</div>
                      <div className="text-[10px] text-slate-400">
                        {new Date(tr.ts).toLocaleString()} · {tr.nodeCount} nodes · {tr.userId}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onJumpToReplay(tr.traceId)}
                      className="flex shrink-0 items-center gap-1 rounded border border-violet-500/40 bg-violet-950/40 px-2.5 py-1 text-[10px] font-bold text-violet-200 hover:bg-violet-900/50"
                    >
                      <Play className="h-3 w-3" />
                      {zh ? "回放对比" : "Replay"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4 lg:col-span-6">
            <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="font-bold text-slate-100">
                {zh ? `策略版本变更历史 (${revisions.length})` : `Policy Revision History (${revisions.length})`}
              </span>
              {loadingRevs && <span className="text-[10px] text-cyan-400">Loading...</span>}
            </div>
            {revisions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-[#080c14] p-6 text-center text-slate-500">
                {zh ? "暂无策略变更历史" : "No policy revisions recorded yet"}
              </div>
            ) : (
              <div className="max-h-80 space-y-2 overflow-y-auto">
                {revisions.map((rev) => (
                  <div key={rev.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#080c14] p-2.5">
                    <div className="min-w-0">
                      <div className="truncate font-bold text-slate-200">
                        #{rev.id} · {rev.note}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {new Date(rev.ts).toLocaleString()} · {rev.authorRole}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRollback(rev.id)}
                      className="flex shrink-0 items-center gap-1 rounded border border-cyan-500/40 bg-cyan-950/40 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-900/50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {zh ? "回滚" : "Rollback"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
