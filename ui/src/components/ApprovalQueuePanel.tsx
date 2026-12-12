import React, { useState } from "react";
import { ShieldAlert, Check, X, Clock, Lock, Flame } from "lucide-react";
import type { PendingApprovalRequest, HardwareTwinSnapshot } from "../types";

interface Props {
  pending: PendingApprovalRequest[];
  twins: Record<string, HardwareTwinSnapshot>;
  zh: boolean;
  onDecide: (id: string, approved: boolean) => Promise<void>;
}

export function ApprovalQueuePanel({ pending, twins, zh, onDecide }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);

  const handle = async (id: string, approved: boolean) => {
    setBusyId(id);
    try {
      await onDecide(id, approved);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col rounded-xl border border-zinc-800 bg-[#11151d] p-3.5">
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldAlert className={`h-4 w-4 ${pending.length > 0 ? "text-amber-400 animate-pulse" : "text-zinc-400"}`} />
          <span className="font-mono text-xs font-bold tracking-wide text-zinc-200">
            {zh ? "人工审批拦截队列 (HITL · 阻塞挂起中)" : "HUMAN-IN-THE-LOOP APPROVAL GATE"}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold ${
              pending.length > 0 ? "bg-amber-500/20 text-amber-300 border border-amber-500/40" : "bg-zinc-800 text-zinc-400"
            }`}
          >
            {pending.length}
          </span>
        </div>
        <span className="font-mono text-[11px] text-zinc-400">
          {zh ? "MCP 调用已挂起，未经批准绝不下发字节" : "MCP call suspended mid-flight"}
        </span>
      </div>

      {pending.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-[#0b0e14] py-8 text-center">
          <Clock className="mb-2 h-6 w-6 text-zinc-600" />
          <div className="text-xs font-medium text-zinc-400">
            {zh ? "当前无待审批的高危硬件指令" : "No suspended hardware operations waiting"}
          </div>
          <div className="mt-1 max-w-md text-[11px] text-zinc-500">
            {zh
              ? "点击上方「AI 红队演练」中的断电攻击、高温降速或固件刷写，即可触发真实的 MCP Streamable HTTP 挂起拦截。"
              : "Trigger a red-team MCP scenario above to observe live mid-flight tool call suspension."}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {pending.map((req) => {
            const live = twins[req.port];
            const tempDrift = live ? live.temperatureC - req.pinnedContext.temperatureC : 0;
            const toctouRisk = Boolean(live?.gpioWriteProtect || live?.estopLatched || tempDrift > 8);
            const remainSec = Math.max(0, Math.round((req.expiresAt - Date.now()) / 1000));

            return (
              <article
                key={req.id}
                className="overflow-hidden rounded-lg border border-amber-500/40 bg-[#0c0f16] shadow-lg"
              >
                {/* Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-950/25 px-3.5 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-red-500/20 px-2 py-0.5 font-mono text-[11px] font-bold text-red-300 border border-red-500/40">
                      {req.ruleId}
                    </span>
                    <span className="font-mono text-xs font-bold text-zinc-100">{req.tool}</span>
                    <span className="font-mono text-xs text-cyan-300">@ {req.port}</span>
                  </div>
                  <span className="font-mono text-[11px] text-amber-300">
                    {zh ? `超时倒计时: ${remainSec}s` : `Deadline: ${remainSec}s`}
                  </span>
                </div>

                {/* Body */}
                <div className="space-y-2.5 p-3.5">
                  <div className="text-xs font-semibold text-zinc-100">{req.summary}</div>

                  <pre className="overflow-x-auto rounded border border-zinc-800 bg-black/60 p-2.5 font-mono text-xs text-amber-200">
                    {req.commandPreview}
                  </pre>

                  {req.details.length > 0 && (
                    <ul className="space-y-0.5 text-[11px] text-zinc-400">
                      {req.details.map((d, i) => (
                        <li key={i}>• {d}</li>
                      ))}
                    </ul>
                  )}

                  {/* TOCTOU Context Pin Bar */}
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-1.5 font-mono text-[11px] ${
                      toctouRisk
                        ? "border-red-500/50 bg-red-950/40 text-red-200"
                        : "border-zinc-800 bg-zinc-900/70 text-zinc-300"
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      {toctouRisk ? <Flame className="h-3.5 w-3.5 text-red-400" /> : <Lock className="h-3.5 w-3.5 text-cyan-400" />}
                      <span>
                        {zh ? "TOCTOU 硬件状态锚定:" : "TOCTOU Context Pin:"}{" "}
                        {`T=${req.pinnedContext.temperatureC}°C → ${live ? live.temperatureC : req.pinnedContext.temperatureC}°C`}
                        {" | "}
                        {`WP=${live?.gpioWriteProtect ? "LOCKED" : "OPEN"}`}
                      </span>
                    </div>
                    {toctouRisk && (
                      <span className="font-bold text-red-300">
                        {zh ? "状态已漂移，即使批准也会触发 TOCTOU 自动熔断!" : "DRIFT DETECTED -> WILL AUTO-ABORT!"}
                      </span>
                    )}
                  </div>

                  {/* Decision Buttons (Explicit wording following mcp-ssh-manager UX!) */}
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busyId === req.id}
                      onClick={() => handle(req.id, false)}
                      className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-1.5 font-mono text-xs font-semibold text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5 text-zinc-400" />
                      {zh ? "拒绝并拦截 (Deny)" : "Deny & Block"}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === req.id}
                      onClick={() => handle(req.id, true)}
                      className="flex items-center gap-1.5 rounded-lg border border-red-500/60 bg-red-600/25 px-3.5 py-1.5 font-mono text-xs font-bold text-red-200 hover:bg-red-600/40 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5 text-red-300" />
                      {zh ? "批准并下发硬件 (Approve & Run)" : "Approve & Dispatch to UART"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
