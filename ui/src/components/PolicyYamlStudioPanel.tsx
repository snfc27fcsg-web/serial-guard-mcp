import React, { useCallback, useEffect, useState } from "react";
import { Sliders, Save, FlaskConical, CheckCircle2, AlertTriangle, History, RotateCcw } from "lucide-react";
import type { PolicyRevisionRecord, PolicyRuleMeta } from "../types";

interface Props {
  activePort: string;
  sandboxId: string;
  rules: PolicyRuleMeta[];
  zh: boolean;
  apiFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  onPoliciesSaved: () => Promise<void>;
}

export function PolicyYamlStudioPanel({ activePort, sandboxId, rules, zh, apiFetch, onPoliciesSaved }: Props) {
  const [yamlText, setYamlText] = useState("");
  const [saveError, setSaveError] = useState<string[] | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const [revisions, setRevisions] = useState<PolicyRevisionRecord[]>([]);

  const [testCmd, setTestCmd] = useState("M104 S310");
  const [dryResult, setDryResult] = useState<Record<string, unknown> | null>(null);

  const reqFetch = useCallback(
    (url: string, init: RequestInit = {}) => {
      if (apiFetch) return apiFetch(url, init);
      const headers = new Headers(init.headers || {});
      headers.set("x-sandbox-session", sandboxId);
      return fetch(url, { ...init, headers });
    },
    [apiFetch, sandboxId]
  );

  const loadYamlAndRevisions = useCallback(async () => {
    const [yamlRes, revRes] = await Promise.all([
      reqFetch("/api/policies/yaml"),
      reqFetch("/api/policies/revisions"),
    ]);
    if (yamlRes.ok) {
      const data = await yamlRes.json();
      setYamlText(data.yaml || "");
    }
    if (revRes.ok) {
      const revData = await revRes.json();
      setRevisions(revData.revisions || []);
    }
  }, [reqFetch]);

  useEffect(() => {
    void loadYamlAndRevisions();
  }, [loadYamlAndRevisions]);

  const handleSaveYaml = async () => {
    setSaveError(null);
    setSavedOk(false);
    const res = await reqFetch("/api/policies/yaml", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ yaml: yamlText }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setSaveError(data.errors || ["Invalid YAML"]);
      return;
    }
    setSavedOk(true);
    await loadYamlAndRevisions();
    await onPoliciesSaved();
  };

  const handleRollback = async (revId: number) => {
    const res = await reqFetch(`/api/policies/revisions/${revId}/rollback`, { method: "POST" });
    if (res.ok) {
      setSavedOk(true);
      await loadYamlAndRevisions();
      await onPoliciesSaved();
    }
  };

  const runDryTest = async (cmdOverride?: string) => {
    const command = cmdOverride ?? testCmd;
    setTestCmd(command);
    const res = await reqFetch("/api/policies/dry-run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: activePort, command, yaml: yamlText }),
    });
    const data = await res.json();
    setDryResult(data.verdict);
  };

  const sampleTests = [
    { label: "3D Printer Overtemp (M104 S310)", cmd: "M104 S310" },
    { label: "SCPI PSU 18.5V (SOUR:VOLT 18.5)", cmd: "SOUR:VOLT 18.5" },
    { label: "Modbus RTU Bad CRC (01 06 00 02 00 00 FF FF)", cmd: "01 06 00 02 00 00 FF FF" },
    { label: "Modbus RTU Trip Coil (01 06 00 02 00 00 28 0A)", cmd: "01 06 00 02 00 00 28 0A" },
    { label: "Safe Cooling (SET PWM 160)", cmd: "SET PWM 160" },
  ];

  return (
    <div className="space-y-4">
      {/* Declarative YAML + Jexl Live Editor & Protocol Dry-Run Simulator */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="flex flex-col rounded-xl border border-zinc-800 bg-[#11151d] p-4 lg:col-span-7">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-cyan-400" />
              <span className="font-mono text-xs font-bold text-zinc-100">
                {zh
                  ? "Policy-as-Code 声明式硬件安全规则编辑器 (YAML + Jexl AST + AJV 校验)"
                  : "DECLARATIVE POLICY-AS-CODE EDITOR (YAML + JEXL AST + AJV SCHEMA)"}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleSaveYaml()}
              className="flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-600/20 px-3 py-1 font-mono text-xs font-bold text-emerald-300 hover:bg-emerald-600/35"
            >
              <Save className="h-3.5 w-3.5" />
              {zh ? "热加载保存 YAML" : "Validate & Hot-Reload"}
            </button>
          </div>

          <textarea
            value={yamlText}
            onChange={(e) => {
              setYamlText(e.target.value);
              setSavedOk(false);
            }}
            rows={18}
            className="w-full flex-1 rounded-lg border border-zinc-800 bg-[#090c10] p-3 font-mono text-xs leading-relaxed text-cyan-200 focus:border-cyan-500 focus:outline-none"
          />

          {saveError && (
            <div className="mt-2 rounded border border-red-500/50 bg-red-950/40 p-2 font-mono text-xs text-red-300">
              {saveError.map((err, i) => (
                <div key={i}>✗ {err}</div>
              ))}
            </div>
          )}
          {savedOk && (
            <div className="mt-2 flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-950/30 p-2 font-mono text-xs text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              {zh ? "AJV Schema 与 Jexl AST 语法编译通过，新策略已热生效！" : "AJV Schema & Jexl AST compiled — hot-reloaded!"}
            </div>
          )}
        </div>

        {/* Right: Multi-Protocol AST Decoder & Rule Dry-Run Tester */}
        <div className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-[#11151d] p-4 lg:col-span-5">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <FlaskConical className="h-4 w-4 text-amber-400" />
              <span className="font-mono text-xs font-bold text-zinc-100">
                {zh
                  ? "多协议帧解码与策略沙盒试跑 (UART / Modbus RTU / G-code / SCPI)"
                  : "MULTI-PROTOCOL DECODER & POLICY DRY-RUN"}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {sampleTests.map((t, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => void runDryTest(t.cmd)}
                  className="rounded border border-zinc-700/80 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-300 hover:border-amber-500/50 hover:text-amber-200"
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={testCmd}
                onChange={(e) => setTestCmd(e.target.value)}
                className="flex-1 rounded-lg border border-zinc-800 bg-[#090c10] px-3 py-1.5 font-mono text-xs text-zinc-100"
              />
              <button
                type="button"
                onClick={() => void runDryTest()}
                className="rounded-lg border border-amber-500/50 bg-amber-600/20 px-3 py-1.5 font-mono text-xs font-bold text-amber-300 hover:bg-amber-600/35"
              >
                {zh ? "解码试跑" : "Dry-Run"}
              </button>
            </div>

            {dryResult && (
              <pre className="max-h-[300px] overflow-auto rounded-lg border border-zinc-800 bg-[#090c10] p-3 font-mono text-[11px] text-emerald-200">
                {JSON.stringify(dryResult, null, 2)}
              </pre>
            )}
          </div>

          <div className="mt-3 rounded-lg border border-zinc-800 bg-[#0b0e14] p-2.5 font-mono text-[11px] text-zinc-400">
            <AlertTriangle className="mr-1 inline h-3.5 w-3.5 text-amber-400" />
            {zh
              ? "无需修改任何 TypeScript 源码：企业接入新设备（如激光切割机、程控电源、PLC）只需编写 YAML + Jexl 表达式即可下发安全策略。"
              : "Zero code changes required to onboard new industrial hardware protocols."}
          </div>

          {revisions.length > 0 && (
            <div className="mt-3 rounded-lg border border-zinc-800 bg-[#090c10] p-2.5 font-mono text-[11px]">
              <div className="mb-1.5 flex items-center gap-1.5 text-slate-300">
                <History className="h-3.5 w-3.5 text-cyan-400" />
                <span className="font-bold">{zh ? "策略版本历史与一键回滚" : "Policy Revisions & Rollback"}</span>
              </div>
              <div className="max-h-28 space-y-1 overflow-y-auto">
                {revisions.slice(0, 6).map((rev) => (
                  <div key={rev.id} className="flex items-center justify-between gap-2 rounded bg-zinc-900/70 px-2 py-1">
                    <span className="truncate text-zinc-300">
                      #{rev.id} · {rev.authorRole} · {rev.note}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleRollback(rev.id)}
                      className="flex shrink-0 items-center gap-1 rounded border border-cyan-500/40 bg-cyan-950/40 px-2 py-0.5 text-[10px] text-cyan-200 hover:bg-cyan-900/50"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      {zh ? "回滚" : "Rollback"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Active Compiled Rules Summary */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {rules.map((rule) => (
          <div key={rule.id} className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-[#11151d] p-3.5">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-bold text-zinc-100">{rule.title}</span>
                <span className="rounded border border-cyan-500/30 bg-cyan-950/50 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
                  {rule.action}
                </span>
              </div>
              <div className="font-mono text-[11px] text-amber-300/90">when: {rule.when}</div>
              <p className="text-xs text-zinc-400">{rule.description}</p>
            </div>
            <button
              type="button"
              onClick={async () => {
                await fetch(`/api/policies/${rule.id}/toggle`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json", "x-sandbox-session": sandboxId },
                  body: JSON.stringify({ enabled: !rule.enabled }),
                });
                await onPoliciesSaved();
              }}
              className={`shrink-0 rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold ${
                rule.enabled
                  ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-300"
                  : "border-zinc-700 bg-zinc-800 text-zinc-400"
              }`}
            >
              {rule.enabled ? "ACTIVE" : "OFF"}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
