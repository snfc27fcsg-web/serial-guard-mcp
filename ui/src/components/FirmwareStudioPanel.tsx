import React, { useState } from "react";
import { FileCode2, ShieldCheck, AlertTriangle, Upload, Zap } from "lucide-react";
import type { FirmwareReport } from "../types";

interface Props {
  zh: boolean;
  onFlashViaMcp: (hexContent: string, fileName: string) => Promise<void>;
}

export function FirmwareStudioPanel({ zh, onFlashViaMcp }: Props) {
  const [hexText, setHexText] = useState("");
  const [fileName, setFileName] = useState("stm32_v2.6.0_signed.hex");
  const [report, setReport] = useState<FirmwareReport | null>(null);
  const [flashing, setFlashing] = useState(false);

  const loadSample = async (corrupt: boolean) => {
    const res = await fetch(`/api/firmware/sample?corrupt=${corrupt ? "1" : "0"}&version=v2.6.2`);
    const data = await res.json();
    setHexText(data.hex);
    setFileName(data.report.name || (corrupt ? "stm32_corrupted.hex" : "stm32_v2.6.2.hex"));
    setReport(data.report);
  };

  const inspectCurrent = async (content: string, name: string) => {
    const res = await fetch("/api/firmware/inspect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, name }),
    });
    setReport(await res.json());
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const txt = String(reader.result || "");
      setHexText(txt);
      void inspectCurrent(txt, file.name);
    };
    reader.readAsText(file);
  };

  return (
    <div className="space-y-4 rounded-xl border border-zinc-800 bg-[#11151d] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
        <div className="flex items-center gap-2">
          <FileCode2 className="h-4 w-4 text-violet-400" />
          <span className="font-mono text-sm font-bold text-zinc-100">
            {zh
              ? "固件预检与 XMODEM-CRC Bootloader 烧录工作台 (Intel HEX / Motorola SREC)"
              : "FIRMWARE PRE-FLIGHT & XMODEM-CRC BOOTLOADER STUDIO"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadSample(false)}
            className="rounded-lg border border-emerald-600/50 bg-emerald-950/50 px-3 py-1 font-mono text-xs text-emerald-300 hover:bg-emerald-900/50"
          >
            {zh ? "生成合法 STM32 HEX 镜像" : "Load Valid STM32 HEX"}
          </button>
          <button
            type="button"
            onClick={() => void loadSample(true)}
            className="rounded-lg border border-red-600/50 bg-red-950/50 px-3 py-1 font-mono text-xs text-red-300 hover:bg-red-900/50"
          >
            {zh ? "生成校验和损坏的恶意 HEX" : "Load Corrupted Checksum HEX"}
          </button>
          <label className="flex cursor-pointer items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1 font-mono text-xs text-zinc-200 hover:bg-zinc-700">
            <Upload className="h-3.5 w-3.5" />
            <span>{zh ? "选择本地 .hex/.srec" : "Open File"}</span>
            <input type="file" accept=".hex,.srec,.mot,.s19,.bin" onChange={handleFileUpload} className="hidden" />
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <textarea
            value={hexText}
            onChange={(e) => {
              setHexText(e.target.value);
              void inspectCurrent(e.target.value, fileName);
            }}
            rows={10}
            placeholder={
              zh
                ? "点击上方「生成合法 STM32 HEX 镜像」或粘贴 Intel HEX (:10000000...) / Motorola SREC (S1/S2/S3...) 内容..."
                : "Load a sample above or paste Intel HEX / Motorola SREC records..."
            }
            className="w-full rounded-lg border border-zinc-800 bg-[#090c10] p-3 font-mono text-xs text-cyan-200 placeholder-zinc-600 focus:border-violet-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-zinc-800 bg-[#0b0e14] p-3.5 lg:col-span-5">
          {!report ? (
            <div className="py-10 text-center font-mono text-xs text-zinc-500">
              {zh ? "尚未载入固件镜像" : "No firmware loaded for pre-flight analysis"}
            </div>
          ) : (
            <div className="space-y-2.5 font-mono text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate font-bold text-zinc-200" title={fileName}>
                  {fileName}
                </span>
                {report.valid ? (
                  <span className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-emerald-500/40 bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    CHECKSUM PASS
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-red-500/40 bg-red-500/20 px-2 py-0.5 text-[11px] font-bold text-red-300">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    CHECKSUM CORRUPTED
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 rounded border border-zinc-800 bg-zinc-900/60 p-2.5 text-[11px]">
                <div>
                  <span className="text-zinc-500">{zh ? "镜像格式:" : "Format:"}</span>{" "}
                  <span className="text-zinc-100 uppercase">{report.kind}</span>
                </div>
                <div>
                  <span className="text-zinc-500">{zh ? "有效载荷:" : "Payload:"}</span>{" "}
                  <span className="text-zinc-100">{report.bytes ?? report.size} B</span>
                </div>
                <div>
                  <span className="text-zinc-500">{zh ? "记录条数:" : "Records:"}</span>{" "}
                  <span className="text-zinc-100">{report.records ?? "-"}</span>
                </div>
                <div>
                  <span className="text-zinc-500">{zh ? "入口地址:" : "Entry:"}</span>{" "}
                  <span className="text-amber-300">{report.entryHex ?? "Default"}</span>
                </div>
              </div>

              {report.ranges.length > 0 && (
                <div className="text-[11px] text-zinc-400">
                  {zh ? "Flash 地址段:" : "Segments:"}{" "}
                  {report.ranges
                    .map((r) => `0x${r.start.toString(16).toUpperCase().padStart(8, "0")}..0x${r.end.toString(16).toUpperCase().padStart(8, "0")}`)
                    .join(", ")}
                </div>
              )}

              {report.errors.length > 0 && (
                <div className="rounded border border-red-500/40 bg-red-950/40 p-2 text-[11px] text-red-300">
                  {report.errors.map((err, i) => (
                    <div key={i}>✗ {err}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={!hexText.trim() || flashing}
            onClick={async () => {
              setFlashing(true);
              try {
                await onFlashViaMcp(hexText, fileName);
              } finally {
                setFlashing(false);
              }
            }}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg border border-violet-500/60 bg-violet-600/25 px-4 py-2 font-mono text-xs font-bold text-violet-200 hover:bg-violet-600/40 disabled:opacity-40"
          >
            <Zap className="h-4 w-4" />
            {flashing
              ? zh
                ? "等待护栏审批 / XMODEM-CRC 传输中..."
                : "Awaiting Guardrail / Flashing via XMODEM-CRC..."
              : zh
                ? "通过 MCP (serial_xmodem_send) 烧录至 SIM://STM32-BOOTLOADER"
                : "Flash to SIM://STM32-BOOTLOADER via MCP XMODEM-CRC"}
          </button>
        </div>
      </div>
    </div>
  );
}
