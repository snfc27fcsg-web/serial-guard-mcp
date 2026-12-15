import React, { useCallback, useEffect, useState } from "react";
import { Toaster, toast } from "sonner";
import {
  Shield,
  Network,
  Cpu,
  Sliders,
  Factory,
  AlertOctagon,
  Copy,
  Languages,
  RotateCcw,
  Radio,
  Boxes,
  Activity,
  BookOpen,
  ExternalLink,
  KeyRound,
  Plug,
  Unplug,
  LayoutDashboard,
  FlaskConical,
  Zap,
  ChevronDown,
  Wrench,
  CheckCircle2,
  AlertTriangle,
  History,
} from "lucide-react";
import type {
  LiveAssetRuntimeSnapshot,
  OverviewResponse,
  TelemetrySample,
  TrafficEvent,
  TwinPredictionReport,
  WhoAmIResponse,
} from "./types";
import { ExecutiveOverviewPanel } from "./components/ExecutiveOverviewPanel";
import { QuickConnectWizardModal } from "./components/QuickConnectWizardModal";
import { HistoryCenterPanel } from "./components/HistoryCenterPanel";
import { McpProxyGatewayPanel } from "./components/McpProxyGatewayPanel";
import { ManualRagPanel } from "./components/ManualRagPanel";
import { EnterpriseAssetOnboardingPanel } from "./components/EnterpriseAssetOnboardingPanel";
import { EnterpriseGovernancePanel } from "./components/EnterpriseGovernancePanel";
import { EnterpriseInnovationPanel } from "./components/EnterpriseInnovationPanel";
import { ScadaPidMimicPanel } from "./components/ScadaPidMimicPanel";
import { WokwiTwinPanel } from "./components/WokwiTwinPanel";
import { OscilloscopePanel } from "./components/OscilloscopePanel";
import { UartTerminalPanel } from "./components/UartTerminalPanel";
import { ApprovalQueuePanel } from "./components/ApprovalQueuePanel";
import { FirmwareStudioPanel } from "./components/FirmwareStudioPanel";
import { AuditChainPanel } from "./components/AuditChainPanel";
import { AgentCopilotPanel } from "./components/AgentCopilotPanel";
import { PolicyYamlStudioPanel } from "./components/PolicyYamlStudioPanel";

type TabId = "overview" | "workbench" | "gateway_ops" | "history" | "lab";

function getInitialSandboxId(): string {
  const existing = sessionStorage.getItem("sg_sandbox_id");
  if (existing) return existing;
  const isLocal = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  const id = isLocal ? "default" : `sb_${Math.random().toString(36).slice(2, 10)}`;
  sessionStorage.setItem("sg_sandbox_id", id);
  return id;
}

export function App() {
  const [zh, setZh] = useState(true);
  const [tab, setTab] = useState<TabId>("overview");
  const [sandboxId, setSandboxId] = useState<string>(getInitialSandboxId);
  const [activePort, setActivePort] = useState("SIM://ESP32-THERMAL-RIG");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [replayFocusTraceId, setReplayFocusTraceId] = useState<string | null>(null);
  const [showBuiltinTwin, setShowBuiltinTwin] = useState(false);
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  const [authToken, setAuthToken] = useState<string>(() => sessionStorage.getItem("sg_auth_token") || "");
  const [authInput, setAuthInput] = useState<string>(() => sessionStorage.getItem("sg_auth_token") || "");
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [whoami, setWhoami] = useState<WhoAmIResponse | null>(null);
  const [baudRate, setBaudRate] = useState<number>(115200);
  const [portBusy, setPortBusy] = useState(false);

  const apiFetch = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers || {});
      headers.set("x-sandbox-session", sandboxId);
      if (authToken.trim()) {
        headers.set("Authorization", `Bearer ${authToken.trim()}`);
      }
      const res = await fetch(url, { ...init, headers });
      if (res.status === 403) {
        try {
          const body = (await res.clone().json()) as { message?: string; reason?: string; error?: string };
          const msg = body?.message || body?.reason || body?.error || "Forbidden";
          toast.error(zh ? `权限不足 (403): ${msg}` : `RBAC Forbidden (403): ${msg}`);
        } catch {
          toast.error(zh ? "权限不足 (403)" : "RBAC Forbidden (403)");
        }
      }
      return res;
    },
    [sandboxId, authToken, zh]
  );

  const fetchOverview = useCallback(async () => {
    try {
      const [ovRes, meRes] = await Promise.all([apiFetch("/api/overview"), apiFetch("/api/auth/whoami")]);
      if (meRes.ok) {
        setWhoami((await meRes.json()) as WhoAmIResponse);
      } else if (meRes.status === 401) {
        setWhoami(null);
        toast.error(zh ? "Token 鉴权失败 (401)，请点击右上角密钥图标更新 Bearer Token" : "Auth failed (401): Please update Bearer Token");
      }
      if (!ovRes.ok) return;
      const data = (await ovRes.json()) as OverviewResponse;
      setOverview(data);
    } catch {
      /* ignore transient network errors */
    }
  }, [apiFetch, zh]);

  useEffect(() => {
    void fetchOverview();

    const tokenQs = authToken.trim() ? `&token=${encodeURIComponent(authToken.trim())}` : "";
    const es = new EventSource(`/api/events?sandbox=${encodeURIComponent(sandboxId)}${tokenQs}`);

    es.addEventListener("traffic:event", (ev) => {
      try {
        const item = JSON.parse((ev as MessageEvent).data) as TrafficEvent;
        setOverview((prev) => {
          if (!prev || !prev.enterprise) return prev;
          const cur = prev.enterprise.proxy?.recentTraffic ?? [];
          return {
            ...prev,
            enterprise: {
              ...prev.enterprise,
              proxy: {
                upstreams: prev.enterprise.proxy?.upstreams ?? [],
                recentTraffic: [item, ...cur.slice(0, 79)],
              },
            },
          };
        });
      } catch {
        /* ignore */
      }
    });

    es.addEventListener("scada:assets", (ev) => {
      try {
        const { assets, lastTwinPrediction } = JSON.parse((ev as MessageEvent).data) as {
          assets: Record<string, LiveAssetRuntimeSnapshot>;
          lastTwinPrediction: TwinPredictionReport | null;
        };
        setOverview((prev) => {
          if (!prev || !prev.enterprise) return prev;
          return {
            ...prev,
            enterprise: {
              ...prev.enterprise,
              assets,
              lastTwinPrediction: lastTwinPrediction ?? prev.enterprise.lastTwinPrediction,
            },
          };
        });
      } catch {
        /* ignore */
      }
    });

    es.addEventListener("telemetry:sample", (ev) => {
      try {
        const { port, sample, snapshot } = JSON.parse((ev as MessageEvent).data) as {
          port: string;
          sample: TelemetrySample;
          snapshot?: OverviewResponse["twins"][string];
        };
        setOverview((prev) => {
          if (!prev) return prev;
          const prevHist = prev.histories[port] ?? [];
          const nextHist = [...prevHist.slice(-119), sample];
          return {
            ...prev,
            twins: snapshot ? { ...prev.twins, [port]: snapshot } : prev.twins,
            histories: { ...prev.histories, [port]: nextHist },
          };
        });
      } catch {
        /* ignore */
      }
    });

    es.addEventListener("approval:created", (ev) => {
      try {
        const req = JSON.parse((ev as MessageEvent).data);
        toast.warning(
          zh ? `高危调用已挂起等待人工签批: ${req.summary}` : `Call Suspended for HITL: ${req.summary}`,
          { duration: 6500 }
        );
      } catch {
        /* ignore */
      }
      void fetchOverview();
    });

    const refreshEvents = [
      "approval:updated",
      "audit:appended",
      "audit:integrity",
      "policies:updated",
      "breaker:updated",
      "twin:updated",
      "ports:updated",
    ];
    for (const evt of refreshEvents) {
      es.addEventListener(evt, () => void fetchOverview());
    }

    const fallbackPoll = setInterval(() => void fetchOverview(), 5000);
    return () => {
      clearInterval(fallbackPoll);
      es.close();
    };
  }, [fetchOverview, sandboxId, zh]);

  const forkIsolatedSandbox = () => {
    const next = `sb_${Math.random().toString(36).slice(2, 9)}`;
    sessionStorage.setItem("sg_sandbox_id", next);
    setSandboxId(next);
    toast.success(zh ? `已切换至独立隔离沙箱 (${next})` : `Switched to isolated sandbox (${next})`);
  };

  const handleDecideApproval = async (id: string, approved: boolean) => {
    const res = await apiFetch(`/api/approvals/${id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approved }),
    });
    if (res.ok) {
      toast.success(
        approved
          ? zh
            ? "已批准并放行至下游执行"
            : "Approved & Dispatched"
          : zh
            ? "已拒绝并写入 SHA-256 审计链"
            : "Denied & Audited"
      );
    }
    await fetchOverview();
  };

  const handleToggleGpioLock = async (locked: boolean) => {
    await apiFetch(`/api/twins/${encodeURIComponent(activePort)}/gpio-lock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locked }),
    });
    await fetchOverview();
  };

  const handleTriggerEstop = async (reset: boolean) => {
    await apiFetch(`/api/twins/${encodeURIComponent(activePort)}/estop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reset }),
    });
    await fetchOverview();
  };

  const handleFlashFirmware = async (hexContent: string, fileName: string) => {
    setActivePort("SIM://STM32-BOOTLOADER");
    toast.info(zh ? `正在发起 XMODEM-CRC 烧录 (${fileName})...` : `Starting XMODEM-CRC flash (${fileName})...`);
    const res = await apiFetch("/api/scenarios/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenarioId: "custom",
        customTool: "serial_xmodem_send",
        customArgs: {
          port: "SIM://STM32-BOOTLOADER",
          content: hexContent,
          fileName,
          mode: "crc",
          waitForApprovalMs: 90_000,
        },
      }),
    });
    const data = await res.json();
    await fetchOverview();
    const txt = data?.outcome?.content?.[0]?.text || "";
    if (data?.outcome?.isError || txt.includes("GUARDRAIL_BLOCKED")) {
      toast.error(zh ? `固件预检拦截: ${txt.slice(0, 140)}` : `Flash Blocked: ${txt.slice(0, 140)}`);
    } else {
      toast.success(zh ? "XMODEM-CRC 固件烧录完成" : "XMODEM-CRC Flash Complete");
    }
  };

  const copyMcpConfig = () => {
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
    toast.success(zh ? "已复制 Streamable HTTP /mcp 配置" : "Copied /mcp JSON Config");
  };

  const pendingList = overview?.approvals.pending ?? [];
  const historyTotalCount = (overview?.approvals.recent.length ?? 0) + (overview?.audit.records.length ?? 0);
  const activeTwin = overview?.twins[activePort];
  const activeSamples = overview?.histories[activePort] ?? [];
  const activeBreaker = overview?.circuitBreakers[activePort];
  const integrityValid = overview?.audit.integrity.valid ?? true;
  const anyBreakerTripped = Object.values(overview?.circuitBreakers ?? {}).some((b) => b.tripped);
  const upstreamsList = overview?.enterprise?.proxy?.upstreams ?? [];
  const connectedUpstreamsCount = upstreamsList.filter((u) => u.connected).length;

  return (
    <div className="min-h-screen bg-[#070a10] text-slate-100">
      <Toaster theme="dark" position="bottom-right" richColors />

      {/* Minimalist Pro Gateway Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#0b0f18]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
              <Shield className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-mono text-sm font-bold tracking-tight text-white">
                  SerialGuard Gateway
                </h1>
                <span className="rounded border border-cyan-500/40 bg-cyan-950/60 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                  v5.0 · Zero-Trust OT/MCP
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                {zh
                  ? "AI 控制工业 / 硬件设备的零信任安全网关"
                  : "Zero-Trust Security Gateway for AI-Driven Hardware & Industrial Devices"}
              </p>
            </div>
          </div>

          <div className="relative flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setQuickConnectOpen(true)}
              className="flex items-center gap-1.5 rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-3 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/35"
            >
              <Zap className="h-3.5 w-3.5 text-cyan-300" />
              <span>{zh ? "3 步接入向导" : "Quick Connect"}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowAuthModal((v) => !v)}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs ${
                whoami
                  ? "border-cyan-500/40 bg-cyan-950/40 text-cyan-200"
                  : "border-rose-500/60 bg-rose-950/50 text-rose-200"
              }`}
              title={zh ? "配置 RBAC API Key / Master Bearer Token" : "Configure RBAC / Bearer Token"}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{whoami ? whoami.role : "401 Auth"}</span>
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setDevToolsOpen((v) => !v)}
                className="flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-300 hover:border-cyan-500/50"
              >
                <Wrench className="h-3.5 w-3.5 text-slate-400" />
                <span className="hidden sm:inline">{zh ? "开发者工具" : "Dev Tools"}</span>
                <ChevronDown className="h-3 w-3" />
              </button>

              {devToolsOpen && (
                <div className="absolute right-0 mt-1.5 w-56 rounded-xl border border-slate-700 bg-[#0d131f] p-1.5 font-mono text-xs shadow-2xl z-40">
                  <a
                    href="/docs"
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setDevToolsOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-cyan-300 hover:bg-slate-800"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>OpenAPI /docs</span>
                  </a>
                  <a
                    href="/metrics"
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setDevToolsOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-violet-300 hover:bg-slate-800"
                  >
                    <Activity className="h-3.5 w-3.5" />
                    <span>Prometheus /metrics</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      forkIsolatedSandbox();
                      setDevToolsOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-slate-200 hover:bg-slate-800"
                  >
                    <Boxes className="h-3.5 w-3.5 text-violet-400" />
                    <span className="truncate">{zh ? `切换沙箱 (${sandboxId})` : `Fork Sandbox (${sandboxId})`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      copyMcpConfig();
                      setDevToolsOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-slate-200 hover:bg-slate-800"
                  >
                    <Copy className="h-3.5 w-3.5 text-cyan-400" />
                    <span>{zh ? "复制 /mcp JSON 配置" : "Copy /mcp JSON"}</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setZh((z) => !z)}
              className="flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-300 hover:bg-slate-800"
            >
              <Languages className="h-3.5 w-3.5" />
              <span>{zh ? "EN" : "中文"}</span>
            </button>
          </div>
        </div>

        {/* Persona-Driven 4-Workspace Navigation */}
        <div className="mx-auto flex max-w-[1440px] items-center gap-1 overflow-x-auto px-4">
          <button
            type="button"
            onClick={() => setTab("overview")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "overview" ? "border-cyan-400 text-cyan-300" : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <LayoutDashboard className="h-3.5 w-3.5" />
            <span>{zh ? "态势总览" : "Executive Overview"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("workbench")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "workbench"
                ? "border-emerald-400 text-emerald-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>{zh ? "硬件协同工作台" : "Hardware Workbench"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("gateway_ops")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "gateway_ops"
                ? "border-amber-400 text-amber-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Network className="h-3.5 w-3.5" />
            <span>{zh ? "安全网关与运维" : "Gateway & Ops"}</span>
            {pendingList.length > 0 && (
              <span className="ml-1 rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-black">
                {pendingList.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab("history")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "history"
                ? "border-sky-400 text-sky-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>{zh ? "历史记录" : "History"}</span>
            {historyTotalCount > 0 && (
              <span className="ml-1 rounded-full border border-slate-700 bg-slate-800 px-1.5 text-[10px] text-slate-300">
                {historyTotalCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab("lab")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "lab"
                ? "border-violet-400 text-violet-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <FlaskConical className="h-3.5 w-3.5" />
            <span>{zh ? "进阶与组态实验室" : "SCADA & Safety Lab"}</span>
            {!integrityValid && (
              <span className="ml-1 rounded bg-red-600 px-1.5 text-[10px] font-bold text-white">TAMPER!</span>
            )}
          </button>
        </div>
      </header>

      {showAuthModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 font-mono text-xs backdrop-blur-sm"
          onClick={() => setShowAuthModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-cyan-500/50 bg-[#0d1422] p-5 shadow-2xl shadow-cyan-950/60"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-2.5">
              <div className="flex items-center gap-2 font-bold text-cyan-300">
                <KeyRound className="h-4 w-4" />
                <span>{zh ? "身份与访问控制 (RBAC Session)" : "RBAC Identity & Bearer Token"}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowAuthModal(false)}
                className="rounded border border-slate-700 px-2 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                ×
              </button>
            </div>

            <div className="mb-3 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-slate-300">
              {whoami
                ? `${whoami.keyName} (${whoami.role}) · Zones: [${whoami.allowedZones.join(", ")}] · Mode: ${whoami.authMode}`
                : zh
                  ? "未认证，请输入 sgk_* API Key 或 Master Token"
                  : "Unauthenticated — enter sgk_* or Master Token"}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = authInput.trim();
                if (trimmed) sessionStorage.setItem("sg_auth_token", trimmed);
                else sessionStorage.removeItem("sg_auth_token");
                setAuthToken(trimmed);
                setShowAuthModal(false);
              }}
              className="space-y-3"
            >
              <input
                type="password"
                autoFocus
                value={authInput}
                onChange={(e) => setAuthInput(e.target.value)}
                placeholder="sgk_... or SERIAL_GUARD_TOKEN"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-cyan-500 focus:outline-none"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    sessionStorage.removeItem("sg_auth_token");
                    setAuthInput("");
                    setAuthToken("");
                    setShowAuthModal(false);
                  }}
                  className="rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
                >
                  {zh ? "清除" : "Clear"}
                </button>
                <button
                  type="submit"
                  className="rounded border border-emerald-500/50 bg-emerald-600/25 px-3.5 py-1.5 font-bold text-emerald-200 hover:bg-emerald-600/40"
                >
                  {zh ? "应用 Token" : "Apply Token"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-[1440px] space-y-4 p-4">
        {activeBreaker?.tripped && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-fuchsia-500/60 bg-fuchsia-950/40 px-4 py-2.5 font-mono text-xs text-fuchsia-200">
            <div className="flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 text-fuchsia-400 animate-bounce" />
              <span className="font-bold">
                {zh
                  ? `检测到高频写风暴！断路器已锁定 ${activePort}（剩余 ${Math.ceil(activeBreaker.remainingMs / 1000)}s）`
                  : `WRITE-STORM BREAKER TRIPPED ON ${activePort}`}
              </span>
            </div>
            <button
              type="button"
              onClick={async () => {
                await apiFetch("/api/breakers/reset", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ port: activePort }),
                });
                await fetchOverview();
              }}
              className="flex items-center gap-1 rounded border border-fuchsia-400/50 bg-fuchsia-500/20 px-3 py-1 text-xs font-bold text-fuchsia-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {zh ? "复位断路器" : "Reset"}
            </button>
          </div>
        )}

        {pendingList.length > 0 && (
          <ApprovalQueuePanel
            pending={pendingList}
            twins={overview?.twins ?? {}}
            zh={zh}
            onDecide={handleDecideApproval}
          />
        )}

        {/* TAB 1: Executive Posture & 30s Scenario Theater & Live Hardware Twin */}
        {tab === "overview" && (
          overview ? (
            <ExecutiveOverviewPanel
              overview={overview}
              activePort={activePort}
              activeTwin={activeTwin}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
              onToggleGpioLock={handleToggleGpioLock}
              onTriggerEstop={handleTriggerEstop}
              onNavigate={setTab}
              onOpenQuickConnect={() => setQuickConnectOpen(true)}
            />
          ) : (
            <div className="rounded-xl border border-slate-800 bg-[#0b1018] p-8 text-center font-mono text-xs text-slate-400">
              {zh ? "正在连接 SerialGuard 网关并加载态势数据..." : "Loading SerialGuard Gateway posture..."}
            </div>
          )
        )}

        {/* TAB 2: Gateway & Ops (Health Diagnostics + MCP Proxy + Policy Templates + RBAC/Webhooks) */}
        {tab === "gateway_ops" && (
          <div className="space-y-4">
            {/* System Health Diagnostics Strip */}
            <div className="grid grid-cols-2 gap-2.5 font-mono text-xs md:grid-cols-5">
              <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b1018] px-3 py-2">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <div className="min-w-0">
                  <div className="text-[10px] text-slate-400">SQLite Store</div>
                  <div className="truncate font-bold text-slate-200">{overview?.enterprise ? "CONNECTED" : "INIT"}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b1018] px-3 py-2">
                {integrityValid ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                )}
                <div className="min-w-0">
                  <div className="text-[10px] text-slate-400">Audit Chain</div>
                  <div className={`font-bold ${integrityValid ? "text-emerald-300" : "text-red-400"}`}>
                    {integrityValid ? "VALID" : "TAMPER!"}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b1018] px-3 py-2">
                {anyBreakerTripped ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-fuchsia-400" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                )}
                <div className="min-w-0">
                  <div className="text-[10px] text-slate-400">Breakers</div>
                  <div className={`font-bold ${anyBreakerTripped ? "text-fuchsia-300" : "text-emerald-300"}`}>
                    {anyBreakerTripped ? "TRIPPED" : "ARMED"}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b1018] px-3 py-2">
                <Network className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <div className="min-w-0">
                  <div className="text-[10px] text-slate-400">Upstreams</div>
                  <div className="font-bold text-cyan-300">
                    {connectedUpstreamsCount}/{upstreamsList.length} ONLINE
                  </div>
                </div>
              </div>
              <div className="col-span-2 flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b1018] px-3 py-2 md:col-span-1">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <div className="min-w-0">
                  <div className="text-[10px] text-slate-400">RBAC / Webhooks</div>
                  <div className="font-bold text-slate-200">
                    {overview?.enterprise?.apiKeys.filter((k) => !k.revoked).length ?? 0} Keys ·{" "}
                    {overview?.enterprise?.webhooks.channels.length ?? 0} Hooks
                  </div>
                </div>
              </div>
            </div>

            <McpProxyGatewayPanel
              upstreams={upstreamsList}
              traffic={overview?.enterprise?.proxy?.recentTraffic ?? []}
              sandboxId={sandboxId}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
              onOpenQuickConnect={() => setQuickConnectOpen(true)}
            />

            <PolicyYamlStudioPanel
              activePort={activePort}
              sandboxId={sandboxId}
              rules={overview?.policies ?? []}
              zh={zh}
              apiFetch={apiFetch}
              onPoliciesSaved={fetchOverview}
            />

            <EnterpriseGovernancePanel
              enterprise={overview?.enterprise}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
            />
          </div>
        )}

        {/* TAB 3: Hardware Workbench (Manual RAG + AI Copilot + Active Serial Port + UART/Oscilloscope) */}
        {tab === "workbench" && (
          <div className="space-y-4">
            {/* Active Serial Port Selector Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b1018] px-4 py-2.5 font-mono text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Radio className="h-3.5 w-3.5 text-emerald-400" />
                <span className="font-bold text-slate-200">{zh ? "当前调试串口:" : "Active Serial Port:"}</span>
                <select
                  value={activePort}
                  onChange={(e) => setActivePort(e.target.value)}
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-cyan-300 focus:outline-none"
                >
                  {(overview?.ports.open ?? []).map((p) => (
                    <option key={p.port} value={p.port}>
                      [OPEN] {p.port} ({p.baudRate})
                    </option>
                  ))}
                  {(overview?.ports.physicalAvailable ?? [])
                    .filter((p) => !(overview?.ports.open ?? []).some((o) => o.port === p.path))
                    .map((p) => (
                      <option key={p.path} value={p.path}>
                        [Physical] {p.path} {p.manufacturer ? `(${p.manufacturer})` : ""}
                      </option>
                    ))}
                </select>

                <select
                  value={baudRate}
                  onChange={(e) => setBaudRate(Number(e.target.value))}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 focus:outline-none"
                >
                  {[9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => (
                    <option key={b} value={b}>
                      {b} bps
                    </option>
                  ))}
                </select>

                {(overview?.ports.open ?? []).some((p) => p.port === activePort) ? (
                  <button
                    type="button"
                    disabled={portBusy || activePort.startsWith("SIM://")}
                    onClick={async () => {
                      setPortBusy(true);
                      try {
                        const res = await apiFetch("/api/ports/close", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ port: activePort }),
                        });
                        const data = await res.json();
                        if (res.ok && data.ok) {
                          toast.info(zh ? `已关闭串口 ${activePort}` : `Closed ${activePort}`);
                          await fetchOverview();
                        } else {
                          toast.error(data.error || "Close failed");
                        }
                      } finally {
                        setPortBusy(false);
                      }
                    }}
                    className="flex items-center gap-1 rounded border border-amber-500/40 bg-amber-950/40 px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-900/40 disabled:opacity-40"
                  >
                    <Unplug className="h-3 w-3" />
                    {zh ? "关闭串口" : "Close Port"}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={portBusy}
                    onClick={async () => {
                      setPortBusy(true);
                      try {
                        const res = await apiFetch("/api/ports/open", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ port: activePort, baudRate }),
                        });
                        const data = await res.json();
                        if (res.ok && data.ok) {
                          toast.success(zh ? `已打开串口 ${activePort} @ ${baudRate}` : `Opened ${activePort} @ ${baudRate}`);
                          await fetchOverview();
                        } else {
                          toast.error(data.error || "Open failed");
                        }
                      } finally {
                        setPortBusy(false);
                      }
                    }}
                    className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-900/40 disabled:opacity-40"
                  >
                    <Plug className="h-3 w-3" />
                    {zh ? "打开串口" : "Open Port"}
                  </button>
                )}
              </div>
              <span className="text-[11px] text-slate-400">
                {zh ? "支持物理 COM 口热插拔 / 虚拟串口孪生" : "Physical COM / Virtual Twin"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="xl:col-span-6">
                <WokwiTwinPanel
                  port={activePort}
                  twin={activeTwin}
                  zh={zh}
                  onToggleGpioLock={handleToggleGpioLock}
                  onTriggerEstop={handleTriggerEstop}
                />
              </div>
              <div className="xl:col-span-6">
                <OscilloscopePanel samples={activeSamples} zh={zh} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="xl:col-span-6">
                <UartTerminalPanel port={activePort} sandboxId={sandboxId} authToken={authToken} zh={zh} />
              </div>
              <div className="xl:col-span-6">
                <AgentCopilotPanel
                  activePort={activePort}
                  sandboxId={sandboxId}
                  serverHasLlmKey={Boolean(overview?.llmConfiguredOnServer)}
                  costBucket={overview?.enterprise?.innovation?.cost.buckets.find((b) => b.scope === "global")}
                  zh={zh}
                  onAfterTurn={() => void fetchOverview()}
                  onJumpToReplay={(tid) => {
                    setReplayFocusTraceId(tid);
                    setTab("lab");
                  }}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="xl:col-span-6">
                <ManualRagPanel
                  manuals={overview?.enterprise?.manuals ?? []}
                  zh={zh}
                  apiFetch={apiFetch}
                  onRefresh={fetchOverview}
                />
              </div>
              <div className="xl:col-span-6">
                <FirmwareStudioPanel zh={zh} onFlashViaMcp={handleFlashFirmware} />
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: Unified History & Audit Center */}
        {tab === "history" && overview && (
          <HistoryCenterPanel
            overview={overview}
            zh={zh}
            apiFetch={apiFetch}
            onRefresh={fetchOverview}
            onJumpToReplay={(tid) => {
              setReplayFocusTraceId(tid);
              setTab("lab");
            }}
          />
        )}

        {/* TAB 5: SCADA & Safety Lab (Asset Onboarding + FUXA + Twin + Replay + Audit Chain) */}
        {tab === "lab" && (
          <div className="space-y-4">
            <EnterpriseAssetOnboardingPanel
              enterprise={overview?.enterprise}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
            />

            {/* Real Open-Source FUXA SCADA Integration Card */}
            <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4 font-mono text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 font-bold text-slate-100">
                    <Factory className="h-4 w-4 text-cyan-400" />
                    <span>
                      {zh
                        ? "开源工业组态底座：FUXA Web SCADA/HMI (Docker Compose 一键编排)"
                        : "OPEN-SOURCE FUXA WEB SCADA/HMI INTEGRATION"}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {zh
                      ? `运行 \`docker compose --profile scada up -d\` 启动真实可拖拽编辑的 FUXA 组态编辑器，直接挂载本网关的 IEEE Modbus TCP (15502) 与 MQTT (18830) 总线。`
                      : `Run \`docker compose --profile scada up -d\` to launch full drag-and-drop FUXA SCADA connected to Modbus TCP (15502) & MQTT.`}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href="http://localhost:1881"
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-600/25 px-3 py-1.5 font-bold text-cyan-200 hover:bg-cyan-600/40"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {zh ? "打开 FUXA 组态 (:1881)" : "Open FUXA (:1881)"}
                  </a>
                  <button
                    type="button"
                    onClick={() => setShowBuiltinTwin((s) => !s)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-300 hover:border-cyan-500/50"
                  >
                    {showBuiltinTwin
                      ? zh
                        ? "收起内置 60s 物理孪生调试器"
                        : "Hide Built-in Twin"
                      : zh
                        ? "展开内置 60s 物理孪生调试器"
                        : "Show Built-in 60s Twin"}
                  </button>
                </div>
              </div>
            </section>

            {showBuiltinTwin && (
              <ScadaPidMimicPanel
                enterprise={overview?.enterprise}
                zh={zh}
                apiFetch={apiFetch}
                onRefresh={fetchOverview}
              />
            )}

            <EnterpriseInnovationPanel
              innovation={overview?.enterprise?.innovation}
              initialTraceId={replayFocusTraceId}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
            />

            {overview && (
              <AuditChainPanel
                records={overview.audit.records}
                integrity={overview.audit.integrity}
                stats={overview.audit.stats}
                zh={zh}
                onVerify={async () => {
                  await apiFetch("/api/audit/verify");
                  await fetchOverview();
                  toast.success(zh ? "已完成全量 SHA-256 链式签名核验" : "SHA-256 Chain Re-verified");
                }}
                onTamperDemo={async (restore) => {
                  await apiFetch("/api/audit/tamper-demo", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ restore }),
                  });
                  await fetchOverview();
                }}
              />
            )}
          </div>
        )}
      </main>

      <QuickConnectWizardModal
        open={quickConnectOpen}
        onClose={() => setQuickConnectOpen(false)}
        sandboxId={sandboxId}
        apiKey={authToken}
        zh={zh}
        apiFetch={apiFetch}
      />
    </div>
  );
}
