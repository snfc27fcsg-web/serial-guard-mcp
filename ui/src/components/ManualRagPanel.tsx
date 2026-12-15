import React, { useState } from "react";
import { toast } from "sonner";
import { BookOpen, FileUp, Search, Sparkles, Trash2 } from "lucide-react";
import type { HardwareManualRecord, ManualSearchHit } from "../types";

interface Props {
  manuals: HardwareManualRecord[];
  zh: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefresh: () => Promise<void>;
}

export function ManualRagPanel({ manuals, zh, apiFetch, onRefresh }: Props) {
  const [deviceModel, setDeviceModel] = useState("STM32 / Modbus PLC");
  const [uploading, setUploading] = useState(false);
  const [query, setQuery] = useState("40002");
  const [selectedManualId, setSelectedManualId] = useState("");
  const [hits, setHits] = useState<ManualSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const processUploadFile = async (file: File) => {
    setUploading(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const res = String(reader.result || "");
          const comma = res.indexOf(",");
          resolve(comma >= 0 ? res.slice(comma + 1) : res);
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });

      const res = await apiFetch("/api/manuals/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          title: file.name.replace(/\.[^.]+$/, ""),
          deviceModel: deviceModel.trim() || "Hardware / PLC",
          mimeType: file.type,
          contentBase64: base64,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        await onRefresh();
        toast.success(
          zh
            ? `已解析并建立 SQLite FTS5 索引: ${data.manual.title} (${data.manual.pageCount} 页 · ${data.manual.chunkCount} 分块)`
            : `Indexed ${data.manual.title} (${data.manual.pageCount} pages, ${data.manual.chunkCount} chunks)`
        );
      } else {
        toast.error(data.error || "Upload failed");
      }
    } finally {
      setUploading(false);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processUploadFile(file);
    e.target.value = "";
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    try {
      const res = await apiFetch("/api/manuals/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: query.trim(),
          manualId: selectedManualId || undefined,
          limit: 6,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setHits(data.hits || []);
      }
    } finally {
      setSearching(false);
    }
  };

  const handleDelete = async (id: string) => {
    await apiFetch(`/api/manuals/${encodeURIComponent(id)}`, { method: "DELETE" });
    await onRefresh();
    toast.info(zh ? "已删除手册索引" : "Manual deleted");
  };

  const loadSampleManual = async () => {
    setUploading(true);
    try {
      const sampleMd = `# ESP32 + Modbus PLC 安全控制寄存器参考手册 (示例)

## 1. 核心 Modbus 保持寄存器映射 (4x Holding Registers)
- **40001** (Fan PWM 占空比): 范围 \`0 ~ 255\`，安全推荐值 \`120 ~ 200\`。当箱体温度 > 38.0°C 时禁止降至 45 以下。
- **40002** (Thermal Sensor 温度反馈只读): 单位 0.1°C，超过 85.0°C 触发过温保护。
- **40003** (Main Power Relay 主电源脱扣线圈): 写入 \`0\` 表示切断主电源，属于高危破坏性操作，必须经过 **HITL 人工审批** 方可执行。

## 2. 常见故障码 (Fault Codes)
- **E-401**: GPIO 物理写保护开关处于 LOCKED 状态，所有写操作将被网关硬件拦截。
- **E-502**: 5 秒内连续写入超过阈值，写风暴断路器 (Write-Storm Breaker) 已熔断保护。
`;
      const base64 = btoa(unescape(encodeURIComponent(sampleMd)));
      const res = await apiFetch("/api/manuals/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "ESP32-Modbus-PLC-QuickRef.md",
          title: "ESP32 + Modbus PLC 安全寄存器手册 (示例)",
          deviceModel: "ESP32 / Modbus PLC",
          mimeType: "text/markdown",
          contentBase64: base64,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        await onRefresh();
        setQuery("40003");
        const searchRes = await apiFetch("/api/manuals/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "40003", limit: 6 }),
        });
        const searchData = await searchRes.json();
        if (searchRes.ok && searchData.ok) {
          setHits(searchData.hits || []);
        }
        toast.success(zh ? "已加载示例 PLC 手册并自动检索 40003 寄存器" : "Loaded sample PLC manual & searched 40003");
      } else {
        toast.error(data.error || "Failed to load sample manual");
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-[#0b1018] p-4 font-mono text-xs">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-cyan-400" />
          <div>
            <span className="font-bold text-slate-100">
              {zh
                ? "芯片 Datasheet / PLC 寄存器手册 RAG 知识库 (unpdf + SQLite FTS5 BM25)"
                : "HARDWARE DATASHEET & PLC MANUAL RAG (UNPDF + SQLITE FTS5)"}
            </span>
            <p className="text-[11px] text-slate-400">
              {zh
                ? "上传真实 PDF / Markdown 手册后，AI Agent 可通过 MCP 工具 `search_hardware_manual` 检索寄存器位定义再下发指令"
                : "Upload real PDF/Markdown datasheets; AI Agents query them via `search_hardware_manual` MCP tool"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={uploading}
            onClick={() => void loadSampleManual()}
            className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-950/30 px-2.5 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-900/40 disabled:opacity-40"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {zh ? "加载示例手册" : "Load Sample"}
          </button>
          <input
            value={deviceModel}
            onChange={(e) => setDeviceModel(e.target.value)}
            placeholder="Device Model"
            className="w-40 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-200"
          />
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void processUploadFile(file);
            }}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 font-bold transition ${
              dragOver
                ? "border-emerald-400 bg-emerald-600/30 text-emerald-100"
                : "border-dashed border-cyan-500/60 bg-cyan-600/20 text-cyan-200 hover:bg-cyan-600/35"
            }`}
          >
            <FileUp className="h-3.5 w-3.5" />
            <span>
              {uploading
                ? zh
                  ? "解析索引中..."
                  : "Indexing..."
                : zh
                  ? "点击或拖拽 PDF / MD 手册至此"
                  : "Click or Drop PDF / MD"}
            </span>
            <input
              type="file"
              accept=".pdf,.md,.txt,.csv,.json"
              disabled={uploading}
              onChange={(e) => void handleFileSelected(e)}
              className="hidden"
            />
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Indexed Manuals */}
        <div className="space-y-2 lg:col-span-5">
          <div className="text-[10px] uppercase text-slate-400">
            {zh ? `已索引手册 (${manuals.length})` : `Indexed Manuals (${manuals.length})`}
          </div>
          <div className="max-h-[220px] space-y-1.5 overflow-y-auto">
            {manuals.map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#080c14] p-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate font-bold text-slate-200">{m.title}</div>
                  <div className="text-[10px] text-slate-400">
                    {m.deviceModel} · {m.pageCount}p · {m.chunkCount} chunks · {(m.sizeBytes / 1024).toFixed(1)} KB
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDelete(m.id)}
                  className="shrink-0 text-slate-500 hover:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {manuals.length === 0 && (
              <div className="rounded-lg border border-dashed border-slate-800 bg-[#080c14] p-4 text-center text-[11px] text-slate-400">
                <div>{zh ? "尚未上传任何芯片或 PLC 手册。" : "No manuals indexed yet."}</div>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => void loadSampleManual()}
                  className="mt-2 inline-flex items-center gap-1 rounded border border-cyan-500/50 bg-cyan-600/20 px-2.5 py-1 font-bold text-cyan-200 hover:bg-cyan-600/35"
                >
                  <Sparkles className="h-3 w-3" />
                  {zh ? "一键加载示例 PLC/ESP32 手册并体验检索" : "Load Sample PLC Manual"}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right: FTS5 BM25 Search */}
        <div className="space-y-2.5 lg:col-span-7">
          <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
            <select
              value={selectedManualId}
              onChange={(e) => setSelectedManualId(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-[11px] text-slate-300"
            >
              <option value="">{zh ? "全部手册" : "All Manuals"}</option>
              {manuals.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={zh ? "检索寄存器、错误码或中文关键词..." : "Search register, fault code, or spec..."}
              className="flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={searching}
              className="flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-600/25 px-3 py-1.5 font-bold text-emerald-200 hover:bg-emerald-600/40"
            >
              <Search className="h-3.5 w-3.5" />
              {searching ? "..." : zh ? "BM25 检索" : "Search"}
            </button>
          </form>

          <div className="max-h-[185px] space-y-2 overflow-y-auto">
            {hits.map((h) => (
              <div key={h.chunkId} className="rounded-lg border border-slate-800 bg-[#080c14] p-2.5">
                <div className="flex items-center justify-between text-[10px] text-cyan-300">
                  <span>
                    {h.manualTitle} · p.{h.pageNum} ({h.sectionTitle})
                  </span>
                  <span className="text-emerald-400">BM25 {h.score}</span>
                </div>
                <pre className="mt-1 whitespace-pre-wrap text-[11px] text-slate-300">{h.snippet}</pre>
              </div>
            ))}
            {hits.length === 0 && (
              <div className="rounded-lg border border-slate-800/70 bg-[#080c14] p-4 text-center text-[11px] text-slate-500">
                {zh ? "输入寄存器号或技术关键词测试全文检索" : "Enter a register or keyword to search indexed manuals"}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
