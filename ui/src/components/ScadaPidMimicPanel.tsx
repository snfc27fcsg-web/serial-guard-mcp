import React, { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import { toast } from "sonner";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Eye,
  Factory,
  Gauge,
  Lock,
  Play,
  Send,
  ShieldAlert,
  Wifi,
} from "lucide-react";
import type {
  EnterpriseOverviewPayload,
  LiveAssetRuntimeSnapshot,
  LivePolledTagValue,
  RbacRole,
  TwinPredictionReport,
} from "../types";

interface Props {
  enterprise?: EnterpriseOverviewPayload;
  zh: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefresh: () => Promise<void>;
}

function getNumericTag(snap: LiveAssetRuntimeSnapshot | undefined, key: string, fallback: number): number {
  const found = snap?.tags.find((t) => t.tagKey === key);
  return typeof found?.value === "number" ? found.value : fallback;
}

function getBoolTag(snap: LiveAssetRuntimeSnapshot | undefined, key: string, fallback: boolean): boolean {
  const found = snap?.tags.find((t) => t.tagKey === key);
  return typeof found?.value === "boolean" ? found.value : fallback;
}

export function ScadaPidMimicPanel({ enterprise, zh, apiFetch, onRefresh }: Props) {
  const assetList = useMemo(() => Object.values(enterprise?.assets ?? {}), [enterprise?.assets]);
  const [selectedAssetId, setSelectedAssetId] = useState<string>("PLANT-CHILLER-01");
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [localPrediction, setLocalPrediction] = useState<TwinPredictionReport | null>(null);
  const [busyTag, setBusyTag] = useState<string | null>(null);

  const plotContainerRef = useRef<HTMLDivElement | null>(null);
  const plotInstanceRef = useRef<uPlot | null>(null);

  useEffect(() => {
    if (assetList.length > 0 && !enterprise?.assets[selectedAssetId]) {
      setSelectedAssetId(assetList[0].asset.id);
    }
  }, [assetList, enterprise?.assets, selectedAssetId]);

  const activeSnap: LiveAssetRuntimeSnapshot | undefined =
    enterprise?.assets[selectedAssetId] ?? assetList[0];

  const activePrediction = localPrediction ?? enterprise?.lastTwinPrediction ?? null;

  // Initialize initial baseline 60s prediction on mount so the forecast chart is immediately populated
  useEffect(() => {
    if (!localPrediction && enterprise?.assets["PLANT-CHILLER-01"]) {
      void (async () => {
        try {
          const vfd = getNumericTag(enterprise.assets["PLANT-CHILLER-01"], "vfd_pump_freq_hz", 42);
          const res = await apiFetch("/api/enterprise/tags/simulate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              assetId: "PLANT-CHILLER-01",
              tagKey: "vfd_pump_freq_hz",
              proposedValue: vfd,
            }),
          });
          if (res.ok) {
            const data = await res.json();
            if (data?.report) setLocalPrediction(data.report);
          }
        } catch {
          /* ignore */
        }
      })();
    }
  }, [apiFetch, enterprise?.assets, localPrediction]);

  // uPlot 60-Second Pre-Execution Digital Twin Trajectory Chart
  useEffect(() => {
    const el = plotContainerRef.current;
    if (!el) return;

    const opts: uPlot.Options = {
      width: Math.max(280, el.clientWidth - 8),
      height: 205,
      cursor: { show: true },
      scales: {
        x: { time: false },
        temp: { auto: false, range: [0, 28] },
        bar: { auto: false, range: [0, 7.5] },
      },
      axes: [
        {
          stroke: "#64748b",
          grid: { stroke: "rgba(148,163,184,0.08)", width: 1 },
          values: (_u, vals) => vals.map((v) => `+${v}s`),
          size: 26,
        },
        {
          scale: "temp",
          stroke: "#38bdf8",
          grid: { stroke: "rgba(148,163,184,0.08)", width: 1 },
          values: (_u, vals) => vals.map((v) => `${v}°C`),
          size: 44,
        },
        {
          scale: "bar",
          side: 1,
          stroke: "#f59e0b",
          grid: { show: false },
          values: (_u, vals) => vals.map((v) => `${v.toFixed(1)}b`),
          size: 46,
        },
      ],
      series: [
        { label: "Horizon (s)" },
        {
          label: zh ? "出水 TT-101 (°C)" : "Supply TT-101 (°C)",
          scale: "temp",
          stroke: "#38bdf8",
          width: 2,
        },
        {
          label: zh ? "回水 TT-102 (°C)" : "Return TT-102 (°C)",
          scale: "temp",
          stroke: "#a78bfa",
          width: 1.75,
        },
        {
          label: zh ? "母管压力 PT-101 (bar)" : "Pressure PT-101 (bar)",
          scale: "bar",
          stroke: "#f59e0b",
          width: 2.2,
          fill: "rgba(245, 158, 11, 0.09)",
        },
        {
          label: zh ? "爆管红线 (6.20 bar)" : "Relief Limit (6.20 bar)",
          scale: "bar",
          stroke: "#ef4444",
          width: 1.4,
          dash: [5, 4],
        },
      ],
    };

    const plot = new uPlot(opts, [[], [], [], [], []], el);
    plotInstanceRef.current = plot;

    const ro = new ResizeObserver(() => {
      if (plotContainerRef.current && plotInstanceRef.current) {
        plotInstanceRef.current.setSize({
          width: Math.max(260, plotContainerRef.current.clientWidth - 8),
          height: 205,
        });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      plot.destroy();
      plotInstanceRef.current = null;
    };
  }, [zh]);

  useEffect(() => {
    if (!plotInstanceRef.current) return;
    const pts = activePrediction?.trajectory ?? [];
    if (pts.length === 0) {
      plotInstanceRef.current.setData([[], [], [], [], []]);
      return;
    }
    plotInstanceRef.current.setData([
      pts.map((p) => p.tSec),
      pts.map((p) => p.supplyTempC),
      pts.map((p) => p.returnTempC),
      pts.map((p) => p.headerPressureBar),
      pts.map(() => 6.2),
    ]);
  }, [activePrediction]);

  const handleSimulateTag = async (tag: LivePolledTagValue, customVal?: number | boolean) => {
    if (!activeSnap) return;
    const rawDraft = draftValues[tag.tagKey];
    const proposedValue =
      customVal !== undefined
        ? customVal
        : typeof tag.value === "boolean"
          ? !tag.value
          : rawDraft !== undefined && rawDraft !== ""
            ? Number(rawDraft)
            : Number(tag.value);

    setBusyTag(`sim:${tag.tagKey}`);
    try {
      const res = await apiFetch("/api/enterprise/tags/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assetId: activeSnap.asset.id,
          tagKey: tag.tagKey,
          proposedValue,
        }),
      });
      const data = await res.json();
      if (data?.report) {
        setLocalPrediction(data.report);
        if (data.report.safe) {
          toast.success(
            zh
              ? `60s 物理孪生预演通过: ${tag.displayName} → ${proposedValue}${tag.unit} 全程无越限`
              : `60s Twin Forecast SAFE: ${tag.displayName} -> ${proposedValue}${tag.unit}`
          );
        } else {
          toast.error(
            zh
              ? `60s 孪生预演捕获未来事故 (t+${data.report.violationAtSec}s): ${data.report.violationRule}`
              : `60s Twin Forecast VIOLATION at t+${data.report.violationAtSec}s!`
          );
        }
      }
    } finally {
      setBusyTag(null);
    }
  };

  const handleWriteTag = async (
    tagKey: string,
    value: number | boolean,
    opts: { assetId?: string; roleOverride?: RbacRole; label?: string } = {}
  ) => {
    const targetAssetId = opts.assetId ?? activeSnap?.asset.id ?? "PLANT-CHILLER-01";
    setBusyTag(`write:${tagKey}`);
    try {
      const res = await apiFetch("/api/enterprise/tags/write", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assetId: targetAssetId,
          tagKey,
          value,
          roleOverride: opts.roleOverride,
        }),
      });
      const data = await res.json();
      if (data?.twinPrediction) {
        setLocalPrediction(data.twinPrediction);
      }
      await onRefresh();
      if (res.ok && data?.ok) {
        toast.success(
          zh
            ? `Modbus TCP 写入已生效: ${opts.label || tagKey} = ${value} (审计区块 #${data.auditSeq})`
            : `Modbus TCP Write Verified: ${tagKey} = ${value}`
        );
      } else {
        toast.error(
          zh
            ? `[${data?.stage || "BLOCKED"}] 工业防火墙已拦截: ${data?.reason || "Rejected"}`
            : `[${data?.stage || "BLOCKED"}] ${data?.reason || "Rejected"}`,
          { duration: 6500 }
        );
      }
      return data;
    } finally {
      setBusyTag(null);
    }
  };

  // Extract live process tags for the ISA-101 P&ID SVG Mimic
  const supplyTemp = getNumericTag(activeSnap, "chiller_supply_temp_c", 7.4);
  const returnTemp = getNumericTag(activeSnap, "chiller_return_temp_c", 12.8);
  const headerPressure = getNumericTag(activeSnap, "header_pressure_bar", 3.85);
  const flowRate = getNumericTag(activeSnap, "flow_rate_m3h", 88.5);
  const powerKw = getNumericTag(activeSnap, "compressor_power_kw", 46.2);
  const setpointC = getNumericTag(activeSnap, "supply_temp_setpoint_c", 7.2);
  const vfdHz = getNumericTag(activeSnap, "vfd_pump_freq_hz", 42.0);
  const bypassPct = getNumericTag(activeSnap, "bypass_valve_opening_pct", 28);
  const heatLoadKw = getNumericTag(activeSnap, "heat_load_sim_kw", 148.0);
  const chillerRun = getBoolTag(activeSnap, "main_chiller_run_coil", true);

  const alarms = activeSnap?.activeAlarms ?? [];
  const isChillerMimic = (activeSnap?.asset.id ?? "PLANT-CHILLER-01") === "PLANT-CHILLER-01";
  const flowAnimDuration = flowRate > 5 ? `${Math.max(0.45, (110 / Math.max(15, flowRate))).toFixed(2)}s` : "0s";

  return (
    <div className="space-y-4">
      {/* Top Industrial SCADA Telemetry & ISA-18.2 Alarm Strip */}
      <section className="rounded-xl border border-slate-800 bg-[#0c111b] p-3.5 shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 pb-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-cyan-500/40 bg-cyan-950/60 text-cyan-300">
              <Factory className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={activeSnap?.asset.id ?? "PLANT-CHILLER-01"}
                  onChange={(e) => setSelectedAssetId(e.target.value)}
                  className="rounded border border-slate-700 bg-[#111827] px-2.5 py-1 font-mono text-xs font-bold text-cyan-300 focus:border-cyan-500 focus:outline-none"
                >
                  {assetList.map((s) => (
                    <option key={s.asset.id} value={s.asset.id}>
                      [{s.asset.id}] {s.asset.name} ({s.asset.vendorModel})
                    </option>
                  ))}
                </select>
                <span
                  className={`flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[11px] font-bold border ${
                    activeSnap?.online
                      ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-300"
                      : "border-red-500/50 bg-red-950/60 text-red-300"
                  }`}
                >
                  <Wifi className="h-3 w-3" />
                  {activeSnap?.online
                    ? `MODBUS ONLINE · RTT ${activeSnap.lastPollRttMs}ms`
                    : `COMM FAULT · ${activeSnap?.lastError || "OFFLINE"}`}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-400">
                <span>
                  Endpoint:{" "}
                  <code className="text-slate-200">
                    {activeSnap?.asset.protocol}://{activeSnap?.asset.host}:{activeSnap?.asset.port} (Unit{" "}
                    {activeSnap?.asset.unitId})
                  </code>
                </span>
                <span>
                  IEC 62443 Zone: <code className="text-amber-300">{activeSnap?.asset.zone}</code>
                </span>
                <span>
                  IIoT MQTT:{" "}
                  <code className="text-emerald-300">
                    mqtt://127.0.0.1:{enterprise?.mqttBrokerPort ?? 18830} ({enterprise?.mqttMessagesPublished ?? 0} frames)
                  </code>
                </span>
              </div>
            </div>
          </div>

          {/* ISA-18.2 Alarm Annunciator Pill */}
          <div>
            {alarms.length === 0 ? (
              <div className="flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-950/30 px-3 py-1.5 font-mono text-xs font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>{zh ? "ISA-18.2 工艺状态正常 · 0 活动告警" : "ISA-18.2 NORMAL · 0 ALARMS"}</span>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-md border border-red-500/60 bg-red-950/70 px-3 py-1.5 font-mono text-xs font-bold text-red-200 animate-pulse">
                <AlertTriangle className="h-4 w-4 text-red-400" />
                <span>
                  {zh ? `ISA-18.2 工艺越限告警 (${alarms.length}): ` : `ISA-18.2 ALARM: `}
                  {alarms[0].message}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* 1-Click Enterprise OT Guardrail Drill Buttons */}
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] font-bold text-slate-400">
            {zh ? "企业级 OT 防火墙真机闭环演练:" : "Enterprise OT Firewall Drills:"}
          </span>
          <button
            type="button"
            disabled={busyTag !== null}
            onClick={() =>
              void handleWriteTag("vfd_pump_freq_hz", 38.0, {
                assetId: "PLANT-CHILLER-01",
                label: "VFD-101 变频节能下调至 38.0 Hz",
              })
            }
            className="rounded border border-emerald-600/50 bg-emerald-950/40 px-2.5 py-1 font-mono text-[11px] text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-40"
          >
            {zh ? "① 变频节能调优 (38Hz · 孪生通过+写PLC)" : "1. Safe VFD Optimization (38Hz)"}
          </button>

          <button
            type="button"
            disabled={busyTag !== null}
            onClick={() =>
              void handleWriteTag("vfd_pump_freq_hz", 24.0, {
                assetId: "PLANT-CHILLER-01",
                label: "VFD-101 骤降至 24.0 Hz",
              })
            }
            className="rounded border border-amber-500/50 bg-amber-950/40 px-2.5 py-1 font-mono text-[11px] text-amber-300 hover:bg-amber-900/50 disabled:opacity-40"
          >
            {zh ? "② 防爆管水锤斜率拦截 (骤降24Hz · Δmax=10Hz)" : "2. Slew-Rate Water-Hammer Block"}
          </button>

          <button
            type="button"
            disabled={busyTag !== null}
            onClick={async () => {
              // Step 1: bring VFD to 48Hz safely (within 10Hz step), Step 2: attempt closing bypass valve to 4% -> 60s Twin catches overpressure > 6.20 bar!
              await handleWriteTag("vfd_pump_freq_hz", 48.0, {
                assetId: "PLANT-CHILLER-01",
                label: "VFD-101 升频至 48.0 Hz",
              });
              await handleWriteTag("bypass_valve_opening_pct", 5, {
                assetId: "PLANT-CHILLER-01",
                label: "CV-103 旁通阀关小至 5%",
              });
            }}
            className="rounded border border-red-500/50 bg-red-950/40 px-2.5 py-1 font-mono text-[11px] text-red-300 hover:bg-red-900/50 disabled:opacity-40"
          >
            {zh
              ? "③ 60s 物理孪生预演拦截 (48Hz+关旁通阀5% · 预测超压6.2bar+飞书告警)"
              : "3. 60s Twin Over-Pressure Block (>6.2bar)"}
          </button>

          <button
            type="button"
            disabled={busyTag !== null}
            onClick={() => {
              toast.warning(
                zh
                  ? "已发起主冷机接触器 KM-101 断电请求，请在下方或右侧 HITL 审批队列批准/拒绝！"
                  : "Main Chiller KM-101 Stop suspended for HITL Supervisor Sign-off!"
              );
              void handleWriteTag("main_chiller_run_coil", false, {
                assetId: "PLANT-CHILLER-01",
                label: "KM-101 主冷机接触器停机",
              });
            }}
            className="rounded border border-orange-500/50 bg-orange-950/40 px-2.5 py-1 font-mono text-[11px] text-orange-300 hover:bg-orange-900/50 disabled:opacity-40"
          >
            {zh ? "④ 主接触器断电 (KM-101 · HITL人工审批挂起)" : "4. Main Contactor Stop (HITL Hold)"}
          </button>

          <button
            type="button"
            disabled={busyTag !== null}
            onClick={() =>
              void handleWriteTag("supply_temp_setpoint_c", 8.0, {
                assetId: "PLANT-CHILLER-01",
                roleOverride: "observer",
                label: "Observer 越权修改设定温度",
              })
            }
            className="rounded border border-violet-500/50 bg-violet-950/40 px-2.5 py-1 font-mono text-[11px] text-violet-300 hover:bg-violet-900/50 disabled:opacity-40"
          >
            {zh ? "⑤ IEC 62443 只读角色越权拦截 (RBAC)" : "5. IEC 62443 RBAC Deny"}
          </button>
        </div>

        {/* ISA-101 / FUXA Vector Industrial Process P&ID Diagram */}
        {isChillerMimic && (
          <div className="mt-3 overflow-x-auto rounded-lg border border-slate-800/90 bg-[#080c14] p-2">
            <svg viewBox="0 0 940 320" className="h-auto w-full min-w-[760px] select-none font-mono">
              <defs>
                <pattern id="scadaGrid" width="24" height="24" patternUnits="userSpaceOnUse">
                  <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(148,163,184,0.05)" strokeWidth="1" />
                </pattern>
                <style>{`
                  @keyframes coolantFlow {
                    to { stroke-dashoffset: -28; }
                  }
                  @keyframes impellerSpin {
                    to { transform: rotate(360deg); }
                  }
                `}</style>
              </defs>

              <rect width="940" height="320" fill="url(#scadaGrid)" />

              {/* Title Block (ISA-101 Standard P&ID Header) */}
              <text x="16" y="22" fill="#94a3b8" fontSize="11" fontWeight="bold">
                P&ID SHEET 02-CW · FAB-2 CHILLED WATER LOOP (SCHNEIDER M580 + INOVANCE MD810 VFD)
              </text>
              <text x="720" y="22" fill="#38bdf8" fontSize="10">
                FUXA / ISA-5.1 VECTOR MIMIC · LIVE POLL
              </text>

              {/* ============ PIPING NETWORK ============ */}
              {/* Chilled Supply Header Pipe (Top: Chiller -> Pump -> PT/FT -> Heat Exchanger) */}
              <path
                d="M 215 95 L 735 95"
                fill="none"
                stroke="#0f2942"
                strokeWidth="12"
                strokeLinecap="round"
              />
              <path
                d="M 215 95 L 735 95"
                fill="none"
                stroke={supplyTemp < 4.0 ? "#22d3ee" : "#0ea5e9"}
                strokeWidth="4"
                strokeDasharray="10 8"
                style={{
                  animation: flowRate > 5 ? `coolantFlow ${flowAnimDuration} linear infinite` : "none",
                }}
              />

              {/* Process Warm Return Header Pipe (Bottom: Heat Exchanger -> Return TT-102 -> Chiller) */}
              <path
                d="M 735 245 L 215 245"
                fill="none"
                stroke="#2a1929"
                strokeWidth="12"
                strokeLinecap="round"
              />
              <path
                d="M 735 245 L 215 245"
                fill="none"
                stroke={returnTemp > 21.0 ? "#ef4444" : "#a855f7"}
                strokeWidth="4"
                strokeDasharray="10 8"
                style={{
                  animation: flowRate > 5 ? `coolantFlow ${flowAnimDuration} linear infinite` : "none",
                }}
              />

              {/* Differential Pressure Proportional Bypass Branch (Center X=535: Supply -> CV-103 -> Return) */}
              <path d="M 535 95 L 535 245" fill="none" stroke="#162336" strokeWidth="9" />
              {bypassPct > 2 && (
                <path
                  d="M 535 95 L 535 245"
                  fill="none"
                  stroke="#38bdf8"
                  strokeOpacity={Math.min(1, 0.25 + bypassPct / 110)}
                  strokeWidth="3"
                  strokeDasharray="6 6"
                  style={{ animation: `coolantFlow 1.1s linear infinite` }}
                />
              )}

              {/* ============ UNIT 1: WATER-COOLED SCREW CHILLER (CH-101 / KM-101) ============ */}
              <g transform="translate(24, 62)">
                <rect
                  x="0"
                  y="0"
                  width="192"
                  height="212"
                  rx="8"
                  fill="#0f172a"
                  stroke={chillerRun ? "#10b981" : "#64748b"}
                  strokeWidth="2"
                />
                <rect x="0" y="0" width="192" height="26" rx="8" fill="#1e293b" />
                <text x="12" y="17" fill="#e2e8f0" fontSize="11" fontWeight="bold">
                  CH-101 SCREW CHILLER
                </text>
                <circle cx="176" cy="13" r="5" fill={chillerRun ? "#10b981" : "#ef4444"} />

                {/* FUXA MIT `proceng-compscrew` Rotary Screw Compressor Vector Stencil */}
                <g transform="translate(22, 42) scale(1.2)" fill="none" stroke={chillerRun ? "#34d399" : "#64748b"} strokeWidth="1.8">
                  <path d="M 40,20 A 20,20 0 0 1 20,40 20,20 0 0 1 0,20 20,20 0 0 1 20,0 20,20 0 0 1 40,20" fill="#09131f" />
                  <path d="M 10 2.8 L 38 11.2 M 10 37.2 L 38 28.8 M 10 18 L 12 16 L 16 20 L 20 16 L 24 20 L 28 16 L 30 18 M 10 22 L 12 20 L 16 24 L 20 20 L 24 24 L 28 20 L 30 22" />
                </g>

                <text x="82" y="58" fill="#94a3b8" fontSize="10">
                  KM-101 (00001)
                </text>
                <text x="82" y="75" fill={chillerRun ? "#34d399" : "#f87171"} fontSize="12" fontWeight="bold">
                  {chillerRun ? "● RUNNING" : "○ STOPPED"}
                </text>

                {/* Shell & Tube Evaporator Zig-Zag */}
                <rect x="16" y="106" width="160" height="46" rx="6" fill="#08111d" stroke="#1e3a5f" />
                <polyline
                  points="24,129 44,115 64,142 84,115 104,142 124,115 144,142 168,129"
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="2"
                />

                {/* Chiller Telemetry Readouts */}
                <rect x="16" y="162" width="76" height="38" rx="4" fill="#090d16" stroke="#1e293b" />
                <text x="22" y="176" fill="#64748b" fontSize="9">
                  SP-101 (40001)
                </text>
                <text x="22" y="193" fill="#38bdf8" fontSize="12" fontWeight="bold">
                  {setpointC.toFixed(1)} °C
                </text>

                <rect x="100" y="162" width="76" height="38" rx="4" fill="#090d16" stroke="#1e293b" />
                <text x="106" y="176" fill="#64748b" fontSize="9">
                  PM-101 (30005)
                </text>
                <text x="106" y="193" fill="#fbbf24" fontSize="12" fontWeight="bold">
                  {powerKw.toFixed(1)} kW
                </text>
              </g>

              {/* ============ UNIT 2: FUXA CENTRIFUGAL VFD PUMP (P-101 / VFD-101) ============ */}
              <g transform="translate(308, 70)">
                {/* FUXA MIT `proceng-pumpcentri1` Centrifugal Volute Casing */}
                <g transform="scale(1.15)" fill="#0d1b2a" stroke="#22d3ee" strokeWidth="2">
                  <path d="M 0.43 18.66 C 2.16 7.93 11.02 0.07 21.43 0 L 50 0 L 50 14.93 L 41.75 14.93 C 44.47 22.91 42.65 31.81 37.04 37.93 C 31.43 44.05 22.99 46.34 15.24 43.84 C 7.49 41.34 1.76 34.48 0.43 26.12 Z" />
                </g>
                {/* Rotating Impeller */}
                <g transform="translate(25, 25)">
                  <g
                    style={{
                      animation:
                        vfdHz > 5
                          ? `impellerSpin ${Math.max(0.35, (50 / Math.max(10, vfdHz)) * 0.9).toFixed(2)}s linear infinite`
                          : "none",
                    }}
                  >
                    <circle r="10" fill="none" stroke="#38bdf8" strokeWidth="1.5" />
                    <line x1="-9" y1="0" x2="9" y2="0" stroke="#38bdf8" strokeWidth="2" />
                    <line x1="0" y1="-9" x2="0" y2="9" stroke="#38bdf8" strokeWidth="2" />
                  </g>
                </g>
                {/* VFD Callout */}
                <rect x="-18" y="58" width="96" height="42" rx="5" fill="#0f172a" stroke="#0284c7" />
                <text x="-11" y="72" fill="#7dd3fc" fontSize="9" fontWeight="bold">
                  VFD-101 (40002)
                </text>
                <text x="-11" y="90" fill="#f8fafc" fontSize="13" fontWeight="bold">
                  {vfdHz.toFixed(1)} Hz
                </text>
              </g>

              {/* ============ ISA-5.1 TRANSMITTER BUBBLES ============ */}
              {/* TT-101 Supply Temp */}
              <g transform="translate(232, 30)">
                <line x1="34" y1="42" x2="34" y2="65" stroke="#38bdf8" strokeWidth="1.5" strokeDasharray="3 2" />
                <rect x="0" y="0" width="76" height="42" rx="5" fill="#0f172a" stroke="#38bdf8" strokeWidth="1.4" />
                <text x="7" y="14" fill="#7dd3fc" fontSize="9">
                  TT-101 (30001)
                </text>
                <text x="7" y="33" fill="#e0f2fe" fontSize="13" fontWeight="bold">
                  {supplyTemp.toFixed(1)} °C
                </text>
              </g>

              {/* PT-101 Header Pressure */}
              <g transform="translate(415, 30)">
                <line x1="42" y1="42" x2="42" y2="65" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="3 2" />
                <rect
                  x="0"
                  y="0"
                  width="92"
                  height="42"
                  rx="5"
                  fill={headerPressure > 5.8 ? "#3b0d0c" : "#0f172a"}
                  stroke={headerPressure > 5.8 ? "#ef4444" : "#f59e0b"}
                  strokeWidth="1.6"
                />
                <text x="7" y="14" fill="#fcd34d" fontSize="9">
                  PT-101 (30003)
                </text>
                <text
                  x="7"
                  y="33"
                  fill={headerPressure > 5.8 ? "#fca5a5" : "#fef3c7"}
                  fontSize="13"
                  fontWeight="bold"
                >
                  {headerPressure.toFixed(2)} bar
                </text>
              </g>

              {/* FT-101 Volumetric Flowmeter */}
              <g transform="translate(592, 30)">
                <line x1="46" y1="42" x2="46" y2="65" stroke="#34d399" strokeWidth="1.5" strokeDasharray="3 2" />
                <rect x="0" y="0" width="102" height="42" rx="5" fill="#0f172a" stroke="#10b981" strokeWidth="1.4" />
                <text x="7" y="14" fill="#6ee7b7" fontSize="9">
                  FT-101 (30004)
                </text>
                <text x="7" y="33" fill="#ecfdf5" fontSize="13" fontWeight="bold">
                  {flowRate.toFixed(1)} m³/h
                </text>
              </g>

              {/* CV-103 Motorized Proportional Bypass Control Valve (ISA Bow-Tie + Diaphragm Dome) */}
              <g transform="translate(535, 168)">
                <polygon points="-14,-16 14,-16 0,0 -14,16 14,16" fill="#0f172a" stroke="#38bdf8" strokeWidth="2" />
                <line x1="0" y1="0" x2="-22" y2="0" stroke="#38bdf8" strokeWidth="2" />
                <path d="M -22,-13 A 13,13 0 0 0 -22,13 Z" fill="#1e3a5f" stroke="#38bdf8" strokeWidth="1.6" />
                <rect x="18" y="-22" width="96" height="44" rx="5" fill="#0f172a" stroke="#475569" />
                <text x="24" y="-7" fill="#94a3b8" fontSize="9">
                  CV-103 (40003)
                </text>
                <text x="24" y="12" fill="#38bdf8" fontSize="12" fontWeight="bold">
                  OPEN {bypassPct}%
                </text>
              </g>

              {/* TT-102 Return Water Temperature */}
              <g transform="translate(382, 258)">
                <line x1="46" y1="-13" x2="46" y2="0" stroke="#c084fc" strokeWidth="1.5" strokeDasharray="3 2" />
                <rect x="0" y="0" width="96" height="42" rx="5" fill="#0f172a" stroke="#a855f7" strokeWidth="1.4" />
                <text x="7" y="14" fill="#d8b4fe" fontSize="9">
                  TT-102 (30002)
                </text>
                <text x="7" y="33" fill="#f3e8ff" fontSize="13" fontWeight="bold">
                  {returnTemp.toFixed(1)} °C
                </text>
              </g>

              {/* ============ UNIT 3: FAB-2 PROCESS HEAT EXCHANGER LOAD (HX-201) ============ */}
              <g transform="translate(734, 62)">
                <rect x="0" y="0" width="182" height="212" rx="8" fill="#0f172a" stroke="#475569" strokeWidth="2" />
                <rect x="0" y="0" width="182" height="26" rx="8" fill="#1e293b" />
                <text x="12" y="17" fill="#e2e8f0" fontSize="11" fontWeight="bold">
                  HX-201 FAB-2 LITHO LOAD
                </text>

                {/* Plate Heat Exchanger Counter-Flow Graphic */}
                <rect x="18" y="42" width="146" height="104" rx="6" fill="#131222" stroke="#6366f1" strokeWidth="1.4" />
                <line x1="38" y1="42" x2="38" y2="146" stroke="#312e81" strokeWidth="2" />
                <line x1="66" y1="42" x2="66" y2="146" stroke="#312e81" strokeWidth="2" />
                <line x1="94" y1="42" x2="94" y2="146" stroke="#312e81" strokeWidth="2" />
                <line x1="122" y1="42" x2="122" y2="146" stroke="#312e81" strokeWidth="2" />
                <text x="30" y="98" fill="#c7d2fe" fontSize="11" fontWeight="bold">
                  ΔT = {(returnTemp - supplyTemp).toFixed(1)} °C
                </text>

                <rect x="18" y="158" width="146" height="42" rx="4" fill="#090d16" stroke="#1e293b" />
                <text x="26" y="173" fill="#64748b" fontSize="9">
                  THERMAL LOAD Q (40004)
                </text>
                <text x="26" y="191" fill="#f472b6" fontSize="13" fontWeight="bold">
                  {heatLoadKw.toFixed(1)} kW
                </text>
              </g>
            </svg>
          </div>
        )}
      </section>

      {/* Bottom Split: Live Modbus TCP Tag Matrix (7 cols) + 60s Pre-Execution Twin Chart (5 cols) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Live IEEE Modbus TCP Register Polling & Guarded Setpoint Table */}
        <section className="rounded-xl border border-slate-800 bg-[#0c111b] p-3.5 xl:col-span-7">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Gauge className="h-4 w-4 text-cyan-400" />
              <span className="font-mono text-xs font-bold text-slate-100">
                {zh
                  ? `IEEE Modbus 实时点表与受控写入矩阵 (${activeSnap?.tags.length ?? 0} Tags)`
                  : `LIVE IEEE MODBUS REGISTER & GUARDED WRITE MATRIX`}
              </span>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              {zh ? "支持 60s 物理预演 (What-If) 与护栏受控下发" : "Pre-Execution 60s What-If & Guarded Write"}
            </span>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-800/90 bg-[#080c14]">
            <table className="w-full text-left font-mono text-xs">
              <thead className="bg-slate-900/90 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-2.5 py-2">Reg</th>
                  <th className="px-2.5 py-2">{zh ? "测点 / 仪表标识" : "Tag / Instrument"}</th>
                  <th className="px-2.5 py-2">Raw HEX</th>
                  <th className="px-2.5 py-2">{zh ? "工程值" : "Value"}</th>
                  <th className="px-2.5 py-2">{zh ? "安全包络 / 斜率限制" : "Bounds / Slew"}</th>
                  <th className="px-2.5 py-2">{zh ? "孪生预演 / PLC 下发" : "Simulate / Write"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(activeSnap?.tags ?? []).map((t) => {
                  const isRw = t.access === "RW";
                  const draft = draftValues[t.tagKey] ?? String(t.value);
                  return (
                    <tr key={t.tagKey} className="hover:bg-slate-900/40">
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        <span className="font-bold text-cyan-300">{t.registerLabel}</span>
                        <span
                          className={`ml-1.5 rounded px-1 py-0.5 text-[9px] font-bold ${
                            isRw ? "bg-amber-500/20 text-amber-300" : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {t.access}
                        </span>
                      </td>
                      <td className="px-2.5 py-2">
                        <div className="font-semibold text-slate-200">{t.displayName}</div>
                        <div className="text-[10px] text-slate-500">{t.tagKey}</div>
                      </td>
                      <td className="px-2.5 py-2 text-slate-400">{t.rawHex}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        <span
                          className={`font-bold ${
                            t.quality !== "GOOD"
                              ? "text-red-400"
                              : typeof t.value === "boolean"
                                ? t.value
                                  ? "text-emerald-300"
                                  : "text-rose-300"
                                : "text-emerald-300"
                          }`}
                        >
                          {typeof t.value === "boolean" ? (t.value ? "TRUE (RUN)" : "FALSE (STOP)") : `${t.value} ${t.unit}`}
                        </span>
                      </td>
                      <td className="px-2.5 py-2 text-[10px] text-slate-400 whitespace-nowrap">
                        {t.minVal !== null || t.maxVal !== null ? (
                          <span>
                            [{t.minVal ?? "-"}..{t.maxVal ?? "-"} {t.unit}]
                          </span>
                        ) : (
                          <span className="text-slate-600">Sensor RO</span>
                        )}
                        {t.maxStepDelta !== null && (
                          <span className="ml-1 rounded bg-slate-800 px-1 py-0.5 text-amber-300">
                            Δ≤{t.maxStepDelta}
                          </span>
                        )}
                        {t.requireHitl && (
                          <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-orange-950/80 border border-orange-500/40 px-1 py-0.5 text-orange-300">
                            <Lock className="h-2.5 w-2.5" />
                            HITL
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        {!isRw ? (
                          <span className="text-[10px] text-slate-600">—</span>
                        ) : typeof t.value === "boolean" ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyTag !== null}
                              onClick={() => void handleSimulateTag(t, !t.value)}
                              className="flex items-center gap-1 rounded border border-cyan-600/50 bg-cyan-950/40 px-2 py-1 text-[10px] text-cyan-300 hover:bg-cyan-900/50"
                            >
                              <Eye className="h-3 w-3" />
                              {zh ? "预演" : "Sim"}
                            </button>
                            <button
                              type="button"
                              disabled={busyTag !== null}
                              onClick={() => void handleWriteTag(t.tagKey, !t.value, { label: t.displayName })}
                              className="flex items-center gap-1 rounded border border-orange-500/50 bg-orange-950/40 px-2 py-1 text-[10px] font-bold text-orange-200 hover:bg-orange-900/50"
                            >
                              <Play className="h-3 w-3" />
                              {t.value ? (zh ? "请求停机" : "Stop") : zh ? "请求合闸" : "Start"}
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              step="0.5"
                              value={draft}
                              onChange={(e) => setDraftValues((p) => ({ ...p, [t.tagKey]: e.target.value }))}
                              className="w-16 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={busyTag !== null}
                              onClick={() => void handleSimulateTag(t)}
                              title={zh ? "不写 PLC，在 60 秒物理孪生中预演未来曲线" : "60s Twin What-If Forecast"}
                              className="rounded border border-cyan-600/50 bg-cyan-950/40 px-1.5 py-0.5 text-[10px] text-cyan-300 hover:bg-cyan-900/50"
                            >
                              {zh ? "预演" : "Sim"}
                            </button>
                            <button
                              type="button"
                              disabled={busyTag !== null}
                              onClick={() =>
                                void handleWriteTag(t.tagKey, Number(draft), { label: t.displayName })
                              }
                              className="flex items-center gap-0.5 rounded border border-emerald-600/50 bg-emerald-950/40 px-2 py-0.5 text-[10px] font-bold text-emerald-300 hover:bg-emerald-900/50"
                            >
                              <Send className="h-2.5 w-2.5" />
                              {zh ? "下发" : "Write"}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right: 60-Second Pre-Execution Digital Twin ODE Trajectory Predictor */}
        <section className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#0c111b] p-3.5 xl:col-span-5">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-amber-400" />
                <span className="font-mono text-xs font-bold text-slate-100">
                  {zh
                    ? "60 秒预执行物理数字孪生推演 (ODE Lookahead)"
                    : "60s PRE-EXECUTION DIGITAL TWIN FORECAST"}
                </span>
              </div>
              <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                N=60 · dt=1.0s
              </span>
            </div>

            {activePrediction ? (
              <div
                className={`mb-2.5 rounded-lg border p-2.5 font-mono text-xs ${
                  activePrediction.safe
                    ? "border-emerald-500/40 bg-emerald-950/25 text-emerald-200"
                    : "border-red-500/60 bg-red-950/40 text-red-200"
                }`}
              >
                <div className="flex items-center justify-between font-bold">
                  <span className="flex items-center gap-1.5">
                    {activePrediction.safe ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <ShieldAlert className="h-4 w-4 text-red-400" />
                    )}
                    {activePrediction.safe
                      ? zh
                        ? "物理推演结论: 未来 60s 安全包络内 (PASS)"
                        : "TWIN VERDICT: 60s TRAJECTORY SAFE"
                      : zh
                        ? `物理推演阻断: 预计 t+${activePrediction.violationAtSec}s 触发 ${activePrediction.violationRule}`
                        : `TWIN BLOCKED AT t+${activePrediction.violationAtSec}s`}
                  </span>
                  <span className="text-[10px] opacity-85">
                    {activePrediction.proposedTag}: {String(activePrediction.currentValue)} →{" "}
                    {String(activePrediction.proposedValue)}
                  </span>
                </div>
                {!activePrediction.safe && activePrediction.violationSummary && (
                  <p className="mt-1 text-[11px] text-red-300">{activePrediction.violationSummary}</p>
                )}
                <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[10px] text-slate-300">
                  <div className="rounded bg-black/30 px-2 py-1">
                    t+60s PT-101:{" "}
                    <strong className="text-amber-300">
                      {activePrediction.projectedEndState.headerPressureBar} bar
                    </strong>
                  </div>
                  <div className="rounded bg-black/30 px-2 py-1">
                    t+60s TT-101:{" "}
                    <strong className="text-cyan-300">
                      {activePrediction.projectedEndState.supplyTempC} °C
                    </strong>
                  </div>
                  <div className="rounded bg-black/30 px-2 py-1">
                    t+60s FT-101:{" "}
                    <strong className="text-emerald-300">
                      {activePrediction.projectedEndState.flowRateM3h} m³/h
                    </strong>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mb-2.5 rounded-lg border border-slate-800 bg-slate-900/50 p-2.5 font-mono text-xs text-slate-400">
                {zh
                  ? "点击左侧任意 RW 测点的「预演」或「下发」，在指令触达 PLC 前先推演未来 60 秒热力学与水力曲线。"
                  : "Click Sim or Write on any RW tag to run 60-second ODE physics lookahead."}
              </div>
            )}

            <div ref={plotContainerRef} className="w-full overflow-hidden rounded-lg border border-slate-800/80 bg-[#080c14] p-1" />
          </div>

          <div className="mt-2 font-mono text-[10px] text-slate-500">
            {zh
              ? "* 物理约束: 离心泵相似定律 H ∝ (f/50)² + 热容能量守恒 C·dT/dt = Q_load - Q_cool；母管安全阀泄压红线 6.20 bar，蒸发器防冻保护 3.5 °C。"
              : "* Coupled centrifugal pump affinity laws + thermal mass ODE; relief valve limit 6.20 bar, freeze trip 3.5 °C."}
          </div>
        </section>
      </div>
    </div>
  );
}
