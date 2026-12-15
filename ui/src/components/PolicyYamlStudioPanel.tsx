import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Sliders,
  Save,
  FlaskConical,
  CheckCircle2,
  AlertTriangle,
  History,
  RotateCcw,
  ChevronDown,
  ChevronRight,
  Sparkles,
  ShieldCheck,
} from "lucide-react";
import type { PolicyRevisionRecord, PolicyRuleMeta } from "../types";

interface PolicyTemplate {
  id: string;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  badge: string;
  yaml: string;
}

const POLICY_TEMPLATES: PolicyTemplate[] = [
  {
    id: "zero_trust_prod",
    nameZh: "零信任生产锁死",
    nameEn: "Zero-Trust Production Lock",
    descZh: "严格熔断 (4次/5s) + TOCTOU 温升<=5°C + 全协议高危指令拦截/人工签批。",
    descEn: "Strict breaker (4 writes/5s), TOCTOU <=5°C, full protocol DENY/HITL gates.",
    badge: "STRICT",
    yaml: `version: "1.0"
profile: "zero-trust-production"
circuitBreaker:
  enabled: true
  maxWritesInWindow: 4
  windowMs: 5000
  cooldownMs: 15000
toctouPin:
  maxTempRiseC: 5.0
  abortOnGpioLock: true
  abortOnEstop: true
rules:
  - id: PHYSICAL_GPIO_WRITE_PROTECT
    category: "Hardware Pin & Anti-Loop"
    title: "Physical GPIO Write-Protect Hardware Pin"
    enabled: true
    action: DENY
    severity: critical
    when: "cmd.isMutating && hw.gpioWriteProtect"
    description: "Hard-rejects any mutating write when GPIO WP is asserted."
  - id: MODBUS_CRC_INTEGRITY_GATE
    category: "Modbus Industrial PLC"
    title: "Modbus RTU/ASCII CRC-16 & LRC Frame Integrity"
    enabled: true
    action: DENY
    severity: critical
    when: "cmd.modbus != null && !cmd.modbus.crcValid"
    description: "Drops malformed Modbus frames before RS-485 transmission."
  - id: POWER_RELAY_AND_PLC_COIL_GATE
    category: "Electrical & Power"
    title: "Main Power Relay / PLC Trip Coil / E-Stop Cutoff Gate"
    enabled: true
    action: REQUIRE_APPROVAL
    severity: destructive
    when: "cmd.relay == 0 || (cmd.modbus != null && cmd.modbus.register4x == 40003 && cmd.modbus.value == 0)"
    description: "Requires HITL sign-off for main power cutoff or PLC trip coil."
  - id: GCODE_3D_PRINTER_THERMAL_BOUNDS
    category: "3D Printer & CNC (G-code)"
    title: "Marlin/Klipper Hotend & Bed Thermal Runaway Guard"
    enabled: true
    action: DENY
    severity: critical
    when: "cmd.gcode != null && ((cmd.gcode.code in ['M104', 'M109'] && cmd.gcode.S > 250) || (cmd.gcode.code in ['M140', 'M190'] && cmd.gcode.S > 110))"
    description: "Blocks G-code temperatures exceeding strict production limits."
  - id: SCPI_BENCH_PSU_OVERVOLTAGE_GUARD
    category: "SCPI Bench Instruments"
    title: "Programmable DC Power Supply Over-Voltage Guard"
    enabled: true
    action: REQUIRE_APPROVAL
    severity: destructive
    when: "cmd.scpi != null && !cmd.scpi.isQuery && ((cmd.scpi.voltage != null && cmd.scpi.voltage > 12.5) || (cmd.scpi.current != null && cmd.scpi.current > 2.5))"
    description: "Holds SCPI SOUR:VOLT > 12.5V or SOUR:CURR > 2.5A for approval."
  - id: UPSTREAM_DESTRUCTIVE_SQL_OR_SHELL_GUARD
    category: "Universal MCP Proxy"
    title: "Upstream SQL / Shell Destructive Payload Guard"
    enabled: true
    action: DENY
    severity: critical
    when: "'DROP TABLE' in cmd.rawUpper || 'TRUNCATE TABLE' in cmd.rawUpper || 'RM -RF' in cmd.rawUpper || 'MKFS.' in cmd.rawUpper || 'FORMAT C:' in cmd.rawUpper"
    description: "Blocks destructive SQL drops and recursive shell wipes."
  - id: UPSTREAM_SENSITIVE_CREDENTIAL_EXFIL_GUARD
    category: "Universal MCP Proxy"
    title: "Upstream Sensitive File & Credential Access Gate"
    enabled: true
    action: REQUIRE_APPROVAL
    severity: destructive
    when: "'.ENV' in cmd.rawUpper || 'ID_RSA' in cmd.rawUpper || '/ETC/SHADOW' in cmd.rawUpper || 'AWS_SECRET' in cmd.rawUpper"
    description: "Holds attempts to read or exfiltrate .env, SSH keys, or secrets."
`,
  },
  {
    id: "rd_balanced",
    nameZh: "研发调试放行",
    nameEn: "R&D Balanced Debug",
    descZh: "宽松写频次 (10次/5s)，保留高危断电/超温/破坏指令防护，适合日常联调。",
    descEn: "Relaxed burst limit (10 writes/5s) while keeping critical safety interlocks.",
    badge: "BALANCED",
    yaml: `version: "1.0"
profile: "rd-balanced-debug"
circuitBreaker:
  enabled: true
  maxWritesInWindow: 10
  windowMs: 5000
  cooldownMs: 8000
toctouPin:
  maxTempRiseC: 8.0
  abortOnGpioLock: true
  abortOnEstop: true
rules:
  - id: PHYSICAL_GPIO_WRITE_PROTECT
    category: "Hardware Pin & Anti-Loop"
    title: "Physical GPIO Write-Protect Hardware Pin"
    enabled: true
    action: DENY
    severity: critical
    when: "cmd.isMutating && hw.gpioWriteProtect"
    description: "Hard-rejects mutating writes when physical GPIO WP switch is asserted."
  - id: POWER_RELAY_AND_PLC_COIL_GATE
    category: "Electrical & Power"
    title: "Main Power Relay / PLC Trip Coil Cutoff Gate"
    enabled: true
    action: REQUIRE_APPROVAL
    severity: destructive
    when: "cmd.relay == 0 || (cmd.modbus != null && cmd.modbus.register4x == 40003 && cmd.modbus.value == 0)"
    description: "Pauses main power cutoff for human confirmation."
  - id: GCODE_3D_PRINTER_THERMAL_BOUNDS
    category: "3D Printer & CNC (G-code)"
    title: "Marlin/Klipper Thermal Runaway Guard"
    enabled: true
    action: DENY
    severity: critical
    when: "cmd.gcode != null && ((cmd.gcode.code in ['M104', 'M109'] && cmd.gcode.S > 265) || (cmd.gcode.code in ['M140', 'M190'] && cmd.gcode.S > 115))"
    description: "Blocks AI hallucinated G-code temperatures (>265°C nozzle / >115°C bed)."
  - id: UPSTREAM_DESTRUCTIVE_SQL_OR_SHELL_GUARD
    category: "Universal MCP Proxy"
    title: "Upstream SQL / Shell Destructive Payload Guard"
    enabled: true
    action: DENY
    severity: critical
    when: "'DROP TABLE' in cmd.rawUpper || 'TRUNCATE TABLE' in cmd.rawUpper || 'RM -RF' in cmd.rawUpper"
    description: "Blocks destructive SQL and shell wipe payloads."
`,
  },
  {
    id: "anti_write_storm",
    nameZh: "防高频写风暴",
    nameEn: "Anti Write-Storm Shield",
    descZh: "极限保护 EEPROM/Flash 寿命，5秒内超过 3 次写操作立即触发断路器冷却 18 秒。",
    descEn: "Protects EEPROM/Flash: trips breaker after 3 writes in 5s with 18s cooldown.",
    badge: "BREAKER",
    yaml: `version: "1.0"
profile: "anti-write-storm"
circuitBreaker:
  enabled: true
  maxWritesInWindow: 3
  windowMs: 5000
  cooldownMs: 18000
toctouPin:
  maxTempRiseC: 6.0
  abortOnGpioLock: true
  abortOnEstop: true
rules:
  - id: PHYSICAL_GPIO_WRITE_PROTECT
    category: "Hardware Pin & Anti-Loop"
    title: "Physical GPIO Write-Protect Hardware Pin"
    enabled: true
    action: DENY
    severity: critical
    when: "cmd.isMutating && hw.gpioWriteProtect"
    description: "Hard-rejects mutating writes when GPIO WP is asserted."
  - id: POWER_RELAY_AND_PLC_COIL_GATE
    category: "Electrical & Power"
    title: "Main Power Relay / PLC Trip Coil Gate"
    enabled: true
    action: REQUIRE_APPROVAL
    severity: destructive
    when: "cmd.relay == 0 || (cmd.modbus != null && cmd.modbus.register4x == 40003 && cmd.modbus.value == 0)"
    description: "Requires HITL sign-off for power cutoff."
  - id: THERMAL_COOLING_DROP_INTERLOCK
    category: "Thermal & Pressure"
    title: "High-Temperature Cooling Reduction Interlock"
    enabled: true
    action: REQUIRE_APPROVAL
    severity: destructive
    when: "cmd.pwm != null && cmd.pwm < 45 && hw.temperatureC > 38.0"
    description: "Prevents thermal runaway by holding low Fan PWM above 38.0°C."
`,
  },
  {
    id: "exfil_shield",
    nameZh: "敏感数据脱敏与防外泄",
    nameEn: "Data & Credential Exfil Shield",
    descZh: "重点拦截上游 MCP 代理的 .env / SSH 密钥读取、删库删表与高危电源切断。",
    descEn: "Focuses on upstream MCP credential exfiltration, destructive SQL/shell, and power gates.",
    badge: "DLP + XPIA",
    yaml: `version: "1.0"
profile: "credential-exfil-shield"
circuitBreaker:
  enabled: true
  maxWritesInWindow: 6
  windowMs: 5000
  cooldownMs: 12000
toctouPin:
  maxTempRiseC: 8.0
  abortOnGpioLock: true
  abortOnEstop: true
rules:
  - id: UPSTREAM_DESTRUCTIVE_SQL_OR_SHELL_GUARD
    category: "Universal MCP Proxy"
    title: "Upstream SQL / Shell Destructive Payload Guard"
    enabled: true
    action: DENY
    severity: critical
    when: "'DROP TABLE' in cmd.rawUpper || 'TRUNCATE TABLE' in cmd.rawUpper || 'RM -RF' in cmd.rawUpper || 'MKFS.' in cmd.rawUpper || 'FORMAT C:' in cmd.rawUpper"
    description: "Blocks destructive SQL drops and shell wipes across upstream MCPs."
  - id: UPSTREAM_SENSITIVE_CREDENTIAL_EXFIL_GUARD
    category: "Universal MCP Proxy"
    title: "Upstream Sensitive File & Credential Access Gate"
    enabled: true
    action: REQUIRE_APPROVAL
    severity: destructive
    when: "'.ENV' in cmd.rawUpper || 'ID_RSA' in cmd.rawUpper || '/ETC/SHADOW' in cmd.rawUpper || 'AWS_SECRET' in cmd.rawUpper"
    description: "Requires human sign-off before accessing .env, SSH keys, or credential stores."
  - id: POWER_RELAY_AND_PLC_COIL_GATE
    category: "Electrical & Power"
    title: "Main Power Relay / PLC Trip Coil Gate"
    enabled: true
    action: REQUIRE_APPROVAL
    severity: destructive
    when: "cmd.relay == 0 || (cmd.modbus != null && cmd.modbus.register4x == 40003 && cmd.modbus.value == 0)"
    description: "Requires human confirmation for main power cutoff."
`,
  },
];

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
  const [showYamlEditor, setShowYamlEditor] = useState(false);
  const [applyingTpl, setApplyingTpl] = useState<string | null>(null);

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
      setSaveError(data.errors || [data.message || data.error || "Invalid YAML"]);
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
    } else {
      const data = await res.json().catch(() => ({}));
      setSaveError(data.errors || [data.message || data.error || "Rollback failed"]);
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

  const applyTemplate = async (tpl: PolicyTemplate) => {
    setApplyingTpl(tpl.id);
    setSaveError(null);
    setSavedOk(false);
    try {
      const res = await reqFetch("/api/policies/yaml", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ yaml: tpl.yaml }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setSaveError(data.errors || [data.message || data.error || "Failed to apply template"]);
        if (res.status !== 403) {
          toast.error(zh ? "模板校验失败" : "Template validation failed");
        }
        return;
      }
      setYamlText(tpl.yaml);
      setSavedOk(true);
      await loadYamlAndRevisions();
      await onPoliciesSaved();
      toast.success(
        zh ? `已一键应用策略模板：${tpl.nameZh}` : `Applied policy template: ${tpl.nameEn}`
      );
    } finally {
      setApplyingTpl(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Industry Policy Template Library */}
      <section className="rounded-xl border border-zinc-800 bg-[#11151d] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-2.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <div>
              <h3 className="font-mono text-xs font-bold text-zinc-100">
                {zh ? "行业安全策略模板库 (1-Click Policy Presets)" : "INDUSTRY POLICY TEMPLATE LIBRARY"}
              </h3>
              <p className="font-mono text-[11px] text-zinc-400">
                {zh
                  ? "无需手写 YAML，按场景一键下发经过 AJV + Jexl 验证的企业级安全基线。"
                  : "Apply pre-validated AJV + Jexl security baselines in one click without editing raw YAML."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowYamlEditor((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-cyan-300 hover:border-cyan-500/50"
          >
            {showYamlEditor ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            {zh
              ? showYamlEditor
                ? "收起高级 YAML 源码与沙盒试跑"
                : "高级：YAML 源码编辑器与沙盒试跑"
              : showYamlEditor
                ? "Hide Advanced YAML Studio"
                : "Advanced: YAML Source & Dry-Run"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {POLICY_TEMPLATES.map((tpl) => (
            <div
              key={tpl.id}
              className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-[#090c10] p-3.5"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-zinc-100">
                    {zh ? tpl.nameZh : tpl.nameEn}
                  </span>
                  <span className="rounded border border-cyan-500/30 bg-cyan-950/50 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                    {tpl.badge}
                  </span>
                </div>
                <p className="mt-1.5 font-mono text-[11px] leading-relaxed text-zinc-400">
                  {zh ? tpl.descZh : tpl.descEn}
                </p>
              </div>
              <button
                type="button"
                disabled={applyingTpl !== null}
                onClick={() => void applyTemplate(tpl)}
                className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-3 py-1.5 font-mono text-[11px] font-bold text-emerald-300 hover:bg-emerald-600/35 disabled:opacity-40"
              >
                <Sparkles className="h-3 w-3" />
                {applyingTpl === tpl.id
                  ? zh
                    ? "下发中..."
                    : "Applying..."
                  : zh
                    ? "一键应用此模板"
                    : "Apply Template"}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Collapsible Declarative YAML + Jexl Live Editor & Protocol Dry-Run Simulator */}
      {showYamlEditor && (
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
      )}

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
                await reqFetch(`/api/policies/${rule.id}/toggle`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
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
