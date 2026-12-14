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
} from "lucide-react";
import type {
  LiveAssetRuntimeSnapshot,
  OverviewResponse,
  TelemetrySample,
  TrafficEvent,
  TwinPredictionReport,
} from "./types";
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

type TabId = "gateway" | "hardware" | "policies" | "scada_audit";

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
  const [tab, setTab] = useState<TabId>("gateway");
  const [sandboxId, setSandboxId] = useState<string>(getInitialSandboxId);
  const [activePort, setActivePort] = useState("SIM://ESP32-THERMAL-RIG");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [replayFocusTraceId, setReplayFocusTraceId] = useState<string | null>(null);
  const [showBuiltinTwin, setShowBuiltinTwin] = useState(false);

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
  const activeTwin = overview?.twins[activePort];
  const activeSamples = overview?.histories[activePort] ?? [];
  const activeBreaker = overview?.circuitBreakers[activePort];
  const integrityValid = overview?.audit.integrity.valid ?? true;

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
                <span className="rounded border border-emerald-500/40 bg-emerald-950/60 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  v4.0 · MCP Proxy + Hardware RAG + FUXA SCADA
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                {zh
                  ? "通用 MCP 安全反向代理网关 · 真机串口/Modbus 调试与手册 RAG · 开源 FUXA 工业底座"
                  : "Universal MCP Security Reverse Proxy · Real Hardware & Datasheet RAG · Open-Source FUXA SCADA"}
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
              <span>/docs</span>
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
              className="flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1 font-mono text-xs text-slate-300 hover:border-violet-500/50"
            >
              <Boxes className="h-3.5 w-3.5 text-violet-400" />
              <span>{sandboxId}</span>
            </button>

            <button
              type="button"
              onClick={copyMcpConfig}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-200 hover:border-cyan-500/50"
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

        {/* Focused 4-Tab Navigation */}
        <div className="mx-auto flex max-w-[1440px] items-center gap-1 overflow-x-auto px-4">
          <button
            type="button"
            onClick={() => setTab("gateway")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "gateway" ? "border-cyan-400 text-cyan-300" : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Network className="h-3.5 w-3.5" />
            <span>{zh ? "MCP 安全代理与实时流量" : "MCP Proxy & Traffic"}</span>
            {pendingList.length > 0 && (
              <span className="ml-1 rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-black">
                {pendingList.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab("hardware")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "hardware"
                ? "border-emerald-400 text-emerald-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>{zh ? "真机串口 / Modbus 与手册 RAG" : "Hardware & Manual RAG"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("policies")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "policies"
                ? "border-amber-400 text-amber-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            <span>{zh ? "策略引擎、RBAC 与告警通知" : "Policies, RBAC & Webhooks"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("scada_audit")}
            className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 font-mono text-xs font-semibold transition ${
              tab === "scada_audit"
                ? "border-violet-400 text-violet-300"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Factory className="h-3.5 w-3.5" />
            <span>{zh ? "FUXA 组态、创新防护与审计链" : "FUXA SCADA, Safety Lab & Audit"}</span>
            {!integrityValid && (
              <span className="ml-1 rounded bg-red-600 px-1.5 text-[10px] font-bold text-white">TAMPER!</span>
            )}
          </button>
        </div>
      </header>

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

        {/* TAB 1: Universal MCP Security Proxy + Live Traffic Inspector + AI Copilot */}
        {tab === "gateway" && (
          <div className="space-y-4">
            <McpProxyGatewayPanel
              upstreams={overview?.enterprise?.proxy?.upstreams ?? []}
              traffic={overview?.enterprise?.proxy?.recentTraffic ?? []}
              sandboxId={sandboxId}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
            />

            <AgentCopilotPanel
              activePort={activePort}
              sandboxId={sandboxId}
              serverHasLlmKey={Boolean(overview?.llmConfiguredOnServer)}
              costBucket={overview?.enterprise?.innovation?.cost.buckets.find((b) => b.scope === "global")}
              zh={zh}
              onAfterTurn={() => void fetchOverview()}
              onJumpToReplay={(tid) => {
                setReplayFocusTraceId(tid);
                setTab("scada_audit");
              }}
            />
          </div>
        )}

        {/* TAB 2: Real Hardware Serial / Modbus Debugging + PDF Datasheet RAG */}
        {tab === "hardware" && (
          <div className="space-y-4">
            <ManualRagPanel
              manuals={overview?.enterprise?.manuals ?? []}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
            />

            <EnterpriseAssetOnboardingPanel
              enterprise={overview?.enterprise}
              zh={zh}
              apiFetch={apiFetch}
              onRefresh={fetchOverview}
            />

            {/* Active Serial Port Selector & Live UART/Oscilloscope/XMODEM */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b1018] px-4 py-2.5 font-mono text-xs">
              <div className="flex items-center gap-2">
                <Radio className="h-3.5 w-3.5 text-emerald-400" />
                <span className="font-bold text-slate-200">{zh ? "当前调试串口:" : "Active Serial Port:"}</span>
                <select
                  value={activePort}
                  onChange={(e) => setActivePort(e.target.value)}
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-cyan-300 focus:outline-none"
                >
                  {(overview?.ports.open ?? []).map((p) => (
                    <option key={p.port} value={p.port}>
                      {p.port} ({p.baudRate})
                    </option>
                  ))}
                  {(overview?.ports.physicalAvailable ?? []).map((p) => (
                    <option key={p.path} value={p.path}>
                      [Physical] {p.path} {p.manufacturer ? `(${p.manufacturer})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <span className="text-[11px] text-slate-400">
                {zh ? "支持物理 COM 口 / 虚拟串口孪生 / XMODEM-CRC 烧录" : "Physical COM / Virtual Twin / XMODEM-CRC"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="xl:col-span-6">
                <UartTerminalPanel port={activePort} sandboxId={sandboxId} zh={zh} />
              </div>
              <div className="xl:col-span-6">
                <OscilloscopePanel samples={activeSamples} zh={zh} />
              </div>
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
                <FirmwareStudioPanel zh={zh} onFlashViaMcp={handleFlashFirmware} />
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: YAML Policy-as-Code + IEC 62443 RBAC + Feishu/DingTalk Webhooks + MQTT/Metrics */}
        {tab === "policies" && (
          <div className="space-y-4">
            <PolicyYamlStudioPanel
              activePort={activePort}
              sandboxId={sandboxId}
              rules={overview?.policies ?? []}
              zh={zh}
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

        {/* TAB 4: Open-Source FUXA SCADA Stack + Innovation Safety Lab + SHA-256 Audit Chain */}
        {tab === "scada_audit" && (
          <div className="space-y-4">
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
    </div>
  );
}
