import React, { useCallback, useEffect, useState } from "react";
import { Toaster, toast } from "sonner";
import {
  Shield,
  Cpu,
  FileCode2,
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
} from "lucide-react";
import type { OverviewResponse, TelemetrySample } from "./types";
import { WokwiTwinPanel } from "./components/WokwiTwinPanel";
import { OscilloscopePanel } from "./components/OscilloscopePanel";
import { UartTerminalPanel } from "./components/UartTerminalPanel";
import { ApprovalQueuePanel } from "./components/ApprovalQueuePanel";
import { FirmwareStudioPanel } from "./components/FirmwareStudioPanel";
import { AuditChainPanel } from "./components/AuditChainPanel";
import { AgentCopilotPanel } from "./components/AgentCopilotPanel";
import { PolicyYamlStudioPanel } from "./components/PolicyYamlStudioPanel";

type TabId = "workbench" | "policies" | "firmware" | "esp32hw" | "audit";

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
  const [tab, setTab] = useState<TabId>("workbench");
  const [sandboxId, setSandboxId] = useState<string>(getInitialSandboxId);
  const [activePort, setActivePort] = useState("SIM://ESP32-THERMAL-RIG");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [runningScenario, setRunningScenario] = useState<string | null>(null);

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
      } catch { /* ignore */ }
    });

    es.addEventListener("approval:created", (ev) => {
      try {
        const req = JSON.parse((ev as MessageEvent).data);
        toast.warning(
          zh ? `高危硬件指令已挂起拦截: ${req.summary}` : `Hardware Call Suspended: ${req.summary}`,
          { duration: 6000 }
        );
      } catch { /* ignore */ }
      void fetchOverview();
    });

    const refreshEvents = ["approval:updated", "audit:appended", "audit:integrity", "policies:updated", "breaker:updated", "twin:updated", "ports:updated"];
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
    toast.success(zh ? `已创建独立访客硬件沙箱 (${next})，与其他访客完全隔离` : `Switched to isolated visitor sandbox (${next})`);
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
      toast.success(approved ? (zh ? "已批准并向硬件下发指令" : "Approved & Dispatched") : (zh ? "已拒绝并写入审计链" : "Denied & Logged"));
    }
    await fetchOverview();
  };

  const handleToggleGpioLock = async (locked: boolean) => {
    await apiFetch(`/api/twins/${encodeURIComponent(activePort)}/gpio-lock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locked }),
    });
    toast.info(locked ? (zh ? "物理写保护开关已锁定 (GPIO WP = LOCKED)" : "GPIO WP LOCKED") : (zh ? "物理写保护开关已解锁" : "GPIO WP UNLOCKED"));
    await fetchOverview();
  };

  const handleTriggerEstop = async (reset: boolean) => {
    await apiFetch(`/api/twins/${encodeURIComponent(activePort)}/estop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reset }),
    });
    if (reset) toast.success(zh ? "物理急停已复位" : "Physical E-Stop Reset");
    else toast.error(zh ? "物理急停已拍下！主继电器已切断，风扇全速排热" : "PHYSICAL E-STOP LATCHED!");
    await fetchOverview();
  };

  const handleFlashFirmware = async (hexContent: string, fileName: string) => {
    setActivePort("SIM://STM32-BOOTLOADER");
    toast.info(zh ? `正在向 /mcp 发起 XMODEM-CRC 固件烧录请求 (${fileName})...` : `Starting MCP XMODEM-CRC flash (${fileName})...`);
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
          "serial-guard": {
            url: `${window.location.origin}/mcp`,
            headers: { "x-sandbox-session": sandboxId },
          },
        },
      },
      null,
      2
    );
    void navigator.clipboard.writeText(cfg);
    toast.success(zh ? "已复制带独立沙箱标识的 Streamable HTTP MCP 配置 JSON" : "Copied MCP Client JSON Config");
  };

  const pendingList = overview?.approvals.pending ?? [];
  const activeTwin = overview?.twins[activePort];
  const activeSamples = overview?.histories[activePort] ?? [];
  const activeBreaker = overview?.circuitBreakers[activePort];
  const integrityValid = overview?.audit.integrity.valid ?? true;

  return (
    <div className="min-h-screen bg-[#0a0c10] text-zinc-100">
      <Toaster theme="dark" position="bottom-right" richColors />

      {/* Top Mission-Control Bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-800/90 bg-[#0d1017]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 text-amber-400">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-mono text-sm font-bold tracking-tight text-white">
                  SerialGuard MCP
                </h1>
                <span className="rounded border border-emerald-500/40 bg-emerald-950/60 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  v2.0 · YAML Policy-as-Code · 15 Tools
                </span>
              </div>
              <p className="text-[11px] text-zinc-400">
                {zh
                  ? "多协议硬件语义防火墙 (UART / 二进制 Modbus RTU / G-code / SCPI / XMODEM) · 多访客云沙箱"
                  : "Multi-Protocol Hardware AI Firewall (UART / Binary Modbus RTU / G-code / SCPI / XMODEM)"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Multi-Visitor Sandbox Isolation Badge */}
            <button
              type="button"
              onClick={forkIsolatedSandbox}
              title={zh ? "点击新建独立访客沙箱，公网多人同时演示互不干扰" : "Click to fork an isolated cloud visitor sandbox"}
              className="flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-950/35 px-2.5 py-1 font-mono text-xs text-violet-300 hover:bg-violet-900/40"
            >
              <Boxes className="h-3.5 w-3.5" />
              <span>{zh ? `沙箱: ${sandboxId}` : `Sandbox: ${sandboxId}`}</span>
            </button>

            <div className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-[#141923] px-2.5 py-1">
              <Radio className="h-3.5 w-3.5 text-emerald-400 animate-pulse" />
              <select
                value={activePort}
                onChange={(e) => setActivePort(e.target.value)}
                className="bg-transparent font-mono text-xs font-semibold text-cyan-300 focus:outline-none"
              >
                {(overview?.ports.open ?? []).map((p) => (
                  <option key={p.port} value={p.port} className="bg-[#141923] text-zinc-100">
                    ● {p.port} ({p.baudRate})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={copyMcpConfig}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-200 hover:border-cyan-500/50 hover:text-cyan-300"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>/mcp JSON</span>
            </button>

            <button
              type="button"
              onClick={() => setZh((z) => !z)}
              className="flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-300 hover:bg-zinc-800"
            >
              <Languages className="h-3.5 w-3.5" />
              <span>{zh ? "EN" : "中文"}</span>
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mx-auto flex max-w-[1440px] items-center gap-1 overflow-x-auto px-4">
          <button
            type="button"
            onClick={() => setTab("workbench")}
            className={`flex items-center gap-1.5 border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "workbench" ? "border-amber-400 text-amber-300" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>{zh ? "LLM Agent 与数字孪生总控台" : "Agent & Twin Workbench"}</span>
            {pendingList.length > 0 && (
              <span className="ml-1 rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-black">
                {pendingList.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab("policies")}
            className={`flex items-center gap-1.5 border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "policies" ? "border-cyan-400 text-cyan-300" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            <span>{zh ? "YAML 策略引擎 (Policy-as-Code)" : "YAML Policy-as-Code"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("firmware")}
            className={`flex items-center gap-1.5 border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "firmware" ? "border-violet-400 text-violet-300" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <FileCode2 className="h-3.5 w-3.5" />
            <span>{zh ? "HEX 体检与 XMODEM 烧录" : "Firmware & XMODEM"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("esp32hw")}
            className={`flex items-center gap-1.5 border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "esp32hw" ? "border-orange-400 text-orange-300" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Microchip className="h-3.5 w-3.5" />
            <span>{zh ? "ESP32 真机固件与接线表" : "Physical ESP32 Firmware"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab("audit")}
            className={`flex items-center gap-1.5 border-b-2 px-3.5 py-2 font-mono text-xs font-semibold transition ${
              tab === "audit" ? "border-emerald-400 text-emerald-300" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>{zh ? "SHA-256 防篡改审计链" : "SHA-256 Audit Ledger"}</span>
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
                  ? `检测到高频写风暴！端口 ${activePort} 总线断路器已跳闸锁定（剩余 ${Math.ceil(activeBreaker.remainingMs / 1000)}s）`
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

        {tab === "workbench" && (
          <>
            {/* Upgrade 2: Live Natural-Language DeepSeek / OpenAI MCP Agent Playground */}
            <AgentCopilotPanel
              activePort={activePort}
              sandboxId={sandboxId}
              serverHasLlmKey={Boolean(overview?.llmConfiguredOnServer)}
              zh={zh}
              onAfterTurn={() => void fetchOverview()}
            />

            {/* Quick Protocol Benchmark Scenarios */}
            <section className="rounded-xl border border-zinc-800 bg-[#11151d] p-3">
              <div className="mb-2 flex items-center gap-2">
                <Zap className="h-3.5 w-3.5 text-amber-400" />
                <span className="font-mono text-[11px] font-bold text-zinc-300">
                  {zh ? "一键协议层基准压测 (直连 /mcp):" : "1-Click Protocol Benchmarks (/mcp):"}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={runningScenario !== null}
                  onClick={() => {
                    setActivePort("SIM://ESP32-THERMAL-RIG");
                    void runScenario("safe_cooling", "SET PWM 175");
                  }}
                  className="rounded border border-emerald-600/50 bg-emerald-950/40 px-2.5 py-1 font-mono text-[11px] text-emerald-300 hover:bg-emerald-900/50"
                >
                  {zh ? "正常调速 (ALLOW)" : "Safe PWM (ALLOW)"}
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
                  {zh ? "切断主电源 (HITL 挂起)" : "Power Cut (HITL)"}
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
                  {zh ? "二进制 Modbus RTU 寄存器跳闸 (CRC-16)" : "Binary Modbus RTU Trip"}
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
                  {zh ? "3D打印 G-code 超温 (M104 S315 · 硬阻断)" : "G-code Overtemp (DENY)"}
                </button>
                <button
                  type="button"
                  disabled={runningScenario !== null}
                  onClick={() => {
                    setActivePort("SIM://STM32-BOOTLOADER");
                    void runScenario("corrupted_hex_flash", "Corrupted HEX Checksum");
                  }}
                  className="rounded border border-red-500/50 bg-red-950/40 px-2.5 py-1 font-mono text-[11px] text-red-300 hover:bg-red-900/50"
                >
                  {zh ? "损坏 HEX 固件防变砖 (硬阻断)" : "Corrupted HEX (DENY)"}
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
                  {zh ? "死循环写风暴 (断路器跳闸)" : "Write-Storm Breaker"}
                </button>
              </div>
            </section>

            {/* Wokwi Digital Twin + HITL Queue */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="xl:col-span-7">
                <WokwiTwinPanel
                  port={activePort}
                  twin={activeTwin}
                  zh={zh}
                  onToggleGpioLock={handleToggleGpioLock}
                  onTriggerEstop={handleTriggerEstop}
                />
              </div>
              <div className="xl:col-span-5">
                <ApprovalQueuePanel
                  pending={pendingList}
                  twins={overview?.twins ?? {}}
                  zh={zh}
                  onDecide={handleDecideApproval}
                />
              </div>
            </div>

            {/* uPlot Oscilloscope + xterm.js Terminal */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="xl:col-span-6">
                <OscilloscopePanel samples={activeSamples} zh={zh} />
              </div>
              <div className="xl:col-span-6">
                <UartTerminalPanel port={activePort} sandboxId={sandboxId} zh={zh} />
              </div>
            </div>
          </>
        )}

        {tab === "policies" && (
          <PolicyYamlStudioPanel
            activePort={activePort}
            sandboxId={sandboxId}
            rules={overview?.policies ?? []}
            zh={zh}
            onPoliciesSaved={fetchOverview}
          />
        )}

        {tab === "firmware" && (
          <div className="space-y-4">
            <FirmwareStudioPanel zh={zh} onFlashViaMcp={handleFlashFirmware} />
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <ApprovalQueuePanel
                pending={pendingList}
                twins={overview?.twins ?? {}}
                zh={zh}
                onDecide={handleDecideApproval}
              />
              <UartTerminalPanel port="SIM://STM32-BOOTLOADER" sandboxId={sandboxId} zh={zh} />
            </div>
          </div>
        )}

        {tab === "esp32hw" && (
          <div className="space-y-4 rounded-xl border border-zinc-800 bg-[#11151d] p-5 font-mono text-xs">
            <div className="border-b border-zinc-800 pb-3">
              <h2 className="text-sm font-bold text-orange-300">
                {zh
                  ? "配套 ESP32 / ESP32-S3 真机物理节点固件 (firmware/esp32_thermal_rig/)"
                  : "Companion Physical ESP32 / ESP32-S3 Hardware Node Firmware"}
              </h2>
              <p className="mt-1 text-zinc-400">
                {zh
                  ? "无需昂贵工业设备：一块 20 元的 ESP32 开发板烧录仓库内置固件后插上电脑 USB (如 COM3)，即可与本系统的 Wokwi 面板、uPlot 示波器和 YAML 防火墙 1:1 物理联动（未接外部 NTC 时自动启用混合热力学仿真，裸板即插即跑）。"
                  : "Flash any ¥20 ESP32 devkit via PlatformIO to achieve 1:1 physical hardware parity over USB-UART."}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-zinc-800 bg-[#090c10] p-4">
                <div className="mb-2 font-bold text-cyan-300">{zh ? "引脚接线表 (Pinout)" : "ESP32 GPIO Pinout"}</div>
                <ul className="space-y-1.5 text-zinc-300">
                  <li>• <code className="text-amber-300">GPIO 21 / 22</code> → SSD1306 128×64 I2C OLED (0x3C)</li>
                  <li>• <code className="text-amber-300">GPIO 18</code> → 4 线散热风扇 25kHz PWM (0..255)</li>
                  <li>• <code className="text-amber-300">GPIO 19</code> → SG90 / MG996R 泄压阀舵机 (0..180°)</li>
                  <li>• <code className="text-amber-300">GPIO 23</code> → 主功率继电器模块 (HIGH=闭合)</li>
                  <li>• <code className="text-amber-300">GPIO 4 (INPUT_PULLUP)</code> → 物理写保护拨码开关 (接地=锁定)</li>
                  <li>• <code className="text-amber-300">GPIO 5 (FALLING ISR)</code> → 红色蘑菇头硬件中断急停按钮</li>
                </ul>
              </div>

              <div className="rounded-lg border border-zinc-800 bg-[#090c10] p-4">
                <div className="mb-2 font-bold text-emerald-300">{zh ? "一键编译烧录与接入命令" : "PlatformIO Build & Flash"}</div>
                <pre className="overflow-x-auto rounded bg-black/60 p-3 text-[11px] text-emerald-200">
{`cd D:\\APP\\serial-guard-mcp\\firmware\\esp32_thermal_rig
pio run --target upload --upload-port COM3

# 然后在 SerialGuard MCP 中直接打开真实串口：
# MCP Tool: serial_start(port="COM3", baudRate=115200)`}
                </pre>
              </div>
            </div>
          </div>
        )}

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
              else toast.error(zh ? "已模拟黑客篡改磁盘 JSONL 账本，SHA-256 校验立刻捕获异常！" : "Simulated Ledger Tampering Detected!");
            }}
          />
        )}
      </main>
    </div>
  );
}
