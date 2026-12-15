import React, { useState } from "react";
import { toast } from "sonner";
import { Database, Plus, Server, Trash2, Wifi, Layers } from "lucide-react";
import type { AssetTagDefinition, EnterpriseOverviewPayload, IndustrialAsset } from "../types";

interface Props {
  enterprise?: EnterpriseOverviewPayload;
  zh: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefresh: () => Promise<void>;
}

const BESS_DEFAULT_TAGS: AssetTagDefinition[] = [
  {
    tagKey: "rack_coolant_inlet_c",
    displayName: "液冷进水温度",
    registerType: "input",
    address: 0,
    registerLabel: "30001",
    dataType: "int16",
    scale: 0.1,
    unit: "°C",
    access: "RO",
    minVal: null,
    maxVal: null,
    maxStepDelta: null,
    alarmLow: 4.0,
    alarmHigh: 32.0,
    requireHitl: false,
    description: "Liquid cooling manifold inlet temperature",
  },
  {
    tagKey: "rack_pressure_bar",
    displayName: "液冷管路压力",
    registerType: "input",
    address: 2,
    registerLabel: "30003",
    dataType: "uint16",
    scale: 0.01,
    unit: "bar",
    access: "RO",
    minVal: null,
    maxVal: null,
    maxStepDelta: null,
    alarmLow: 1.0,
    alarmHigh: 6.0,
    requireHitl: false,
    description: "Manifold hydraulic pressure",
  },
  {
    tagKey: "pcs_pump_freq_setpoint_hz",
    displayName: "液冷循环泵给定频率",
    registerType: "holding",
    address: 1,
    registerLabel: "40002",
    dataType: "uint16",
    scale: 0.1,
    unit: "Hz",
    access: "RW",
    minVal: 20,
    maxVal: 50,
    maxStepDelta: 8,
    alarmLow: null,
    alarmHigh: null,
    requireHitl: false,
    description: "Coolant VFD speed setpoint with Δmax=8Hz slew guard",
  },
  {
    tagKey: "main_dc_contactor_coil",
    displayName: "高压直流主接触器",
    registerType: "coil",
    address: 0,
    registerLabel: "00001",
    dataType: "bool",
    scale: 1,
    unit: "",
    access: "RW",
    minVal: null,
    maxVal: null,
    maxStepDelta: null,
    alarmLow: null,
    alarmHigh: null,
    requireHitl: true,
    description: "1500V DC Bus Main Contactor (Mandatory HITL)",
  },
];

export function EnterpriseAssetOnboardingPanel({ enterprise, zh, apiFetch, onRefresh }: Props) {
  const defaultPort = enterprise?.modbusTcpServerPort ?? 15502;

  const [assetId, setAssetId] = useState("BESS-RACK-02");
  const [name, setName] = useState("储能电站 2# 液冷电池簇 BMS");
  const [vendorModel, setVendorModel] = useState("Sungrow PowerTitan / CATL BMS (Modbus TCP)");
  const [zone, setZone] = useState("IEC62443-Zone1-EnergyStorage");
  const [protocol, setProtocol] = useState<"modbus-tcp" | "modbus-rtu">("modbus-tcp");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState<number>(defaultPort);
  const [unitId, setUnitId] = useState<number>(1);
  const [serialPath, setSerialPath] = useState("");
  const [baudRate, setBaudRate] = useState<number>(9600);
  const [saving, setSaving] = useState(false);

  const [tags, setTags] = useState<AssetTagDefinition[]>(() =>
    BESS_DEFAULT_TAGS.map((t) => ({ ...t }))
  );

  const loadTemplate = (tpl: "bess" | "vfd" | "pdu") => {
    const livePort = enterprise?.modbusTcpServerPort ?? 15502;
    if (tpl === "bess") {
      setAssetId("BESS-RACK-02");
      setName("储能电站 2# 液冷电池簇 BMS");
      setVendorModel("Sungrow PowerTitan / CATL BMS");
      setZone("IEC62443-Zone1-EnergyStorage");
      setProtocol("modbus-tcp");
      setHost("127.0.0.1");
      setPort(livePort);
      setUnitId(1);
      setTags(BESS_DEFAULT_TAGS.map((t) => ({ ...t })));
    } else if (tpl === "vfd") {
      setAssetId("FAB-VFD-DRIVE-03");
      setName("洁净室新风变频机组 #03");
      setVendorModel("ABB ACS880 / Inovance MD810");
      setZone("IEC62443-Zone2-CleanroomHVAC");
      setProtocol("modbus-tcp");
      setHost("127.0.0.1");
      setPort(livePort);
      setUnitId(1);
      setTags([
        {
          tagKey: "ahu_duct_pressure_bar",
          displayName: "风道静压传感",
          registerType: "input",
          address: 2,
          registerLabel: "30003",
          dataType: "uint16",
          scale: 0.01,
          unit: "bar",
          access: "RO",
          minVal: null,
          maxVal: null,
          maxStepDelta: null,
          alarmLow: 1.0,
          alarmHigh: 6.2,
          requireHitl: false,
          description: "Supply air static pressure",
        },
        {
          tagKey: "ahu_vfd_freq_hz",
          displayName: "风机变频设定值",
          registerType: "holding",
          address: 1,
          registerLabel: "40002",
          dataType: "uint16",
          scale: 0.1,
          unit: "Hz",
          access: "RW",
          minVal: 18,
          maxVal: 50,
          maxStepDelta: 6,
          alarmLow: null,
          alarmHigh: null,
          requireHitl: false,
          description: "AHU VFD setpoint",
        },
      ]);
    } else {
      setAssetId("DC-SMART-PDU-09");
      setName("智算机房 A区列头柜智能 PDU");
      setVendorModel("Schneider APC / Vertiv Geist PDU");
      setZone("IEC62443-Zone2-AIDataCenter");
      setProtocol("modbus-tcp");
      setHost("127.0.0.1");
      setPort(livePort);
      setUnitId(1);
      setTags([
        {
          tagKey: "cabinet_active_power_kw",
          displayName: "整柜有功功率",
          registerType: "input",
          address: 4,
          registerLabel: "30005",
          dataType: "uint16",
          scale: 0.1,
          unit: "kW",
          access: "RO",
          minVal: null,
          maxVal: null,
          maxStepDelta: null,
          alarmLow: null,
          alarmHigh: 110,
          requireHitl: false,
          description: "Total rack power",
        },
        {
          tagKey: "pdu_main_breaker_coil",
          displayName: "主路固态断路器",
          registerType: "coil",
          address: 0,
          registerLabel: "00001",
          dataType: "bool",
          scale: 1,
          unit: "",
          access: "RW",
          minVal: null,
          maxVal: null,
          maxStepDelta: null,
          alarmLow: null,
          alarmHigh: null,
          requireHitl: true,
          description: "Rack main breaker trip/close",
        },
      ]);
    }
    toast.info(zh ? "已载入行业标准 Modbus 点表模板，可直接点击保存立刻开始真 TCP 轮询" : "Loaded industrial device profile template");
  };

  const addBlankTag = () => {
    setTags((prev) => [
      ...prev,
      {
        tagKey: `custom_tag_${prev.length + 1}`,
        displayName: `新增工艺测点 #${prev.length + 1}`,
        registerType: "holding",
        address: 0,
        registerLabel: "40001",
        dataType: "uint16",
        scale: 0.1,
        unit: "°C",
        access: "RW",
        minVal: 4,
        maxVal: 18,
        maxStepDelta: 3,
        alarmLow: null,
        alarmHigh: null,
        requireHitl: false,
        description: "",
      },
    ]);
  };

  const handleSaveAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payloadAsset: Omit<IndustrialAsset, "createdAt"> = {
        id: assetId.trim(),
        name: name.trim(),
        vendorModel: vendorModel.trim(),
        zone: zone.trim(),
        protocol,
        host: host.trim() || "127.0.0.1",
        port: Number(port) || defaultPort,
        unitId: Number(unitId) || 1,
        serialPath: protocol === "modbus-rtu" ? serialPath.trim() : null,
        baudRate: Number(baudRate) || 9600,
        pollIntervalMs: 750,
        enabled: true,
      };

      const res = await apiFetch("/api/enterprise/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset: payloadAsset, tags }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        await onRefresh();
        toast.success(
          zh
            ? `资产 [${payloadAsset.id}] 及 ${tags.length} 个寄存器测点已持久化至 SQLite WAL 并启动轮询！`
            : `Asset ${payloadAsset.id} persisted to SQLite WAL & polling live!`
        );
      } else {
        toast.error(data.error || "Failed to save asset");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAsset = async (id: string) => {
    const res = await apiFetch(`/api/enterprise/assets/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) {
      await onRefresh();
      toast.success(zh ? `已从 SQLite 资产库移除 ${id}` : `Deleted asset ${id}`);
    }
  };

  const existingAssets = Object.values(enterprise?.assets ?? {});

  return (
    <div className="space-y-4">
      {/* Registered SQLite Industrial Assets Inventory */}
      <section className="rounded-xl border border-slate-800 bg-[#0c111b] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-cyan-400" />
            <span className="font-mono text-xs font-bold text-slate-100">
              {zh
                ? `已纳管工业现场资产库 (SQLite WAL 持久化 · ${existingAssets.length} 台 PLC/装置)`
                : `ONBOARDED INDUSTRIAL OT ASSETS (SQLITE WAL · ${existingAssets.length})`}
            </span>
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            DB: <code className="text-cyan-300">{enterprise?.sqlitePath || "data/serialguard-enterprise.db"}</code>
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {existingAssets.map((snap) => (
            <div
              key={snap.asset.id}
              className="flex flex-col justify-between rounded-lg border border-slate-800 bg-[#080c14] p-3 font-mono text-xs"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-cyan-300">
                    [{snap.asset.id}] {snap.asset.name}
                  </span>
                  <span
                    className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold ${
                      snap.online ? "bg-emerald-950/70 text-emerald-300" : "bg-red-950/70 text-red-300"
                    }`}
                  >
                    <Wifi className="h-3 w-3" />
                    {snap.online ? `ONLINE (${snap.lastPollRttMs}ms)` : "OFFLINE"}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">{snap.asset.vendorModel}</div>
                <div className="mt-1.5 flex flex-wrap gap-2 text-[10px] text-slate-400">
                  <span className="rounded bg-slate-900 px-1.5 py-0.5 text-slate-200">
                    {snap.asset.protocol}://{snap.asset.host}:{snap.asset.port} (Unit {snap.asset.unitId})
                  </span>
                  <span className="rounded bg-slate-900 px-1.5 py-0.5 text-amber-300">{snap.asset.zone}</span>
                  <span className="rounded bg-slate-900 px-1.5 py-0.5 text-emerald-300">
                    {snap.tags.length} Register Tags
                  </span>
                </div>
              </div>

              {snap.asset.id !== "PLANT-CHILLER-01" && (
                <div className="mt-2.5 flex justify-end border-t border-slate-800/80 pt-2">
                  <button
                    type="button"
                    onClick={() => void handleDeleteAsset(snap.asset.id)}
                    className="flex items-center gap-1 rounded border border-red-500/40 bg-red-950/30 px-2.5 py-1 text-[10px] text-red-300 hover:bg-red-900/50"
                  >
                    <Trash2 className="h-3 w-3" />
                    {zh ? "移除资产" : "Remove"}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* New PLC / Fieldbus Asset & Register Map Onboarding Form */}
      <form onSubmit={handleSaveAsset} className="space-y-4 rounded-xl border border-slate-800 bg-[#0c111b] p-4 font-mono text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-emerald-400" />
            <span className="font-bold text-slate-100">
              {zh
                ? "接入新工业 PLC / 变频器 / BMS 点表 (ThingsBoard / EdgeX 风格设备画像)"
                : "ONBOARD NEW MODBUS TCP / RTU INDUSTRIAL ASSET & REGISTER MAP"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400">{zh ? "一键行业模板:" : "Templates:"}</span>
            <button
              type="button"
              onClick={() => loadTemplate("bess")}
              className="rounded border border-cyan-600/50 bg-cyan-950/40 px-2 py-1 text-[10px] text-cyan-300 hover:bg-cyan-900/50"
            >
              {zh ? "储能液冷 BMS" : "BESS BMS Rack"}
            </button>
            <button
              type="button"
              onClick={() => loadTemplate("vfd")}
              className="rounded border border-amber-600/50 bg-amber-950/40 px-2 py-1 text-[10px] text-amber-300 hover:bg-amber-900/50"
            >
              {zh ? "洁净室 ABB/汇川变频器" : "ABB/Inovance VFD"}
            </button>
            <button
              type="button"
              onClick={() => loadTemplate("pdu")}
              className="rounded border border-violet-600/50 bg-violet-950/40 px-2 py-1 text-[10px] text-violet-300 hover:bg-violet-900/50"
            >
              {zh ? "智算中心列头柜 PDU" : "Data Center PDU"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <div>
            <label className="mb-1 block text-[10px] text-slate-400">Asset ID</label>
            <input
              value={assetId}
              onChange={(e) => setAssetId(e.target.value)}
              required
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] text-slate-400">{zh ? "设备名称" : "Asset Name"}</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] text-slate-400">{zh ? "厂商与型号" : "Vendor / PLC Model"}</label>
            <input
              value={vendorModel}
              onChange={(e) => setVendorModel(e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] text-slate-400">IEC 62443 Security Zone</label>
            <input
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-amber-300"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <div>
            <label className="mb-1 block text-[10px] text-slate-400">Fieldbus Protocol</label>
            <select
              value={protocol}
              onChange={(e) => setProtocol(e.target.value as "modbus-tcp" | "modbus-rtu")}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-cyan-300"
            >
              <option value="modbus-tcp">IEEE Modbus TCP (Ethernet)</option>
              <option value="modbus-rtu">Modbus RTU (RS-485 Serial)</option>
            </select>
          </div>
          {protocol === "modbus-tcp" ? (
            <>
              <div>
                <label className="mb-1 block text-[10px] text-slate-400">
                  PLC IP / Host ({zh ? "默认连内置真 TCP 站" : "Built-in TCP PLC"})
                </label>
                <input
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-slate-400">
                  TCP Port (Built-in: {defaultPort} / Factory: 502)
                </label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-emerald-300"
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="mb-1 block text-[10px] text-slate-400">RS-485 Serial Port (COM3 / /dev/ttyUSB0)</label>
                <input
                  value={serialPath}
                  onChange={(e) => setSerialPath(e.target.value)}
                  placeholder="COM3"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-slate-400">Baud Rate</label>
                <input
                  type="number"
                  value={baudRate}
                  onChange={(e) => setBaudRate(Number(e.target.value))}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                />
              </div>
            </>
          )}
          <div>
            <label className="mb-1 block text-[10px] text-slate-400">Modbus Slave / Unit ID</label>
            <input
              type="number"
              value={unitId}
              onChange={(e) => setUnitId(Number(e.target.value))}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
            />
          </div>
        </div>

        {/* Register Map Editor */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-bold text-slate-200">
              <Layers className="h-3.5 w-3.5 text-cyan-400" />
              {zh ? "寄存器映射与护栏阈值定义 (Register & Safety Envelope Map)" : "Modbus Register & Safety Envelope Map"}
            </span>
            <button
              type="button"
              onClick={addBlankTag}
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-cyan-300 hover:border-cyan-500"
            >
              <Plus className="h-3 w-3" />
              {zh ? "新增寄存器测点" : "Add Register Tag"}
            </button>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-800 bg-[#080c14]">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-slate-900 text-[10px] text-slate-400">
                <tr>
                  <th className="px-2 py-1.5">Tag Key</th>
                  <th className="px-2 py-1.5">{zh ? "显示名" : "Label"}</th>
                  <th className="px-2 py-1.5">Type</th>
                  <th className="px-2 py-1.5">Offset</th>
                  <th className="px-2 py-1.5">Reg#</th>
                  <th className="px-2 py-1.5">Scale</th>
                  <th className="px-2 py-1.5">Unit</th>
                  <th className="px-2 py-1.5">R/W</th>
                  <th className="px-2 py-1.5">Min..Max</th>
                  <th className="px-2 py-1.5">Δmax</th>
                  <th className="px-2 py-1.5">HITL</th>
                  <th className="px-2 py-1.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {tags.map((t, idx) => (
                  <tr key={idx}>
                    <td className="px-2 py-1.5">
                      <input
                        value={t.tagKey}
                        onChange={(e) =>
                          setTags((arr) => arr.map((x, i) => (i === idx ? { ...x, tagKey: e.target.value } : x)))
                        }
                        className="w-36 rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 text-cyan-300"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={t.displayName}
                        onChange={(e) =>
                          setTags((arr) => arr.map((x, i) => (i === idx ? { ...x, displayName: e.target.value } : x)))
                        }
                        className="w-32 rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 text-slate-200"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <select
                        value={t.registerType}
                        onChange={(e) =>
                          setTags((arr) =>
                            arr.map((x, i) =>
                              i === idx
                                ? {
                                    ...x,
                                    registerType: e.target.value as AssetTagDefinition["registerType"],
                                    dataType: e.target.value === "coil" ? "bool" : "uint16",
                                  }
                                : x
                            )
                          )
                        }
                        className="rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-slate-200"
                      >
                        <option value="input">input (3x)</option>
                        <option value="holding">holding (4x)</option>
                        <option value="coil">coil (0x)</option>
                      </select>
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="number"
                        value={t.address}
                        onChange={(e) =>
                          setTags((arr) => arr.map((x, i) => (i === idx ? { ...x, address: Number(e.target.value) } : x)))
                        }
                        className="w-12 rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-slate-200"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={t.registerLabel}
                        onChange={(e) =>
                          setTags((arr) =>
                            arr.map((x, i) => (i === idx ? { ...x, registerLabel: e.target.value } : x))
                          )
                        }
                        className="w-14 rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-slate-300"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="number"
                        step="0.01"
                        value={t.scale}
                        onChange={(e) =>
                          setTags((arr) => arr.map((x, i) => (i === idx ? { ...x, scale: Number(e.target.value) } : x)))
                        }
                        className="w-14 rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-slate-200"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={t.unit}
                        onChange={(e) =>
                          setTags((arr) => arr.map((x, i) => (i === idx ? { ...x, unit: e.target.value } : x)))
                        }
                        className="w-12 rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-slate-200"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <select
                        value={t.access}
                        onChange={(e) =>
                          setTags((arr) =>
                            arr.map((x, i) => (i === idx ? { ...x, access: e.target.value as "RO" | "RW" } : x))
                          )
                        }
                        className="rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-amber-300"
                      >
                        <option value="RO">RO</option>
                        <option value="RW">RW</option>
                      </select>
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap">
                      <input
                        type="number"
                        placeholder="min"
                        value={t.minVal ?? ""}
                        onChange={(e) =>
                          setTags((arr) =>
                            arr.map((x, i) =>
                              i === idx ? { ...x, minVal: e.target.value === "" ? null : Number(e.target.value) } : x
                            )
                          )
                        }
                        className="w-12 rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-slate-200"
                      />{" "}
                      <input
                        type="number"
                        placeholder="max"
                        value={t.maxVal ?? ""}
                        onChange={(e) =>
                          setTags((arr) =>
                            arr.map((x, i) =>
                              i === idx ? { ...x, maxVal: e.target.value === "" ? null : Number(e.target.value) } : x
                            )
                          )
                        }
                        className="w-12 rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-slate-200"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="number"
                        placeholder="-"
                        value={t.maxStepDelta ?? ""}
                        onChange={(e) =>
                          setTags((arr) =>
                            arr.map((x, i) =>
                              i === idx
                                ? { ...x, maxStepDelta: e.target.value === "" ? null : Number(e.target.value) }
                                : x
                            )
                          )
                        }
                        className="w-12 rounded border border-slate-800 bg-slate-950 px-1 py-0.5 text-amber-300"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-center">
                      <input
                        type="checkbox"
                        checked={t.requireHitl}
                        onChange={(e) =>
                          setTags((arr) =>
                            arr.map((x, i) => (i === idx ? { ...x, requireHitl: e.target.checked } : x))
                          )
                        }
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <button
                        type="button"
                        onClick={() => setTags((arr) => arr.filter((_, i) => i !== idx))}
                        className="text-red-400 hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg border border-emerald-500/50 bg-emerald-600/25 px-5 py-2 font-bold text-emerald-200 hover:bg-emerald-600/40 disabled:opacity-40"
          >
            {saving
              ? zh
                ? "正在写入 SQLite 并建立 Modbus 握手..."
                : "Connecting & Saving..."
              : zh
                ? "保存至 SQLite WAL 并立即启动 Modbus 实时轮询"
                : "Save Asset to SQLite & Start Live Polling"}
          </button>
        </div>
      </form>
    </div>
  );
}
