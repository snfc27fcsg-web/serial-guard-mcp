import React from "react";
import { ShieldCheck, ShieldX, Link2, Bug, RotateCcw, Download } from "lucide-react";
import type { AuditChainRecord, ChainVerificationReport } from "../types";

interface Props {
  records: AuditChainRecord[];
  integrity: ChainVerificationReport;
  stats: {
    totalEvents: number;
    allowed: number;
    blockedOrHeld: number;
    totalEstimatedTokens: number;
    isTamperDemoActive: boolean;
  };
  zh: boolean;
  onVerify: () => Promise<void>;
  onTamperDemo: (restore: boolean) => Promise<void>;
}

const VERDICT_STYLE: Record<string, string> = {
  ALLOW: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  APPROVED_EXEC: "bg-cyan-500/15 text-cyan-300 border-cyan-500/40",
  HOLD_HITL: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  DENIED_HUMAN: "bg-red-500/15 text-red-300 border-red-500/40",
  DENIED_POLICY: "bg-red-500/15 text-red-300 border-red-500/40",
  CIRCUIT_BREAKER: "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/40",
  TOCTOU_ABORT: "bg-orange-500/20 text-orange-300 border-orange-500/40",
  HW_LOCK_REJECT: "bg-amber-600/20 text-amber-200 border-amber-500/40",
};

export function AuditChainPanel({ records, integrity, stats, zh, onVerify, onTamperDemo }: Props) {
  return (
    <div className="space-y-3 rounded-xl border border-zinc-800 bg-[#11151d] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
        <div className="flex flex-wrap items-center gap-2.5">
          {integrity.valid ? (
            <span className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/50 px-3 py-1 font-mono text-xs font-bold text-emerald-300">
              <ShieldCheck className="h-4 w-4" />
              {zh
                ? `SHA-256 审计哈希链完整 (${integrity.totalEntries} 块)`
                : `SHA-256 HASH CHAIN VERIFIED (${integrity.totalEntries} blocks)`}
            </span>
          ) : (
            <span className="flex items-center gap-1.5 rounded-lg border border-red-500/60 bg-red-950/70 px-3 py-1 font-mono text-xs font-bold text-red-200 animate-pulse">
              <ShieldX className="h-4 w-4 text-red-400" />
              {zh
                ? `检测到账本篡改! 断裂位置: 区块 #${integrity.brokenAtSeq}`
                : `TAMPERING DETECTED AT BLOCK #${integrity.brokenAtSeq}!`}
            </span>
          )}

          <span className="font-mono text-[11px] text-zinc-400">
            Tip: <code className="text-cyan-300">{integrity.tipHash.slice(0, 20)}...</code>
          </span>
          <span className="font-mono text-[11px] text-zinc-400">
            {zh ? `估算协议开销: ~${stats.totalEstimatedTokens} tokens (估算值)` : `Est. Overhead: ~${stats.totalEstimatedTokens} tokens (est.)`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/audit/export.csv"
            download="serialguard-iec62443-audit.csv"
            className="flex items-center gap-1 rounded-lg border border-emerald-600/50 bg-emerald-950/40 px-3 py-1 font-mono text-xs font-semibold text-emerald-300 hover:bg-emerald-900/50"
          >
            <Download className="h-3.5 w-3.5" />
            {zh ? "导出 IEC 62443 CSV" : "Export IEC 62443 CSV"}
          </a>
          <button
            type="button"
            onClick={() => void onVerify()}
            className="flex items-center gap-1 rounded-lg border border-cyan-600/50 bg-cyan-950/40 px-3 py-1 font-mono text-xs text-cyan-300 hover:bg-cyan-900/50"
          >
            <Link2 className="h-3.5 w-3.5" />
            {zh ? "重新校验全链" : "Verify Chain"}
          </button>

          {stats.isTamperDemoActive ? (
            <button
              type="button"
              onClick={() => void onTamperDemo(true)}
              className="flex items-center gap-1 rounded-lg border border-emerald-500/50 bg-emerald-600/20 px-3 py-1 font-mono text-xs font-semibold text-emerald-300 hover:bg-emerald-600/30"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {zh ? "恢复原始未篡改账本" : "Restore Clean Ledger"}
            </button>
          ) : (
            <button
              type="button"
              disabled={records.length === 0}
              onClick={() => void onTamperDemo(false)}
              className="flex items-center gap-1 rounded-lg border border-red-600/40 bg-red-950/40 px-3 py-1 font-mono text-xs text-red-300 hover:bg-red-900/50 disabled:opacity-40"
            >
              <Bug className="h-3.5 w-3.5" />
              {zh ? "模拟黑客篡改审计日志" : "Simulate Log Tampering"}
            </button>
          )}
        </div>
      </div>

      {!integrity.valid && (
        <div className="rounded-lg border border-red-500/50 bg-red-950/40 p-3 font-mono text-xs text-red-200">
          <div className="font-bold">
            {zh
              ? `密码学完整性校验失败：区块 #${integrity.brokenAtSeq} 的内容摘要与存储的 SHA-256 签名不匹配！`
              : `Cryptographic Integrity Failure at Block #${integrity.brokenAtSeq}!`}
          </div>
          <div className="mt-1 text-[11px] text-red-300">
            Expected SHA-256: {integrity.expectedHash}
            <br />
            Actual Stored   : {integrity.actualHash}
          </div>
        </div>
      )}

      <div className="max-h-[340px] overflow-y-auto rounded-lg border border-zinc-800 bg-[#090c10]">
        <table className="w-full text-left font-mono text-xs">
          <thead className="sticky top-0 bg-zinc-900/95 text-[11px] text-zinc-400">
            <tr>
              <th className="px-3 py-2">#</th>
              <th className="px-3 py-2">{zh ? "裁决" : "Verdict"}</th>
              <th className="px-3 py-2">{zh ? "端口 / 工具" : "Port / Tool"}</th>
              <th className="px-3 py-2">{zh ? "硬件指令与拦截原因" : "Payload & Reason"}</th>
              <th className="px-3 py-2">{zh ? "耗时" : "Latency"}</th>
              <th className="px-3 py-2">{zh ? "链式哈希 (prev → hash)" : "SHA-256 Chain"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70">
            {records.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-8 text-center text-zinc-500">
                  {zh ? "暂无审计记录" : "No audit blocks recorded yet"}
                </td>
              </tr>
            ) : (
              records.map((r) => (
                <tr key={r.id} className="hover:bg-zinc-900/50">
                  <td className="px-3 py-2 text-zinc-400">#{r.seq}</td>
                  <td className="px-3 py-2">
                    <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${VERDICT_STYLE[r.verdict] || "border-zinc-700 text-zinc-300"}`}>
                      {r.verdict}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="text-cyan-300">{r.port.replace("SIM://", "")}</div>
                    <div className="text-[11px] text-zinc-400">{r.tool}</div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="text-zinc-100">{r.commandPreview}</div>
                    <div className="text-[11px] text-zinc-400">[{r.ruleId}] {r.reason}</div>
                  </td>
                  <td className="px-3 py-2 text-zinc-400">{r.latencyMs}ms</td>
                  <td className="px-3 py-2 text-[11px] text-zinc-500">
                    {r.prevHash.slice(0, 7)}… → <span className="text-emerald-300">{r.hash.slice(0, 10)}…</span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
