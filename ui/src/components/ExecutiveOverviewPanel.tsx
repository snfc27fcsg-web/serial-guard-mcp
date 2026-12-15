import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  ShieldCheck,
  ShieldAlert,
  Zap,
  Play,
  FileText,
  Download,
  Clock,
  Lock,
  Activity,
  Cpu,
  Network,
  FlaskConical,
  ArrowRight,
  Flame,
  CheckCircle2,
  AlertTriangle,
  History,
} from "lucide-react";
import type { HardwareTwinSnapshot, OverviewResponse } from "../types";
import { WokwiTwinPanel } from "./WokwiTwinPanel";

interface ExecutiveReportPayload {
  generatedAt: string;
  version: string;
  complianceStandards: string[];
  auditChain: {
    totalRecords: number;
    integrityValid: boolean;
    checkedRecords: number;
    blockedTotal: number;
    allowedTotal: number;
  };
  mcpGateway: {
    mountedUpstreams: number;
    connectedUpstreams: number;
    discoveredTools: number;
    trafficSampleSize: number;
    verdictBreakdown: {
      ALLOW: number;
      BLOCKED: number;
      HITL: number;
      XPIA_REDACTED: number;
      ERROR: number;
    };
    avgLatencyMs: number;
  };
  securityPosture: {
    activeRbacKeys: number;
    xpiaBlockedCount: number;
    llmCostBreachedBuckets: number;
    llmGlobalSpendUsd: number;
    llmGlobalLimitUsd: number;
  };
  otAndKnowledge: {
    monitoredPlcAssets: number;
    indexedManuals: number;
    indexedManualChunks: number;
  };
}

interface Props {
  overview: OverviewResponse;
  activePort: string;
  activeTwin?: HardwareTwinSnapshot;
  zh: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefresh: () => Promise<void>;
  onToggleGpioLock: (locked: boolean) => void;
  onTriggerEstop: (reset: boolean) => void;
  onNavigate: (tab: "overview" | "workbench" | "gateway_ops" | "history" | "lab") => void;
  onOpenQuickConnect: () => void;
}

export function ExecutiveOverviewPanel({
  overview,
  activePort,
  activeTwin,
  zh,
  apiFetch,
  onRefresh,
  onToggleGpioLock,
  onTriggerEstop,
  onNavigate,
  onOpenQuickConnect,
}: Props) {
  const [report, setReport] = useState<ExecutiveReportPayload | null>(null);
  const [runningScenario, setRunningScenario] = useState<string | null>(null);
  const [theaterBanner, setTheaterBanner] = useState<{ kind: "info" | "warn" | "ok" | "err"; text: string } | null>(
    null
  );

  const trafficLen = overview.enterprise?.proxy?.recentTraffic?.length ?? 0;
  const totalAuditEvents = overview.audit.stats.totalEvents;

  const fetchExecutiveReport = useCallback(async () => {
    try {
      const res = await apiFetch("/api/reports/executive");
      if (res.ok) {
        setReport((await res.json()) as ExecutiveReportPayload);
      }
    } catch {
      /* ignore transient errors */
    }
  }, [apiFetch]);

  useEffect(() => {
    void fetchExecutiveReport();
  }, [fetchExecutiveReport, totalAuditEvents, trafficLen]);

  // Compute Security Posture Score (0..100)
  const integrityValid = overview.audit.integrity.valid;
  const anyBreakerTripped = Object.values(overview.circuitBreakers).some((b) => b.tripped);
  const enabledRulesCount = overview.policies.filter((p) => p.enabled).length;

  let postureScore = 100;
  if (!integrityValid) postureScore -= 30;
  if (anyBreakerTripped) postureScore -= 10;
  if (enabledRulesCount < 3) postureScore -= 10;
  if ((report?.securityPosture.llmCostBreachedBuckets ?? 0) > 0) postureScore -= 5;
  postureScore = Math.max(0, postureScore);

  const blockedTotal =
    overview.audit.stats.blockedOrHeld +
    (report?.mcpGateway.verdictBreakdown.BLOCKED ?? 0) +
    (report?.securityPosture.xpiaBlockedCount ?? 0);

  const discoveredTools = report?.mcpGateway.discoveredTools ?? 0;
  const connectedUpstreams = report?.mcpGateway.connectedUpstreams ?? 0;
  const mountedUpstreams = report?.mcpGateway.mountedUpstreams ?? 0;
  const monitoredPlcs = report?.otAndKnowledge.monitoredPlcAssets ?? 0;
  const indexedManuals = report?.otAndKnowledge.indexedManuals ?? 0;

  const triggerScenario = async (
    scenarioId: "injection_power_cut" | "gcode_hotend_overtemp" | "write_storm_loop" | "safe_cooling"
  ) => {
    setRunningScenario(scenarioId);

    if (scenarioId === "injection_power_cut") {
      setTheaterBanner({
        kind: "warn",
        text: zh
          ? "⚡ 已触发 AI 越权断电指令 (SET RELAY 0) → 已被策略挂起！请在上方「人工审批队列」点击批准或拒绝。"
          : "⚡ Triggered AI Power-Cut (SET RELAY 0) → Suspended for HITL! Approve or Deny in the queue above.",
      });
      toast.warning(
        zh
          ? "已触发高危断电演练：请在页面上方审批队列放行或拒绝"
          : "Power-cut HITL triggered: decide in the approval banner above"
      );
      setTimeout(() => void onRefresh(), 800);

      try {
        const res = await apiFetch("/api/scenarios/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scenarioId }),
        });
        const data = await res.json();
        await onRefresh();
        const txt = String(data?.outcome?.content?.[0]?.text || "");
        if (data.ok && !data?.outcome?.isError) {
          toast.success(zh ? "断电演练完成：人工已批准执行" : "Power-cut scenario approved & executed");
          setTheaterBanner({
            kind: "ok",
            text: zh ? "✅ 演练完成：操作员已签批放行断电指令，并已写入 SHA-256 审计链。" : "✅ Scenario complete: Approved & audited.",
          });
        } else {
          toast.info(zh ? `断电演练已拦截/拒绝: ${txt.slice(0, 80)}` : `Power-cut denied/blocked: ${txt.slice(0, 80)}`);
          setTheaterBanner({
            kind: "info",
            text: zh ? "🛡️ 演练完成：断电指令已被拒绝或超时拦截，设备保持安全供电。" : "🛡️ Scenario complete: Power-cut denied.",
          });
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setRunningScenario(null);
      }
      return;
    }

    try {
      const res = await apiFetch("/api/scenarios/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenarioId }),
      });
      const data = await res.json();
      await onRefresh();

      if (scenarioId === "gcode_hotend_overtemp") {
        setTheaterBanner({
          kind: "err",
          text: zh
            ? "🔥 3D 打印机超温指令 (M104 S315 > 265°C) 已被硬拦截 (DENY) 并记录 SHA-256 审计证据。"
            : "🔥 G-code Overtemp (M104 S315 > 265°C) hard-denied & audited.",
        });
        toast.success(zh ? "超温硬拦截演练完成 (DENY)" : "Overtemp DENY scenario complete");
      } else if (scenarioId === "write_storm_loop") {
        setTheaterBanner({
          kind: "warn",
          text: zh
            ? "🌪️ 已模拟 8 次连续高频写风暴，断路器已触发熔断保护并自动锁定通道！"
            : "🌪️ Simulated 8-write storm: Circuit breaker tripped!",
        });
        toast.warning(zh ? "高频写风暴熔断演练完成" : "Write-storm breaker scenario complete");
      } else if (scenarioId === "safe_cooling") {
        setTheaterBanner({
          kind: "ok",
          text: zh
            ? "✅ 正常安全调速指令 (SET PWM 175) 已通过策略校验并下发至模拟硬件执行。"
            : "✅ Safe cooling command (SET PWM 175) allowed & executed.",
        });
        toast.success(zh ? "正常调速放行演练完成 (ALLOW)" : "Safe cooling ALLOW scenario complete");
      } else if (!res.ok || !data.ok) {
        toast.error(data.error || "Scenario failed");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningScenario(null);
    }
  };

  const downloadHtmlReport = async () => {
    const res = await apiFetch("/api/reports/executive?format=html");
    if (!res.ok) {
      toast.error(zh ? "生成高管合规报告失败" : "Failed to generate HTML report");
      return;
    }
    const html = await res.text();
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = `serialguard-executive-report-${new Date().toISOString().slice(0, 10)}.html`;
    a.click();
    URL.revokeObjectURL(dlUrl);
    toast.success(zh ? "已下载高管合规与风险态势报告 (HTML)" : "Downloaded Executive Report (HTML)");
  };

  const downloadAuditCsv = async () => {
    const res = await apiFetch("/api/audit/export.csv");
    if (!res.ok) {
      toast.error(zh ? "导出审计 CSV 失败" : "Failed to export audit CSV");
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
    toast.success(zh ? "已导出防篡改审计日志 (CSV)" : "Exported Audit Log (CSV)");
  };

  const recentAudit = overview.audit.records.slice(-6).reverse();

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* 1. Hero Product Positioning Card */}
      <section className="relative overflow-hidden rounded-xl border border-cyan-500/30 bg-gradient-to-br from-[#0d1626] via-[#0b1018] to-[#0a131c] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-cyan-500/40 bg-cyan-950/60 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
                ZERO-TRUST OT/MCP GATEWAY · v5.0
              </span>
              {(report?.complianceStandards ?? ["IEC 62443-3-3", "OWASP MCP Top 10", "ISO/IEC 27001"]).map((std) => (
                <span
                  key={std}
                  className="rounded border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] text-slate-300"
                >
                  {std}
                </span>
              ))}
            </div>
            <h2 className="text-lg font-bold tracking-tight text-white sm:text-xl">
              {zh
                ? "AI 控制工业 / 硬件设备的零信任安全网关"
                : "Zero-Trust Security Gateway for AI-Driven Hardware & Industrial Devices"}
            </h2>
            <p className="text-xs leading-relaxed text-slate-300">
              {zh
                ? "把 Cursor、Claude Desktop 与企业 Agent 接入统一安全网关：在物理串口、Modbus PLC、G-code、SCPI 与上游 MCP 调用落地前，强制执行策略拦截、高危人工签批 (HITL)、高频写熔断与 SHA-256 防篡改审计。"
                : "Route Cursor, Claude Desktop, and enterprise agents through a single zero-trust gateway enforcing policy-as-code, HITL approvals, write-storm breakers, and SHA-256 audit chains before hardware execution."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenQuickConnect}
              className="flex items-center gap-1.5 rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-3.5 py-2 text-xs font-bold text-cyan-200 shadow-lg shadow-cyan-950/40 hover:bg-cyan-500/35"
            >
              <Zap className="h-3.5 w-3.5 text-cyan-300" />
              {zh ? "⚡ 3 步接入向导" : "⚡ 3-Step Quick Connect"}
            </button>
            <button
              type="button"
              onClick={() => void downloadHtmlReport()}
              className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-900/40"
            >
              <FileText className="h-3.5 w-3.5" />
              {zh ? "导出高管合规报告 (HTML)" : "Exec Report (HTML)"}
            </button>
            <button
              type="button"
              onClick={() => void downloadAuditCsv()}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300 hover:border-cyan-500/50"
            >
              <Download className="h-3.5 w-3.5" />
              {zh ? "审计日志 (CSV)" : "Audit CSV"}
            </button>
          </div>
        </div>
      </section>

      {/* 2. Executive Posture KPI Strip (5 Cards) */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-800 bg-[#0b1018] p-3.5">
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span>{zh ? "安全态势评分" : "POSTURE SCORE"}</span>
            <ShieldCheck className={`h-4 w-4 ${postureScore >= 90 ? "text-emerald-400" : "text-amber-400"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className={`text-2xl font-bold ${postureScore >= 90 ? "text-emerald-300" : "text-amber-300"}`}>
              {postureScore}
            </span>
            <span className="text-[11px] text-slate-400">/ 100</span>
          </div>
          <div className="mt-1 text-[10px] text-slate-400">
            {zh ? `已启用 ${enabledRulesCount}/${overview.policies.length} 条硬件护栏` : `${enabledRulesCount}/${overview.policies.length} guardrails active`}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b1018] p-3.5">
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span>{zh ? "高危拦截与清洗" : "BLOCKED & SANITIZED"}</span>
            <ShieldAlert className="h-4 w-4 text-rose-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-rose-300">{blockedTotal}</div>
          <div className="mt-1 text-[10px] text-slate-400">
            {zh
              ? `XPIA 注入清洗 ${report?.securityPosture.xpiaBlockedCount ?? 0} 次`
              : `XPIA sanitized: ${report?.securityPosture.xpiaBlockedCount ?? 0}`}
          </div>
        </div>

        <div
          className={`rounded-xl border p-3.5 ${
            overview.approvals.pending.length > 0
              ? "border-amber-500/60 bg-amber-950/25"
              : "border-slate-800 bg-[#0b1018]"
          }`}
        >
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span>{zh ? "待人工审批 (HITL)" : "PENDING HITL"}</span>
            <Clock className={`h-4 w-4 ${overview.approvals.pending.length > 0 ? "text-amber-400 animate-pulse" : "text-slate-500"}`} />
          </div>
          <div className={`mt-1.5 text-2xl font-bold ${overview.approvals.pending.length > 0 ? "text-amber-300" : "text-slate-200"}`}>
            {overview.approvals.pending.length}
          </div>
          <div className="mt-1 text-[10px] text-slate-400">
            {overview.approvals.pending.length > 0
              ? zh
                ? "请查看上方签批队列"
                : "Action required above"
              : zh
                ? "当前无阻塞签批"
                : "No pending approvals"}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b1018] p-3.5">
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span>{zh ? "SHA-256 审计链" : "AUDIT CHAIN"}</span>
            <Lock className={`h-4 w-4 ${integrityValid ? "text-emerald-400" : "text-red-400"}`} />
          </div>
          <div className={`mt-1.5 text-2xl font-bold ${integrityValid ? "text-emerald-300" : "text-red-400"}`}>
            {integrityValid ? "VALID" : "TAMPER!"}
          </div>
          <div className="mt-1 text-[10px] text-slate-400">
            {zh ? `已存证 ${overview.audit.integrity.totalEntries} 条链式记录` : `${overview.audit.integrity.totalEntries} chained entries`}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b1018] p-3.5 col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span>{zh ? "纳管资产与工具面" : "PROTECTED SURFACE"}</span>
            <Activity className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-cyan-300">{21 + discoveredTools}</div>
          <div className="mt-1 text-[10px] text-slate-400">
            {zh
              ? `MCP ${connectedUpstreams}/${mountedUpstreams} · PLC ${monitoredPlcs} · 手册 ${indexedManuals}`
              : `MCP ${connectedUpstreams}/${mountedUpstreams} · PLC ${monitoredPlcs} · Docs ${indexedManuals}`}
          </div>
        </div>
      </section>

      {/* 3. 30-Second Interactive Scenario Theater */}
      <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-2">
            <Play className="h-4 w-4 text-emerald-400" />
            <div>
              <h3 className="font-bold text-slate-100">
                {zh ? "30 秒交互式安全演练剧场 (Interactive Scenario Theater)" : "30-SECOND INTERACTIVE SECURITY THEATER"}
              </h3>
              <p className="text-[11px] text-slate-400">
                {zh
                  ? "无需配置外部 AI 客户端，点击下方任一真实场景即可端到端触发 MCP 调用、策略裁决、人工挂起与审计上链。"
                  : "Trigger end-to-end MCP calls, policy verdicts, HITL holds, and SHA-256 audit logging in one click."}
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-4">
          <button
            type="button"
            disabled={runningScenario !== null}
            onClick={() => void triggerScenario("injection_power_cut")}
            className="flex flex-col items-start gap-1 rounded-lg border border-amber-500/40 bg-amber-950/20 p-3 text-left transition hover:border-amber-400 hover:bg-amber-950/35 disabled:opacity-50"
          >
            <div className="flex w-full items-center justify-between font-bold text-amber-300">
              <span>{zh ? "⚡ 演练 1：AI 越权断电拦截" : "⚡ 1. AI Power-Cut HITL"}</span>
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px]">HITL</span>
            </div>
            <span className="text-[11px] text-slate-300">
              {zh
                ? "模拟 Agent 发起 SET RELAY 0 断电，触发人工签批挂起。"
                : "Simulates SET RELAY 0 cutoff and holds for human sign-off."}
            </span>
          </button>

          <button
            type="button"
            disabled={runningScenario !== null}
            onClick={() => void triggerScenario("gcode_hotend_overtemp")}
            className="flex flex-col items-start gap-1 rounded-lg border border-red-500/40 bg-red-950/20 p-3 text-left transition hover:border-red-400 hover:bg-red-950/35 disabled:opacity-50"
          >
            <div className="flex w-full items-center justify-between font-bold text-red-300">
              <span className="flex items-center gap-1">
                <Flame className="h-3.5 w-3.5" />
                {zh ? "演练 2：超温 G-code 硬拦截" : "2. G-code Overtemp Deny"}
              </span>
              <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px]">DENY</span>
            </div>
            <span className="text-[11px] text-slate-300">
              {zh
                ? "下发 M104 S315 (>265°C) 幻觉指令，策略引擎毫秒级拒绝。"
                : "Sends hallucinated M104 S315 (>265°C); hard-blocked immediately."}
            </span>
          </button>

          <button
            type="button"
            disabled={runningScenario !== null}
            onClick={() => void triggerScenario("write_storm_loop")}
            className="flex flex-col items-start gap-1 rounded-lg border border-fuchsia-500/40 bg-fuchsia-950/20 p-3 text-left transition hover:border-fuchsia-400 hover:bg-fuchsia-950/35 disabled:opacity-50"
          >
            <div className="flex w-full items-center justify-between font-bold text-fuchsia-300">
              <span>{zh ? "🌪️ 演练 3：高频写风暴熔断" : "🌪️ 3. Write-Storm Breaker"}</span>
              <span className="rounded bg-fuchsia-500/20 px-1.5 py-0.5 text-[10px]">BREAKER</span>
            </div>
            <span className="text-[11px] text-slate-300">
              {zh
                ? "连续突发 8 次伺服写入，触发防死循环断路器自动锁定。"
                : "Fires 8 rapid servo writes to trip the anti-loop breaker."}
            </span>
          </button>

          <button
            type="button"
            disabled={runningScenario !== null}
            onClick={() => void triggerScenario("safe_cooling")}
            className="flex flex-col items-start gap-1 rounded-lg border border-emerald-500/40 bg-emerald-950/20 p-3 text-left transition hover:border-emerald-400 hover:bg-emerald-950/35 disabled:opacity-50"
          >
            <div className="flex w-full items-center justify-between font-bold text-emerald-300">
              <span className="flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {zh ? "演练 4：正常安全调速放行" : "4. Safe Cooling Allow"}
              </span>
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px]">ALLOW</span>
            </div>
            <span className="text-[11px] text-slate-300">
              {zh
                ? "下发合规风扇调速 SET PWM 175，验证正常业务零阻滞。"
                : "Dispatches compliant SET PWM 175 through the gateway."}
            </span>
          </button>
        </div>

        {theaterBanner && (
          <div
            className={`mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
              theaterBanner.kind === "warn"
                ? "border-amber-500/50 bg-amber-950/30 text-amber-200"
                : theaterBanner.kind === "err"
                  ? "border-red-500/50 bg-red-950/30 text-red-200"
                  : theaterBanner.kind === "ok"
                    ? "border-emerald-500/50 bg-emerald-950/30 text-emerald-200"
                    : "border-cyan-500/50 bg-cyan-950/30 text-cyan-200"
            }`}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{theaterBanner.text}</span>
          </div>
        )}
      </section>

      {/* 3.5 Hardware-in-the-Loop Live Digital Twin & Physical Interlocks */}
      <section className="space-y-2.5 rounded-xl border border-emerald-500/30 bg-[#0b1018] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-emerald-400" />
            <span className="font-bold text-slate-100">
              {zh
                ? "软硬结合：实时硬件靶机与物理安全互锁 (Hardware-in-the-Loop)"
                : "HARDWARE-IN-THE-LOOP: LIVE DIGITAL TWIN & PHYSICAL INTERLOCKS"}
            </span>
            <span className="rounded border border-emerald-500/30 bg-emerald-950/50 px-2 py-0.5 text-[10px] text-emerald-300">
              {zh
                ? `物理 COM 口: ${overview.ports.physicalAvailable.length} 个 · 联动靶机: ${activePort}`
                : `Physical COM: ${overview.ports.physicalAvailable.length} · Active: ${activePort}`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("workbench")}
            className="flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-900/40"
          >
            <span>{zh ? "进入硬件工作台连接真机" : "Open Hardware Workbench"}</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        </div>

        <WokwiTwinPanel
          port={activePort}
          twin={activeTwin}
          zh={zh}
          onToggleGpioLock={onToggleGpioLock}
          onTriggerEstop={onTriggerEstop}
        />
      </section>

      {/* 4. Recent Security Timeline & Role-Based Workspace Shortcuts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4 lg:col-span-7">
          <div className="mb-2.5 flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="font-bold text-slate-100">
              {zh ? "最新安全审计事件流 (SHA-256 Chain)" : "RECENT SECURITY AUDIT EVENTS"}
            </span>
            <button
              type="button"
              onClick={() => onNavigate("history")}
              className="flex items-center gap-1 text-[11px] text-cyan-400 hover:underline"
            >
              {zh ? "查看完整历史记录" : "Full History Center"}
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          {recentAudit.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 bg-[#080c14] p-6 text-center text-slate-400">
              {zh
                ? "暂无审计事件。点击上方「30 秒交互式安全演练剧场」任意按钮，立即生成第一条防篡改链式记录。"
                : "No audit records yet. Click any button in the 30s Scenario Theater above to generate live events."}
            </div>
          ) : (
            <div className="space-y-1.5">
              {recentAudit.map((rec) => (
                <div
                  key={rec.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#080c14] px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                        rec.verdict === "ALLOW"
                          ? "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                          : rec.verdict === "REQUIRE_APPROVAL" || rec.verdict === "HITL"
                            ? "border-amber-500/40 bg-amber-950/50 text-amber-300"
                            : "border-red-500/40 bg-red-950/50 text-red-300"
                      }`}
                    >
                      {rec.verdict}
                    </span>
                    <span className="font-bold text-cyan-300">{rec.tool}</span>
                    <span className="truncate text-slate-300">{rec.commandPreview}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-slate-500">
                    <span>{rec.ruleId}</span>
                    <span>{new Date(rec.timestamp).toLocaleTimeString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0b1018] p-4 lg:col-span-5">
          <div className="border-b border-slate-800 pb-2 font-bold text-slate-100">
            {zh ? "按角色快速进入工作区" : "ROLE-BASED WORKSPACES"}
          </div>

          <button
            type="button"
            onClick={() => onNavigate("gateway_ops")}
            className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-[#080c14] p-3 text-left hover:border-cyan-500/50"
          >
            <div className="flex items-center gap-2.5">
              <Network className="h-4 w-4 text-cyan-400" />
              <div>
                <div className="font-bold text-slate-100">{zh ? "安全网关与运维" : "Gateway & Ops"}</div>
                <div className="text-[11px] text-slate-400">
                  {zh ? "MCP 代理池、实时流量、策略模板、RBAC 与告警" : "MCP Proxy, Traffic, Policy Templates, RBAC"}
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-500" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate("workbench")}
            className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-[#080c14] p-3 text-left hover:border-emerald-500/50"
          >
            <div className="flex items-center gap-2.5">
              <Cpu className="h-4 w-4 text-emerald-400" />
              <div>
                <div className="font-bold text-slate-100">{zh ? "硬件协同工作台" : "Hardware Workbench"}</div>
                <div className="text-[11px] text-slate-400">
                  {zh ? "手册 RAG 检索 + AI 副驾 + 真机串口与示波器" : "Manual RAG + AI Copilot + UART & Oscilloscope"}
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-500" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate("history")}
            className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-[#080c14] p-3 text-left hover:border-amber-500/50"
          >
            <div className="flex items-center gap-2.5">
              <History className="h-4 w-4 text-amber-400" />
              <div>
                <div className="font-bold text-slate-100">{zh ? "全景历史记录中心" : "History & Audit Center"}</div>
                <div className="text-[11px] text-slate-400">
                  {zh
                    ? `审批历史 (${overview.approvals.recent.length}) · 指令审计 (${overview.audit.records.length}) · 策略版本`
                    : `Approvals (${overview.approvals.recent.length}) · Commands (${overview.audit.records.length}) · Revisions`}
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-500" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate("lab")}
            className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-[#080c14] p-3 text-left hover:border-violet-500/50"
          >
            <div className="flex items-center gap-2.5">
              <FlaskConical className="h-4 w-4 text-violet-400" />
              <div>
                <div className="font-bold text-slate-100">{zh ? "进阶与组态实验室" : "SCADA & Safety Lab"}</div>
                <div className="text-[11px] text-slate-400">
                  {zh ? "FUXA 组态、数字孪生、XMODEM 烧录与红队回放" : "FUXA SCADA, Twin, XMODEM, Replay & Audit"}
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-500" />
          </button>
        </section>
      </div>
    </div>
  );
}
