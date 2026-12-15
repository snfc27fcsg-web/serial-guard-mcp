import React, { useState } from "react";
import { toast } from "sonner";
import { X, Zap, Copy, CheckCircle2, XCircle, ShieldCheck, KeyRound, Terminal } from "lucide-react";

interface Props {
  open: boolean;
  onClose: () => void;
  sandboxId: string;
  apiKey: string;
  zh: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
}

type ClientKind = "cursor" | "claude" | "windsurf" | "openai";

const CLIENTS: Array<{ id: ClientKind; name: string; hintZh: string; hintEn: string }> = [
  { id: "cursor", name: "Cursor IDE", hintZh: "配置文件: ~/.cursor/mcp.json", hintEn: "Config: ~/.cursor/mcp.json" },
  {
    id: "claude",
    name: "Claude Desktop",
    hintZh: "配置文件: claude_desktop_config.json",
    hintEn: "Config: claude_desktop_config.json",
  },
  { id: "windsurf", name: "Windsurf", hintZh: "配置文件: ~/.codeium/windsurf/mcp_config.json", hintEn: "Config: mcp_config.json" },
  {
    id: "openai",
    name: "OpenAI / Custom Agent",
    hintZh: "Streamable HTTP MCP Endpoint",
    hintEn: "Streamable HTTP MCP Endpoint",
  },
];

export function QuickConnectWizardModal({ open, onClose, sandboxId, apiKey, zh, apiFetch }: Props) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [client, setClient] = useState<ClientKind>("cursor");
  const [tokenInput, setTokenInput] = useState(apiKey);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    readyOk: boolean;
    authOk: boolean;
    role: string;
    authMode: string;
  } | null>(null);

  if (!open) return null;

  const headersObj: Record<string, string> = {
    "x-sandbox-session": sandboxId,
  };
  if (tokenInput.trim()) {
    headersObj["Authorization"] = `Bearer ${tokenInput.trim()}`;
  }

  const generatedConfig = JSON.stringify(
    {
      mcpServers: {
        "serialguard-gateway": {
          url: `${window.location.origin}/mcp`,
          headers: headersObj,
        },
      },
    },
    null,
    2
  );

  const handleCopy = () => {
    void navigator.clipboard.writeText(generatedConfig);
    toast.success(zh ? "已复制 MCP 客户端接入配置 (JSON)" : "Copied MCP Client JSON");
  };

  const runSelfTest = async () => {
    setTesting(true);
    try {
      const testHeaders: Record<string, string> = { "x-sandbox-session": sandboxId };
      if (tokenInput.trim()) {
        testHeaders["Authorization"] = `Bearer ${tokenInput.trim()}`;
      }
      const [readyRes, meRes] = await Promise.all([
        apiFetch("/health/ready"),
        fetch("/api/auth/whoami", { headers: testHeaders }),
      ]);
      const meData = meRes.ok ? await meRes.json() : null;
      setTestResult({
        readyOk: readyRes.ok,
        authOk: meRes.ok && Boolean(meData?.authenticated ?? true),
        role: meData?.role || (meRes.status === 401 ? "401 Unauthorized" : "unknown"),
        authMode: meData?.authMode || "none",
      });
      if (readyRes.ok && meRes.ok) {
        toast.success(zh ? "网关连通性与身份自检通过！" : "Gateway & Auth self-test passed!");
      } else {
        toast.warning(zh ? "自检发现异常，请检查 Token 或网关状态" : "Self-test reported an issue");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm font-mono text-xs">
      <div className="w-full max-w-2xl rounded-2xl border border-cyan-500/40 bg-[#0b1018] shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-cyan-400" />
            <span className="text-sm font-bold text-white">
              {zh ? "3 步快速接入向导 (Quick Connect Wizard)" : "3-Step Quick Connect Wizard"}
            </span>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Stepper Bar */}
        <div className="grid grid-cols-3 border-b border-slate-800 bg-[#080c14]">
          {[
            { num: 1 as const, label: zh ? "1. 选择 AI 客户端" : "1. Select Client" },
            { num: 2 as const, label: zh ? "2. 沙箱与 RBAC 令牌" : "2. Sandbox & Token" },
            { num: 3 as const, label: zh ? "3. 复制配置并自检" : "3. Copy & Self-Test" },
          ].map((s) => (
            <button
              key={s.num}
              type="button"
              onClick={() => setStep(s.num)}
              className={`border-b-2 px-3 py-2.5 text-center font-semibold transition ${
                step === s.num
                  ? "border-cyan-400 bg-cyan-950/20 text-cyan-300"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* Step Content */}
        <div className="space-y-4 p-5">
          {step === 1 && (
            <div className="space-y-3">
              <p className="text-slate-300">
                {zh
                  ? "选择你正在使用的 AI 编程或 Agent 客户端，我们将生成对应的 Streamable HTTP MCP 配置："
                  : "Choose your AI client to generate the Streamable HTTP MCP configuration:"}
              </p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {CLIENTS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setClient(c.id)}
                    className={`flex flex-col items-start gap-1 rounded-xl border p-3.5 text-left transition ${
                      client === c.id
                        ? "border-cyan-400 bg-cyan-950/30 text-cyan-200"
                        : "border-slate-800 bg-[#080c14] text-slate-300 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold">
                      <Terminal className="h-3.5 w-3.5 text-cyan-400" />
                      <span>{c.name}</span>
                    </div>
                    <span className="text-[11px] text-slate-400">{zh ? c.hintZh : c.hintEn}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-800 bg-[#080c14] p-3">
                <div className="text-[10px] text-slate-400">{zh ? "当前租户沙箱会话 (x-sandbox-session)" : "Sandbox Session"}</div>
                <div className="mt-1 font-bold text-cyan-300">{sandboxId}</div>
              </div>

              <div>
                <label className="mb-1 flex items-center gap-1.5 text-[11px] text-slate-300">
                  <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                  {zh ? "可选：Bearer Token / RBAC API Key (sgk_*)" : "Optional: Bearer Token / RBAC API Key (sgk_*)"}
                </label>
                <input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder={zh ? "留空则使用本地开发模式，或填入 sgk_..." : "Leave blank for local dev or paste sgk_..."}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-cyan-500 focus:outline-none"
                />
                <p className="mt-1.5 text-[11px] text-slate-400">
                  {zh
                    ? "RBAC 角色说明：observer（只读观测）/ agent_operator（受策略保护读写）/ ot_supervisor（高危签批与策略管理）。"
                    : "RBAC Roles: observer (read-only), agent_operator (policy-guarded), ot_supervisor (HITL & policy admin)."}
                </p>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-slate-300">
                  {zh
                    ? `将以下 JSON 粘贴到 ${CLIENTS.find((c) => c.id === client)?.name} 配置中：`
                    : `Paste into ${CLIENTS.find((c) => c.id === client)?.name}:`}
                </span>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="flex items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-600/20 px-3 py-1 font-bold text-cyan-200 hover:bg-cyan-600/35"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {zh ? "复制 JSON" : "Copy JSON"}
                </button>
              </div>

              <pre className="max-h-52 overflow-auto rounded-lg border border-slate-800 bg-[#070a10] p-3 text-[11px] text-emerald-200">
                {generatedConfig}
              </pre>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#080c14] p-3">
                <div className="flex items-center gap-2 text-slate-300">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  <span>{zh ? "验证网关就绪状态与身份鉴权" : "Verify Gateway Readiness & Auth"}</span>
                </div>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => void runSelfTest()}
                  className="rounded-lg border border-emerald-500/50 bg-emerald-600/25 px-3 py-1.5 font-bold text-emerald-200 hover:bg-emerald-600/40 disabled:opacity-40"
                >
                  {testing ? (zh ? "自检中..." : "Testing...") : zh ? "执行连通性自检" : "Run Self-Test"}
                </button>
              </div>

              {testResult && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="flex items-center gap-1.5 rounded border border-slate-800 bg-[#070a10] px-2.5 py-2">
                    {testResult.readyOk ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-red-400" />
                    )}
                    <span>/health/ready: {testResult.readyOk ? "OK" : "FAIL"}</span>
                  </div>
                  <div className="flex items-center gap-1.5 rounded border border-slate-800 bg-[#070a10] px-2.5 py-2">
                    {testResult.authOk ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-red-400" />
                    )}
                    <span>Auth: {testResult.role}</span>
                  </div>
                  <div className="flex items-center gap-1.5 rounded border border-slate-800 bg-[#070a10] px-2.5 py-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-cyan-400" />
                    <span>Mode: {testResult.authMode}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3">
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3) : s))}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          >
            {zh ? "上一步" : "Back"}
          </button>
          <div className="flex items-center gap-2">
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => ((s + 1) as 1 | 2 | 3))}
                className="rounded-lg border border-cyan-500/50 bg-cyan-600/25 px-4 py-1.5 font-bold text-cyan-200 hover:bg-cyan-600/40"
              >
                {zh ? "下一步" : "Next"}
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-emerald-500/50 bg-emerald-600/25 px-4 py-1.5 font-bold text-emerald-200 hover:bg-emerald-600/40"
              >
                {zh ? "完成" : "Done"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
