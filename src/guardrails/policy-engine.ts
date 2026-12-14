// ============================================================================
// Declarative YAML + Jexl AST + AJV Policy-as-Code Hardware Semantic Firewall
// Replaces hardcoded if/else rules with hot-reloadable YAML policies!
// Combines: yaml (ISC) + jexl (MIT) + ajv (MIT) + mcp-safe-actions (MIT)
// ============================================================================

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import jexl from "jexl";
import { Ajv } from "ajv";
import { ApprovalStore, hashArgs } from "./token-store.js";
import { TamperEvidentAuditChain, type AuditChainRecord } from "./audit-chain.js";
import { inspectFirmwareBuffer, type FirmwareReport } from "../serial/firmware-inspector.js";
import { decodeHardwareCommand, type DecodedHardwareCommand } from "../serial/protocol-decoder.js";
import { virtualHardwareBus, type VirtualHardwareBus, type HardwareTelemetrySnapshot } from "../simulator/virtual-boards.js";

export type PolicyDecisionType = "ALLOW" | "REQUIRE_APPROVAL" | "DENY";

export interface HardwareContextPin {
  port: string;
  temperatureC: number;
  voltageV: number;
  pressurePsi: number;
  relayOn: boolean;
  gpioWriteProtect: boolean;
  estopLatched: boolean;
}

export interface PolicyVerdict {
  decision: PolicyDecisionType;
  ruleId: string;
  severity: "safe" | "warning" | "destructive" | "critical";
  summary: string;
  details: string[];
  decodedCommand?: DecodedHardwareCommand;
  firmwareReport?: FirmwareReport;
}

export interface PendingApprovalRequest {
  id: string;
  port: string;
  tool: string;
  commandPreview: string;
  args: Record<string, unknown>;
  argsHash: string;
  ruleId: string;
  severity: PolicyVerdict["severity"];
  summary: string;
  details: string[];
  pinnedContext: HardwareContextPin;
  approvalToken: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "approved" | "denied" | "expired" | "toctou_aborted";
  resolvedAt?: number;
  operatorNote?: string;
}

export interface DeclarativeYamlRule {
  id: string;
  category: string;
  title: string;
  enabled: boolean;
  action: PolicyDecisionType;
  severity: "warning" | "destructive" | "critical";
  when: string; // Jexl expression!
  description: string;
}

export interface DeclarativePolicyConfig {
  version: string;
  profile: string;
  circuitBreaker: {
    enabled: boolean;
    maxWritesInWindow: number;
    windowMs: number;
    cooldownMs: number;
  };
  toctouPin: {
    maxTempRiseC: number;
    abortOnGpioLock: boolean;
    abortOnEstop: boolean;
  };
  rules: DeclarativeYamlRule[];
}

export interface PolicyRuleMeta {
  id: string;
  category: string;
  title: string;
  action: string;
  when: string;
  description: string;
  enabled: boolean;
}

const ajv = new Ajv({ allErrors: true });
const POLICY_JSON_SCHEMA = {
  type: "object",
  required: ["version", "rules"],
  properties: {
    version: { type: "string" },
    profile: { type: "string" },
    circuitBreaker: {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        maxWritesInWindow: { type: "number", minimum: 1 },
        windowMs: { type: "number", minimum: 500 },
        cooldownMs: { type: "number", minimum: 1000 },
      },
    },
    toctouPin: {
      type: "object",
      properties: {
        maxTempRiseC: { type: "number", minimum: 0.5 },
        abortOnGpioLock: { type: "boolean" },
        abortOnEstop: { type: "boolean" },
      },
    },
    rules: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "title", "action", "when"],
        properties: {
          id: { type: "string", minLength: 2 },
          category: { type: "string" },
          title: { type: "string", minLength: 2 },
          enabled: { type: "boolean" },
          action: { enum: ["ALLOW", "REQUIRE_APPROVAL", "DENY"] },
          severity: { enum: ["warning", "destructive", "critical"] },
          when: { type: "string", minLength: 1 },
          description: { type: "string" },
        },
      },
    },
  },
};
const validatePolicySchema = ajv.compile(POLICY_JSON_SCHEMA);

interface WaiterCallbacks {
  resolve: (decision: { approved: boolean; reason: string }) => void;
  timer: NodeJS.Timeout;
}

export class HardwarePolicyEngine {
  readonly audit: TamperEvidentAuditChain;
  readonly tokenStore: ApprovalStore;
  private readonly hwBus: VirtualHardwareBus;
  private readonly queueFile: string;
  private readonly policyYamlPath: string;
  private rawYamlText = "";
  private config!: DeclarativePolicyConfig;

  private requests = new Map<string, PendingApprovalRequest>();
  private waiters = new Map<string, WaiterCallbacks>();
  private writeTimestampsByPort = new Map<string, number[]>();
  private breakerUntilByPort = new Map<string, number>();
  private changeListeners = new Set<(event: string, data: unknown) => void>();

  constructor(
    dataDir = path.resolve(process.cwd(), "data"),
    opts: { hwBus?: VirtualHardwareBus; defaultPolicyFile?: string } = {}
  ) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.hwBus = opts.hwBus ?? virtualHardwareBus;
    this.audit = new TamperEvidentAuditChain(dataDir);
    this.tokenStore = new ApprovalStore({ ttlMs: 5 * 60_000 });
    this.queueFile = path.join(dataDir, "pending-approvals.json");
    this.policyYamlPath = path.join(dataDir, "hardware-guardrails.yaml");

    const seedPath = opts.defaultPolicyFile ?? path.resolve(process.cwd(), "policies/hardware-guardrails.yaml");
    if (!fs.existsSync(this.policyYamlPath) && fs.existsSync(seedPath)) {
      fs.copyFileSync(seedPath, this.policyYamlPath);
    }
    this.loadYamlPolicy();
    this.loadPersistedQueue();
  }

  private loadYamlPolicy(): void {
    if (fs.existsSync(this.policyYamlPath)) {
      const txt = fs.readFileSync(this.policyYamlPath, "utf-8");
      const res = this.parseAndValidateYaml(txt);
      if (res.ok) {
        this.rawYamlText = txt;
        this.config = res.config;
        return;
      }
    }
    // Fallback minimal declarative config if file missing
    const fallbackYaml = YAML.stringify({
      version: "1.0",
      profile: "default",
      circuitBreaker: { enabled: true, maxWritesInWindow: 6, windowMs: 5000, cooldownMs: 12000 },
      toctouPin: { maxTempRiseC: 8.0, abortOnGpioLock: true, abortOnEstop: true },
      rules: [
        {
          id: "PHYSICAL_GPIO_WRITE_PROTECT",
          category: "Hardware Pin",
          title: "Physical GPIO Write-Protect Lock",
          enabled: true,
          action: "DENY",
          severity: "critical",
          when: "cmd.isMutating && hw.gpioWriteProtect",
          description: "Blocks writes when GPIO WP switch is locked.",
        },
        {
          id: "POWER_RELAY_AND_PLC_COIL_GATE",
          category: "Electrical",
          title: "Main Power Relay / Coil Cutoff Gate",
          enabled: true,
          action: "REQUIRE_APPROVAL",
          severity: "destructive",
          when: "cmd.relay == 0",
          description: "Pauses main power cutoff for human confirmation.",
        },
      ],
    });
    this.rawYamlText = fallbackYaml;
    this.config = YAML.parse(fallbackYaml) as DeclarativePolicyConfig;
  }

  parseAndValidateYaml(yamlText: string): { ok: true; config: DeclarativePolicyConfig } | { ok: false; errors: string[] } {
    try {
      const parsed = YAML.parse(yamlText);
      if (!validatePolicySchema(parsed)) {
        const errs = (validatePolicySchema.errors ?? []).map((e) => `${e.instancePath || "/"}: ${e.message}`);
        return { ok: false, errors: errs };
      }
      const cfg = parsed as unknown as DeclarativePolicyConfig;
      cfg.circuitBreaker = {
        enabled: cfg.circuitBreaker?.enabled ?? true,
        maxWritesInWindow: cfg.circuitBreaker?.maxWritesInWindow ?? 6,
        windowMs: cfg.circuitBreaker?.windowMs ?? 5000,
        cooldownMs: cfg.circuitBreaker?.cooldownMs ?? 12000,
      };
      cfg.toctouPin = {
        maxTempRiseC: cfg.toctouPin?.maxTempRiseC ?? 8.0,
        abortOnGpioLock: cfg.toctouPin?.abortOnGpioLock ?? true,
        abortOnEstop: cfg.toctouPin?.abortOnEstop ?? true,
      };
      // Compile every Jexl expression once to catch syntax errors before saving!
      for (const r of cfg.rules) {
        r.enabled = r.enabled !== false;
        r.category = r.category || "Custom Policy";
        r.severity = r.severity || "destructive";
        r.description = r.description || r.when;
        jexl.compile(r.when);
      }
      return { ok: true, config: cfg };
    } catch (err) {
      return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
    }
  }

  getPolicyYaml(): string {
    return this.rawYamlText;
  }

  updatePolicyYaml(newYamlText: string): { ok: true; rules: PolicyRuleMeta[] } | { ok: false; errors: string[] } {
    const validated = this.parseAndValidateYaml(newYamlText);
    if (!validated.ok) return validated;
    this.rawYamlText = newYamlText;
    this.config = validated.config;
    fs.writeFileSync(this.policyYamlPath, newYamlText, "utf-8");
    this.emit("policies:updated", this.getRules());
    return { ok: true, rules: this.getRules() };
  }

  onEvent(fn: (event: string, data: unknown) => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  private emit(event: string, data: unknown): void {
    for (const fn of this.changeListeners) {
      try { fn(event, data); } catch { /* ignore */ }
    }
  }

  private loadPersistedQueue(): void {
    if (!fs.existsSync(this.queueFile)) return;
    try {
      const items = JSON.parse(fs.readFileSync(this.queueFile, "utf-8")) as PendingApprovalRequest[];
      const now = Date.now();
      for (const item of items) {
        if (item.status === "pending" && item.expiresAt <= now) item.status = "expired";
        this.requests.set(item.id, item);
      }
    } catch { /* ignore */ }
  }

  private persistQueue(): void {
    try {
      const recent = [...this.requests.values()].slice(-80);
      fs.writeFileSync(this.queueFile, JSON.stringify(recent, null, 2), "utf-8");
    } catch { /* ignore */ }
  }

  getRules(): PolicyRuleMeta[] {
    const builtInBootloaderRules: PolicyRuleMeta[] = [
      {
        id: "FIRMWARE_CHECKSUM_PREFLIGHT",
        category: "Bootloader & Flash",
        title: "Intel HEX / Motorola SREC Checksum Gate",
        action: "DENY",
        when: "cmd.protocol == 'xmodem' && !firmware.valid",
        description: "Pre-parses firmware records before UART/XMODEM transfer; blocks corrupted checksums.",
        enabled: true,
      },
      {
        id: "BOOTLOADER_XMODEM_HITL",
        category: "Bootloader & Flash",
        title: "Bootloader Firmware Flash Approval",
        action: "REQUIRE_APPROVAL",
        when: "cmd.protocol == 'xmodem' && firmware.valid",
        description: "Suspends XMODEM / raw binary firmware writes until an operator verifies memory segments & entry address.",
        enabled: true,
      },
    ];
    const yamlRules: PolicyRuleMeta[] = this.config.rules.map((r) => ({
      id: r.id,
      category: r.category,
      title: r.title,
      action: r.action,
      when: r.when,
      description: r.description,
      enabled: r.enabled,
    }));
    return [...yamlRules, ...builtInBootloaderRules];
  }

  setRuleEnabled(ruleId: string, enabled: boolean): PolicyRuleMeta[] {
    const target = this.config.rules.find((r) => r.id === ruleId);
    if (target) {
      target.enabled = enabled;
      this.rawYamlText = YAML.stringify(this.config);
      fs.writeFileSync(this.policyYamlPath, this.rawYamlText, "utf-8");
      this.emit("policies:updated", this.getRules());
    }
    return this.getRules();
  }

  getCircuitBreakerStatus(): Record<string, { tripped: boolean; remainingMs: number }> {
    const now = Date.now();
    const out: Record<string, { tripped: boolean; remainingMs: number }> = {};
    for (const [port, until] of this.breakerUntilByPort.entries()) {
      if (until > now) out[port] = { tripped: true, remainingMs: until - now };
    }
    return out;
  }

  resetCircuitBreaker(port?: string): void {
    if (port) {
      this.breakerUntilByPort.delete(port);
      this.writeTimestampsByPort.delete(port);
    } else {
      this.breakerUntilByPort.clear();
      this.writeTimestampsByPort.clear();
    }
    this.emit("breaker:updated", this.getCircuitBreakerStatus());
  }

  captureContextPin(port: string): HardwareContextPin {
    const snap: HardwareTelemetrySnapshot | undefined = this.hwBus.getBoard(port)?.getSnapshot();
    if (snap) {
      return {
        port,
        temperatureC: snap.temperatureC,
        voltageV: snap.voltageV,
        pressurePsi: snap.pressurePsi,
        relayOn: snap.relayOn,
        gpioWriteProtect: snap.gpioWriteProtect,
        estopLatched: snap.estopLatched,
      };
    }
    return {
      port,
      temperatureC: 25.0,
      voltageV: 5.0,
      pressurePsi: 14.7,
      relayOn: true,
      gpioWriteProtect: false,
      estopLatched: false,
    };
  }

  /** Dry-run evaluator for Policy-as-Code Studio testing without mutating rate-limit counters */
  async dryRunEvaluate(port: string, rawCommand: string, customYaml?: string): Promise<PolicyVerdict> {
    let rulesToRun = this.config.rules;
    if (customYaml) {
      const parsed = this.parseAndValidateYaml(customYaml);
      if (!parsed.ok) {
        return {
          decision: "DENY",
          ruleId: "YAML_SCHEMA_INVALID",
          severity: "critical",
          summary: `Invalid Policy YAML: ${parsed.errors.join("; ")}`,
          details: parsed.errors,
        };
      }
      rulesToRun = parsed.config.rules;
    }
    const hw = this.captureContextPin(port);
    const cmd = decodeHardwareCommand(rawCommand, "serial_send");

    for (const rule of rulesToRun) {
      if (!rule.enabled) continue;
      const matched = Boolean(await jexl.eval(rule.when, { cmd, hw, port }));
      if (matched) {
        return {
          decision: rule.action,
          ruleId: rule.id,
          severity: rule.severity,
          summary: `${rule.title} matched on ${port} ("${rawCommand}")`,
          details: [`Jexl Expression: ${rule.when}`, rule.description],
          decodedCommand: cmd,
        };
      }
    }
    return {
      decision: "ALLOW",
      ruleId: "SAFE_ENVELOPE_PASS",
      severity: "safe",
      summary: `Allowed (${cmd.protocol}): "${rawCommand}"`,
      details: [],
      decodedCommand: cmd,
    };
  }

  /** Live asynchronous Policy-as-Code evaluation using Jexl AST + Firmware Inspector */
  async evaluateMutation(input: {
    port: string;
    tool: string;
    commandText?: string;
    firmwareBuffer?: Buffer;
    firmwareName?: string;
  }): Promise<PolicyVerdict> {
    const { port, tool } = input;
    const hw = this.captureContextPin(port);
    const cmd = decodeHardwareCommand(input.commandText ?? "", tool);
    const now = Date.now();
    const cbCfg = this.config.circuitBreaker;

    // 1. Active circuit breaker check
    const breakerUntil = this.breakerUntilByPort.get(port) ?? 0;
    if (cbCfg.enabled && breakerUntil > now) {
      const rem = ((breakerUntil - now) / 1000).toFixed(1);
      return {
        decision: "DENY",
        ruleId: "WRITE_STORM_CIRCUIT_BREAKER",
        severity: "critical",
        summary: `Bus Circuit Breaker OPEN on ${port} (${rem}s cooldown remaining)`,
        details: ["Runaway write loop detected earlier. Wait for cooldown or reset breaker in Control Plane."],
        decodedCommand: cmd,
      };
    }

    // 2. Sliding-window rate limit for mutating commands
    if (cbCfg.enabled && cmd.isMutating) {
      const recent = (this.writeTimestampsByPort.get(port) ?? []).filter((t) => now - t < cbCfg.windowMs);
      recent.push(now);
      this.writeTimestampsByPort.set(port, recent);
      if (recent.length > cbCfg.maxWritesInWindow) {
        this.breakerUntilByPort.set(port, now + cbCfg.cooldownMs);
        this.emit("breaker:updated", this.getCircuitBreakerStatus());
        return {
          decision: "DENY",
          ruleId: "WRITE_STORM_CIRCUIT_BREAKER",
          severity: "critical",
          summary: `Write-Storm Circuit Breaker tripped on ${port} (>${cbCfg.maxWritesInWindow} writes in ${cbCfg.windowMs / 1000}s)`,
          details: [
            `Observed ${recent.length} mutating calls within ${cbCfg.windowMs}ms window.`,
            `Serial bus locked for ${cbCfg.cooldownMs / 1000}s to protect Flash/EEPROM & relays.`,
          ],
          decodedCommand: cmd,
        };
      }
    }

    // 3. Evaluate declarative YAML + Jexl rules in priority order!
    for (const rule of this.config.rules) {
      if (!rule.enabled) continue;
      let matched = false;
      try {
        matched = Boolean(await jexl.eval(rule.when, { cmd, hw, port, tool }));
      } catch {
        // Fail-closed on broken expression
        matched = true;
      }
      if (matched) {
        return {
          decision: rule.action,
          ruleId: rule.id,
          severity: rule.severity,
          summary: `${rule.title} [${cmd.protocol.toUpperCase()}] on ${port}`,
          details: [
            `Matched Rule Expression: ${rule.when}`,
            `Live Telemetry: Temp=${hw.temperatureC}°C, Bus=${hw.voltageV}V, PSI=${hw.pressurePsi}, WP=${hw.gpioWriteProtect ? "LOCKED" : "OPEN"}`,
            rule.description,
          ],
          decodedCommand: cmd,
        };
      }
    }

    // 4. Bootloader Firmware / XMODEM Pre-Flight Inspection
    if (tool === "serial_xmodem_send" || tool === "serial_send_file" || input.firmwareBuffer) {
      const buf = input.firmwareBuffer ?? Buffer.alloc(0);
      const report = inspectFirmwareBuffer(buf, input.firmwareName);
      if (!report.valid) {
        return {
          decision: "DENY",
          ruleId: "FIRMWARE_CHECKSUM_PREFLIGHT",
          severity: "critical",
          summary: `Corrupted ${report.kind.toUpperCase()} firmware image rejected before UART transfer`,
          details: report.errors.slice(0, 5),
          decodedCommand: cmd,
          firmwareReport: report,
        };
      }
      const rangeText = report.ranges.length
        ? report.ranges.map((r) => `0x${r.start.toString(16).toUpperCase()}..0x${r.end.toString(16).toUpperCase()}`).join(", ")
        : "raw stream";
      return {
        decision: "REQUIRE_APPROVAL",
        ruleId: "BOOTLOADER_XMODEM_HITL",
        severity: "destructive",
        summary: `Flash ${report.kind.toUpperCase()} firmware (${report.size} B) to ${port}`,
        details: [
          `Format: ${report.kind.toUpperCase()} | Data Bytes: ${report.bytes ?? report.size} | Checksum: PASS`,
          `Entry Point: ${report.entryHex ?? "Bootloader Default"} | Segments: ${rangeText}`,
          ...report.warnings,
        ],
        decodedCommand: cmd,
        firmwareReport: report,
      };
    }

    return {
      decision: "ALLOW",
      ruleId: "SAFE_ENVELOPE_PASS",
      severity: "safe",
      summary: `Within YAML safety envelope [${cmd.protocol}] (${input.commandText || tool})`,
      details: [],
      decodedCommand: cmd,
    };
  }

  verifyToctouPin(pinned: HardwareContextPin): { ok: true } | { ok: false; reason: string } {
    const live = this.captureContextPin(pinned.port);
    const pinCfg = this.config.toctouPin;
    if (pinCfg.abortOnGpioLock && live.gpioWriteProtect) {
      return { ok: false, reason: "TOCTOU Abort: Physical GPIO Write-Protect switch was locked while waiting for approval." };
    }
    if (pinCfg.abortOnEstop && !pinned.estopLatched && live.estopLatched) {
      return { ok: false, reason: "TOCTOU Abort: Physical Emergency Stop was latched while waiting for approval." };
    }
    if (live.temperatureC - pinned.temperatureC > pinCfg.maxTempRiseC) {
      return {
        ok: false,
        reason: `TOCTOU Abort: Temperature surged from ${pinned.temperatureC}°C to ${live.temperatureC}°C (+${(live.temperatureC - pinned.temperatureC).toFixed(1)}°C > ${pinCfg.maxTempRiseC}°C limit) while waiting.`,
      };
    }
    return { ok: true };
  }

  async gateAndExecute<T>(opts: {
    port: string;
    tool: string;
    commandPreview: string;
    args: Record<string, unknown>;
    commandText?: string;
    firmwareBuffer?: Buffer;
    firmwareName?: string;
    approvalToken?: string;
    waitForHumanMs?: number;
    execute: () => Promise<T>;
  }): Promise<
    | { status: "executed"; result: T; auditRecord: AuditChainRecord }
    | { status: "blocked"; verdict: PolicyVerdict; auditRecord: AuditChainRecord }
    | { status: "pending_token"; request: PendingApprovalRequest; auditRecord: AuditChainRecord }
  > {
    const t0 = Date.now();
    const pinned = this.captureContextPin(opts.port);
    const pinHash = hashArgs({ gpioWriteProtect: pinned.gpioWriteProtect, estopLatched: pinned.estopLatched });

    if (opts.approvalToken) {
      const cleanArgs = { ...opts.args };
      delete cleanArgs.approvalToken;
      const consumed = this.tokenStore.consume(opts.approvalToken, opts.tool, cleanArgs, pinHash);
      if (!consumed.ok) {
        const rec = this.audit.append({
          port: opts.port,
          tool: opts.tool,
          commandPreview: opts.commandPreview,
          args: cleanArgs,
          contextPin: pinned,
          verdict: consumed.reason === "context" ? "TOCTOU_ABORT" : "DENIED_POLICY",
          ruleId: "TOKEN_VERIFICATION_FAILED",
          reason: `Single-use approval token rejected: ${consumed.reason}`,
          latencyMs: Date.now() - t0,
        });
        this.emit("audit:appended", rec);
        return {
          status: "blocked",
          verdict: {
            decision: "DENY",
            ruleId: "TOKEN_VERIFICATION_FAILED",
            severity: "critical",
            summary: `Approval token invalid (${consumed.reason})`,
            details: ["Tokens are single-use, bound to exact SHA-256 arguments and hardware lock state."],
          },
          auditRecord: rec,
        };
      }
      const res = await opts.execute();
      const rec = this.audit.append({
        port: opts.port,
        tool: opts.tool,
        commandPreview: opts.commandPreview,
        args: cleanArgs,
        contextPin: pinned,
        verdict: "APPROVED_EXEC",
        ruleId: "SINGLE_USE_TOKEN_VERIFIED",
        reason: "Executed with verified single-use cryptographic token",
        latencyMs: Date.now() - t0,
      });
      this.emit("audit:appended", rec);
      return { status: "executed", result: res, auditRecord: rec };
    }

    const verdict = await this.evaluateMutation({
      port: opts.port,
      tool: opts.tool,
      commandText: opts.commandText,
      firmwareBuffer: opts.firmwareBuffer,
      firmwareName: opts.firmwareName,
    });

    if (verdict.decision === "ALLOW") {
      const res = await opts.execute();
      const rec = this.audit.append({
        port: opts.port,
        tool: opts.tool,
        commandPreview: opts.commandPreview,
        args: opts.args,
        contextPin: pinned,
        verdict: "ALLOW",
        ruleId: verdict.ruleId,
        reason: verdict.summary,
        latencyMs: Date.now() - t0,
      });
      this.emit("audit:appended", rec);
      return { status: "executed", result: res, auditRecord: rec };
    }

    if (verdict.decision === "DENY") {
      const auditVerdict =
        verdict.ruleId === "WRITE_STORM_CIRCUIT_BREAKER"
          ? "CIRCUIT_BREAKER"
          : verdict.ruleId === "PHYSICAL_GPIO_WRITE_PROTECT"
            ? "HW_LOCK_REJECT"
            : "DENIED_POLICY";
      const rec = this.audit.append({
        port: opts.port,
        tool: opts.tool,
        commandPreview: opts.commandPreview,
        args: opts.args,
        contextPin: pinned,
        verdict: auditVerdict,
        ruleId: verdict.ruleId,
        reason: verdict.summary,
        latencyMs: Date.now() - t0,
      });
      this.emit("audit:appended", rec);
      return { status: "blocked", verdict, auditRecord: rec };
    }

    const cleanArgs = { ...opts.args };
    delete cleanArgs.approvalToken;
    const issued = this.tokenStore.issue(opts.tool, cleanArgs, pinHash);
    const waitMs = opts.waitForHumanMs ?? 90_000;
    const reqId = `hitl_${crypto.randomUUID().slice(0, 8)}`;
    const pendingReq: PendingApprovalRequest = {
      id: reqId,
      port: opts.port,
      tool: opts.tool,
      commandPreview: opts.commandPreview,
      args: cleanArgs,
      argsHash: hashArgs(cleanArgs).slice(0, 16),
      ruleId: verdict.ruleId,
      severity: verdict.severity,
      summary: verdict.summary,
      details: verdict.details,
      pinnedContext: pinned,
      approvalToken: issued.token,
      createdAt: Date.now(),
      expiresAt: Date.now() + Math.max(waitMs, 60_000),
      status: "pending",
    };

    this.requests.set(reqId, pendingReq);
    this.persistQueue();

    const holdAudit = this.audit.append({
      port: opts.port,
      tool: opts.tool,
      commandPreview: opts.commandPreview,
      args: cleanArgs,
      contextPin: pinned,
      verdict: "HOLD_HITL",
      ruleId: verdict.ruleId,
      reason: `Paused for human decision (${reqId}): ${verdict.summary}`,
      latencyMs: Date.now() - t0,
    });
    this.emit("approval:created", pendingReq);
    this.emit("audit:appended", holdAudit);

    if (waitMs <= 0) {
      return { status: "pending_token", request: pendingReq, auditRecord: holdAudit };
    }

    const humanDecision = await new Promise<{ approved: boolean; reason: string }>((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(reqId);
        const r = this.requests.get(reqId);
        if (r && r.status === "pending") {
          r.status = "expired";
          r.resolvedAt = Date.now();
          this.persistQueue();
          this.emit("approval:updated", r);
        }
        resolve({ approved: false, reason: `Approval deadline (${Math.round(waitMs / 1000)}s) expired — fail-closed.` });
      }, waitMs);
      this.waiters.set(reqId, { resolve, timer });
    });

    if (!humanDecision.approved) {
      const isTimeout = humanDecision.reason.includes("deadline");
      const denyRec = this.audit.append({
        port: opts.port,
        tool: opts.tool,
        commandPreview: opts.commandPreview,
        args: cleanArgs,
        contextPin: pinned,
        verdict: isTimeout ? "TIMEOUT_EXPIRED" : "DENIED_HUMAN",
        ruleId: verdict.ruleId,
        reason: humanDecision.reason,
        latencyMs: Date.now() - t0,
      });
      this.emit("audit:appended", denyRec);
      return {
        status: "blocked",
        verdict: { ...verdict, decision: "DENY", summary: humanDecision.reason },
        auditRecord: denyRec,
      };
    }

    const toctou = this.verifyToctouPin(pinned);
    if (!toctou.ok) {
      pendingReq.status = "toctou_aborted";
      pendingReq.resolvedAt = Date.now();
      this.persistQueue();
      this.emit("approval:updated", pendingReq);

      const abortRec = this.audit.append({
        port: opts.port,
        tool: opts.tool,
        commandPreview: opts.commandPreview,
        args: cleanArgs,
        contextPin: this.captureContextPin(opts.port),
        verdict: "TOCTOU_ABORT",
        ruleId: "TOCTOU_CONTEXT_PIN_DRIFT",
        reason: toctou.reason,
        latencyMs: Date.now() - t0,
      });
      this.emit("audit:appended", abortRec);
      return {
        status: "blocked",
        verdict: {
          decision: "DENY",
          ruleId: "TOCTOU_CONTEXT_PIN_DRIFT",
          severity: "critical",
          summary: toctou.reason,
          details: ["Hardware state drifted into an unsafe state while waiting for operator approval."],
        },
        auditRecord: abortRec,
      };
    }

    const execRes = await opts.execute();
    const execRec = this.audit.append({
      port: opts.port,
      tool: opts.tool,
      commandPreview: opts.commandPreview,
      args: cleanArgs,
      contextPin: this.captureContextPin(opts.port),
      verdict: "APPROVED_EXEC",
      ruleId: verdict.ruleId,
      reason: `Approved by human operator (${reqId})`,
      latencyMs: Date.now() - t0,
    });
    this.emit("audit:appended", execRec);
    return { status: "executed", result: execRes, auditRecord: execRec };
  }

  decide(id: string, approved: boolean, operatorNote?: string): PendingApprovalRequest | null {
    const req = this.requests.get(id);
    if (!req || req.status !== "pending") return null;

    req.status = approved ? "approved" : "denied";
    req.resolvedAt = Date.now();
    req.operatorNote = operatorNote;
    this.persistQueue();

    const waiter = this.waiters.get(id);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.waiters.delete(id);
      waiter.resolve({
        approved,
        reason: approved
          ? `Approved by operator${operatorNote ? `: ${operatorNote}` : ""}`
          : `Denied by operator${operatorNote ? `: ${operatorNote}` : " in SerialGuard Control Plane"}`,
      });
    } else {
      const rec = this.audit.append({
        port: req.port,
        tool: req.tool,
        commandPreview: req.commandPreview,
        args: req.args,
        contextPin: req.pinnedContext,
        verdict: approved ? "APPROVED_EXEC" : "DENIED_HUMAN",
        ruleId: req.ruleId,
        reason: approved ? `Token authorized (${req.id})` : `Denied (${req.id})`,
        latencyMs: Date.now() - req.createdAt,
      });
      this.emit("audit:appended", rec);
    }

    this.emit("approval:updated", req);
    return req;
  }

  /** Cryptographically signed out-of-band approval/denial callback (Feishu/DingTalk/Slack) */
  decideWithToken(
    id: string,
    token: string,
    approved: boolean,
    operatorNote?: string
  ): { ok: boolean; reason?: string; request?: PendingApprovalRequest } {
    const req = this.requests.get(id);
    if (!req) {
      return { ok: false, reason: "Approval request not found" };
    }
    if (req.status !== "pending") {
      return { ok: false, reason: `Approval request already ${req.status}`, request: req };
    }
    const expected = Buffer.from(req.approvalToken || "", "utf-8");
    const actual = Buffer.from(token || "", "utf-8");
    if (expected.length === 0 || expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return { ok: false, reason: "Invalid or forged cryptographic approval token" };
    }
    const updated = this.decide(id, approved, operatorNote ?? "Signed out-of-band callback");
    if (!updated) {
      return { ok: false, reason: "Failed to transition pending approval" };
    }
    return { ok: true, request: updated };
  }

  getPending(): PendingApprovalRequest[] {
    const now = Date.now();
    const list: PendingApprovalRequest[] = [];
    for (const r of this.requests.values()) {
      if (r.status === "pending") {
        if (r.expiresAt <= now) {
          r.status = "expired";
          continue;
        }
        list.push(r);
      }
    }
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  getAllApprovals(limit = 30): PendingApprovalRequest[] {
    return [...this.requests.values()].slice(-limit).reverse();
  }

  dispose(): void {
    for (const [, w] of this.waiters) {
      clearTimeout(w.timer);
      w.resolve({ approved: false, reason: "Sandbox closed" });
    }
    this.waiters.clear();
    this.changeListeners.clear();
  }
}
