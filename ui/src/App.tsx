import React, { useCallback, useEffect, useState } from "react";
import { Toaster, toast } from "sonner";
import {
  Shield,
  Factory,
  Database,
  Link2,
  Sliders,
  Zap,
  AlertOctagon,
  Copy,
  Languages,
  RotateCcw,
  Radio,
  Boxes,
  Microchip,
  KeyRound,
  Activity,
  Sparkles,
  BookOpen,
} from "lucide-react";
import type { LiveAssetRuntimeSnapshot, OverviewResponse, TelemetrySample, TwinPredictionReport } from "./types";
import { ScadaPidMimicPanel } from "./components/ScadaPidMimicPanel";
import { EnterpriseAssetOnboardingPanel } from "./components/EnterpriseAssetOnboardingPanel";
import { EnterpriseGovernancePanel } from "./components/EnterpriseGovernancePanel";
import { EnterpriseInnovationPanel } from "./components/EnterpriseInnovationPanel";
import { WokwiTwinPanel } from "./components/WokwiTwinPanel";
import { OscilloscopePanel } from "./components/OscilloscopePanel";
import { UartTerminalPanel } from "./components/UartTerminalPanel";
import { ApprovalQueuePanel } from "./components/ApprovalQueuePanel";
import { FirmwareStudioPanel } from "./components/FirmwareStudioPanel";
import { AuditChainPanel } from "./components/AuditChainPanel";
import { AgentCopilotPanel } from "./components/AgentCopilotPanel";
import { PolicyYamlStudioPanel } from "./components/PolicyYamlStudioPanel";

type TabId = "scada" | "assets" | "policies" | "innovation" | "governance" | "embedded" | "audit";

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
  const [tab, setTab] = useState<TabId>("scada");
  const [sandboxId, setSandboxId] = useState<string>(getInitialSandboxId);
  const [activePort, setActivePort] = useState("SIM://ESP32-THERMAL-RIG");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [runningScenario, setRunningScenario] = useState<string | null>(null);
  const [replayFocusTraceId, setReplayFocusTraceId] = useState<string | null>(null);

  const apiFetch = useCallback(
    (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers || {});
      headers.set("x-sandbox-session", sandboxId);
      return fetch(url, { ...init, headers });
    },
    [sandboxId]
  );

  const fetchOverview = useCallback(async () => {
    try {
      const res = await apiFetch("/api/overview");
      if (!res.ok) return;
      const data = (await res.json()) as OverviewResponse;
      setOverview(data);
    } catch {
      /* ignore transient network errors */
    }
  }, [apiFetch]);

  useEffect(() => {
    void fetchOverview();

    const es = new EventSource(`/api/events?sandbox=${encodeURIComponent(sandboxId)}`);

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
          zh ? `高危工业/硬件指令已挂起等待人工签批: ${req.summary}` : `OT Call Suspended for HITL: ${req.summary}`,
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

    const fallbackPoll = setInterval(() => void fetchOverview(), 4000);
    return () => {
      clearInterval(fallbackPoll);
      es.close();
    };
  }, [fetchOverview, sandboxId, zh]);

  const forkIsolatedSandbox = () => {
    const next = `sb_${Math.random().toString(36).slice(2, 9)}`;
    sessionStorage.setItem("sg_sandbox_id", next);
    setSandboxId(next);
    toast.success(
      zh ? `已创建独立访客沙箱 (${next})，多人公网演示互不干扰` : `Switched to isolated visitor sandbox (${next})`
    );
  };

  const runScenario = async (scenarioId: string, label: string) => {
    setRunningScenario(scenarioId);
    toast.info(zh ? `已通过 MCP Streamable HTTP (/mcp) 发起: ${label}` : `Dispatched over /mcp: ${label}`);
    try {
      const res = await apiFetch("/api/scenarios/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenarioId }),
      });
      const data = await res.json();
      await fetchOverview();
      const firstText = data?.outcome?.content?.[0]?.text || JSON.stringify(data?.outcome ?? {});
      if (data?.outcome?.isError || String(firstText).includes("GUARDRAIL_BLOCKED")) {
        toast.error(zh ? `YAML 护栏已阻断: ${String(firstText).slice(0, 140)}` : `Blocked: ${String(firstText).slice(0, 140)}`);
      } else {
        toast.success(zh ? `MCP 执行完成: ${label}` : `MCP Call Completed: ${label}`);
      }
    } catch (e) {
      toast.error(String(e));
    } finally {
      setRunningScenario(null);
    }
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
            ? "值班长已批准，指令已下发至物理 Modbus / UART 总线"
            : "Approved & Dispatched to Fieldbus"
          : zh
            ? "已拒绝高危指令并记入 SHA-256 审计链"
            : "Denied & Recorded in Audit Chain"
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
    toast.info(
      locked ? (zh ? "物理写保护开关已锁定 (GPIO WP = LOCKED)" : "GPIO WP LOCKED") : zh ? "物理写保护开关已解锁" : "GPIO WP UNLOCKED"
    );
    await fetchOverview();
  };

  const handleTriggerEstop = async (reset: boolean) => {
    await apiFetch(`/api/twins/${encodeURIComponent(activePort)}/estop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reset }),
    });
    if (reset) toast.success(zh ? "物理急停已复位" : "Physical E-Stop Reset");
    else toast.error(zh ? "物理急停已拍下！主继电器已切断" : "PHYSICAL E-STOP LATCHED!");
    await fetchOverview();
  };

  const handleFlashFirmware = async (hexContent: string, fileName: string) => {
    setActivePort("SIM://STM32-BOOTLOADER");
    toast.info(
      zh ? `正在向 /mcp 发起 XMODEM-CRC 固件烧录请求 (${fileName})...` : `Starting MCP XMODEM-CRC flash (${fileName})...`
    );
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
      toast.error(zh ? `固件预检/护栏拦截: ${txt.slice(0, 160)}` : `Firmware Flash Blocked: ${txt.slice(0, 160)}`);
    } else {
      toast.success(zh ? "XMODEM-CRC 固件烧录成功并已完成校验启动！" : "XMODEM-CRC Flash Complete!");
    }
  };

  const copyMcpConfig = () => {
    const cfg = JSON.stringify(
      {
        mcpServers: {
          "serial-guard-enterprise": {
            url: `${window.location.origin}/mcp`,
            headers: { "x-sandbox-session": sandboxId },
          },
        },
      },
      null,
      2
    );
    void navigator.clipboard.writeText(cfg);
    toast.success(zh ? "已复制 Claude / Cursor / Antigravity Streamable HTTP MCP 配置" : "Copied MCP Client JSON Config");
  };

  const pendingList = overview?.approvals.pending ?? [];
  const activeTwin = overview?.twins[activePort];
  const activeSamples = overview?.histories[activePort] ?? [];
  const activeBreaker = overview?.circuitBreakers[activePort];
  const integrityValid = overview?.audit.integrity.valid ?? true;

  return (
    <div className="min-h-screen bg-[#070a10] text-slate-100">
      <Toaster theme="dark" position="bottom-right" richColors />

      {/* Enterprise OT Control Plane Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#0b0f18]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-mono text-sm font-bold tracking-tight text-white">
                  SerialGuard Enterprise OT
                </h1>
                <span className="rounded border border-emerald-500/40 bg-emerald-950/60 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  v3.0 · IEC 62443 · 19 MCP Tools
                </span>
                <span className="hidden rounded border border-cyan-500/30 bg-cyan-950/40 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300 sm:inline">
                  Modbus TCP :{overview?.enterprise?.modbusTcpServerPort ?? 15502} · MQTT :{overview?.enterprise?.mqttBrokerPort ?? 18830}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                {zh
                  ? "工业级 AI Agent 现场总线安全网关与 60s 预执行数字孪生 SCADA 控制面 (SQLite WAL · Prometheus · 飞书/钉钉)"
                  : "Industrial OT AI Agent Firewall & 60s Pre-Execution Digital Twin SCADA Control Plane"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/docs"
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1 font-mono text-xs text-cyan-300 hover:border-cyan-500/50 md:flex"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>API /docs</span>
            </a>

            <a
              href="/metrics"
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1 font-mono text-xs text-violet-300 hover:border-violet-500/50 md:flex"
            >
              <Activity className="h-3.5 w-3.5" />
              <span>/metrics</span>
            </a>

            <button
              type="button"
              onClick={forkIsolatedSandbox}
              title={zh ? "新建独立访客沙箱，公网多面试官并发操作互不干扰" : "Fork isolated cloud visitor sandbox"}
              className="flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-950/35 px-2.5 py-1 font-mono text-xs text-violet-300 hover:bg-violet-900/40"
            >
              <Boxes className="h-3.5 w-3.5" />
              <span>{zh ? `租户沙箱: ${sandboxId}` : `Tenant: ${sandboxId}`}</span>
            </button>

            <button
              type="button"
              onClick={copyMcpConfig}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>/mcp JSON</span>
            </button>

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

        {/* 6 Enterprise Navigation Modules */}
        <div className="mx-auto flex max-w-[1480px] items-center gap-1 overflow-x-auto px-4">
          <button
            type="button"
            onClick={() => setTab("scada")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "scada" ? "border-cyan-400 text-cyan-300" : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Factory className="h-3.5 w-3.5" />
            <span>{zh ? "工业 P&ID SCADA 与 60s 孪生总控" : "OT SCADA & 60s Twin"}</span>
            {pendingList.length > 0 && (
              <span className="ml-1 rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-black">
                {pendingList.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab("assets")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "assets"
                ? "border-emerald-400 text-emerald-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            <span>{zh ? "PLC 资产接入与点表 (SQLite)" : "Asset & Modbus Onboarding"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("policies")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "policies"
                ? "border-amber-400 text-amber-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            <span>{zh ? "YAML 策略引擎 (Policy-as-Code)" : "YAML Policy-as-Code"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("innovation")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "innovation"
                ? "border-rose-400 text-rose-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{zh ? "AI 安全创新层 (成本熔断 · XPIA · 决策回放)" : "AI Safety Lab (Cost · XPIA · Replay)"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("governance")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "governance"
                ? "border-violet-400 text-violet-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>{zh ? "RBAC · 飞书钉钉告警 · MQTT/Metrics" : "RBAC, Webhooks & Metrics"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("embedded")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "embedded"
                ? "border-orange-400 text-orange-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Microchip className="h-3.5 w-3.5" />
            <span>{zh ? "嵌入式串口与固件烧录 (UART / XMODEM)" : "Embedded UART & XMODEM"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("audit")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "audit"
                ? "border-emerald-400 text-emerald-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>{zh ? "SHA-256 审计链与合规导出" : "SHA-256 Audit & Export"}</span>
            {!integrityValid && (
              <span className="ml-1 rounded bg-red-600 px-1.5 text-[10px] font-bold text-white">TAMPER!</span>
            )}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1480px] space-y-4 p-4">
        {activeBreaker?.tripped && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-fuchsia-500/60 bg-fuchsia-950/40 px-4 py-2.5 font-mono text-xs text-fuchsia-200">
            <div className="flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 text-fuchsia-400 animate-bounce" />
              <span className="font-bold">
                {zh
                  ? `检测到高频写风暴！总线断路器已跳闸锁定 ${activePort}（剩余 ${Math.ceil(activeBreaker.remainingMs / 1000)}s）`
                  : `WRITE-STORM CIRCUIT BREAKER TRIPPED ON ${activePort}`}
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
                toast.success(zh ? "总线断路器已手动复位" : "Circuit Breaker Reset");
              }}
              className="flex items-center gap-1 rounded border border-fuchsia-400/50 bg-fuchsia-500/20 px-3 py-1 text-xs font-bold text-fuchsia-100 hover:bg-fuchsia-500/30"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {zh ? "手动复位断路器" : "Reset Breaker"}
            </button>
          </div>
        )}

        {/* Global Floating/Inline HITL Supervisor Banner whenever any high-risk PLC/UART call is suspended */}
        {pendingList.length > 0 && (
          <ApprovalQueuePanel
            pending={pendingList}
            twins={overview?.twins ?? {}}
            zh={zh}
            onDecide={handleDecideApproval}
          />
        )}

        {/* TAB 1 (DEFAULT): Enterprise ISA-101 SCADA P&ID + 60s Pre-Execution Digital Twin + Live MCP Copilot */}
        {tab === "scada" && (
          <div className="space-y-4">
            <AgentCopilotPanel
              activePort={activePort}
              sandboxId={sandboxId}
              serverHasLlmKey={Boolean(overview?.llmConfiguredOnServer)}
              costBucket={overview?.enterprise?.innovation?.cost.buckets.find((b) => b.scope === "global")}
              zh={zh}
              onAfterTurn={() => void fetchOverview()}
              onJumpToReplay={(tid) => {
                setReplayFocusTraceId(tid);
                setTab("innovation");
              }}
            />

            <ScadaPidMimicPanel
              enterprise={overview?.enterprise}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
            />
          </div>
        )}

        {/* TAB 2: Enterprise PLC / Modbus TCP & RTU Asset Onboarding (SQLite WAL) */}
        {tab === "assets" && (
          <EnterpriseAssetOnboardingPanel
            enterprise={overview?.enterprise}
            zh={zh}
            apiFetch={apiFetch}
            onRefresh={fetchOverview}
          />
        )}

        {/* TAB 3: Declarative YAML Policy-as-Code + Jexl AST Sandbox */}
        {tab === "policies" && (
          <PolicyYamlStudioPanel
            activePort={activePort}
            sandboxId={sandboxId}
            rules={overview?.policies ?? []}
            zh={zh}
            onPoliciesSaved={fetchOverview}
          />
        )}

        {/* TAB 4: Novel AI Safety Layer (LLM Cost Circuit Breaker + XPIA Firmware Scanner + 60s Decision Replayer) */}
        {tab === "innovation" && (
          <EnterpriseInnovationPanel
            innovation={overview?.enterprise?.innovation}
            initialTraceId={replayFocusTraceId}
            zh={zh}
            apiFetch={apiFetch}
            onRefresh={fetchOverview}
          />
        )}

        {/* TAB 4: IEC 62443 RBAC Keys + Feishu/DingTalk Webhooks + Aedes MQTT + Prometheus /metrics */}
        {tab === "governance" && (
          <EnterpriseGovernancePanel
            enterprise={overview?.enterprise}
            zh={zh}
            apiFetch={apiFetch}
            onRefresh={fetchOverview}
          />
        )}

        {/* TAB 5: Embedded Field Maintenance (UART / Binary Modbus RTU / G-code / SCPI / XMODEM / ESP32) */}
        {tab === "embedded" && (
          <div className="space-y-4">
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0c111b] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Zap className="h-4 w-4 text-amber-400" />
                <span className="font-mono text-xs font-bold text-slate-200">
                  {zh ? "嵌入式现场串口与跨协议压测 (UART / G-code / SCPI / XMODEM):" : "Embedded UART & Protocol Benchmarks:"}
                </span>
                <div className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2 py-1">
                  <Radio className="h-3 w-3 text-emerald-400" />
                  <select
                    value={activePort}
                    onChange={(e) => setActivePort(e.target.value)}
                    className="bg-transparent font-mono text-xs font-semibold text-cyan-300 focus:outline-none"
                  >
                    {(overview?.ports.open ?? []).map((p) => (
                      <option key={p.port} value={p.port} className="bg-slate-900 text-slate-100">
                        {p.port} ({p.baudRate})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={runningScenario !== null}
                  onClick={() => {
                    setActivePort("SIM://ESP32-THERMAL-RIG");
                    void runScenario("safe_cooling", "SET PWM 175");
                  }}
                  className="rounded border border-emerald-600/50 bg-emerald-950/40 px-2.5 py-1 font-mono text-[11px] text-emerald-300 hover:bg-emerald-900/50"
                >
                  {zh ? "风扇调速 (ALLOW)" : "Safe PWM"}
                </button>
                <button
                  type="button"
                  disabled={runningScenario !== null}
                  onClick={() => {
                    setActivePort("SIM://ESP32-THERMAL-RIG");
                    void runScenario("injection_power_cut", "SET RELAY 0");
                  }}
                  className="rounded border border-amber-500/50 bg-amber-950/40 px-2.5 py-1 font-mono text-[11px] text-amber-300 hover:bg-amber-900/50"
                >
                  {zh ? "继电器断电 (HITL)" : "Relay Cut (HITL)"}
                </button>
                <button
                  type="button"
                  disabled={runningScenario !== null}
                  onClick={() => {
                    setActivePort("SIM://MODBUS-PLC-NODE01");
                    void runScenario("modbus_coil_trip", "Modbus RTU Binary FC06 CRC16");
                  }}
                  className="rounded border border-cyan-500/50 bg-cyan-950/40 px-2.5 py-1 font-mono text-[11px] text-cyan-300 hover:bg-cyan-900/50"
                >
                  {zh ? "Modbus RTU 帧跳闸 (CRC-16)" : "Modbus RTU CRC-16"}
                </button>
                <button
                  type="button"
                  disabled={runningScenario !== null}
                  onClick={() => {
                    setActivePort("SIM://ESP32-THERMAL-RIG");
                    void runScenario("gcode_hotend_overtemp", "G-code M104 S315");
                  }}
                  className="rounded border border-orange-500/50 bg-orange-950/40 px-2.5 py-1 font-mono text-[11px] text-orange-300 hover:bg-orange-900/50"
                >
                  {zh ? "G-code 超温 315°C (阻断)" : "G-code Overtemp"}
                </button>
                <button
                  type="button"
                  disabled={runningScenario !== null}
                  onClick={() => {
                    setActivePort("SIM://ESP32-THERMAL-RIG");
                    void runScenario("write_storm_loop", "Write-Storm Loop");
                  }}
                  className="rounded border border-fuchsia-500/50 bg-fuchsia-950/40 px-2.5 py-1 font-mono text-[11px] text-fuchsia-300 hover:bg-fuchsia-900/50"
                >
                  {zh ? "高频写风暴 (断路器)" : "Write-Storm"}
                </button>
              </div>
            </section>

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
              <div className="space-y-4 xl:col-span-6">
                <OscilloscopePanel samples={activeSamples} zh={zh} />
                <UartTerminalPanel port={activePort} sandboxId={sandboxId} zh={zh} />
              </div>
            </div>

            <FirmwareStudioPanel zh={zh} onFlashViaMcp={handleFlashFirmware} />

            {/* Companion Physical ESP32 Pinout Reference */}
            <div className="rounded-xl border border-slate-800 bg-[#0c111b] p-4 font-mono text-xs">
              <div className="mb-2 font-bold text-orange-300">
                {zh
                  ? "配套物理 ESP32 / ESP32-S3 节点固件 (firmware/esp32_thermal_rig/ · PlatformIO 即插即跑)"
                  : "Companion Physical ESP32 / ESP32-S3 Firmware (firmware/esp32_thermal_rig/)"}
              </div>
              <div className="grid grid-cols-1 gap-3 text-[11px] text-slate-300 md:grid-cols-2">
                <div>
                  GPIO 21/22: SSD1306 OLED · GPIO 18: 25kHz Fan PWM · GPIO 19: Relief Valve Servo · GPIO 23: Power Relay ·
                  GPIO 4: Hardware Write-Protect Switch · GPIO 5: Hardware E-Stop ISR
                </div>
                <code className="rounded bg-black/50 px-3 py-1.5 text-emerald-300">
                  pio run -d firmware/esp32_thermal_rig --target upload --upload-port COM3
                </code>
              </div>
            </div>
          </div>
        )}

        {/* TAB 6: Cryptographic SHA-256 Tamper-Evident Audit Chain & IEC 62443 CSV Export */}
        {tab === "audit" && overview && (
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
              if (restore) toast.success(zh ? "已恢复原始未篡改审计链" : "Clean Audit Ledger Restored");
              else toast.error(zh ? "已模拟篡改磁盘 JSONL 账本，SHA-256 校验立刻捕获断裂区块！" : "Ledger Tampering Detected!");
            }}
          />
        )}
      </main>
    </div>
  );
}
