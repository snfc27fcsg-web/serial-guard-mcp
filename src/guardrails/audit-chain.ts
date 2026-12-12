// ============================================================================
// Tamper-Evident SHA-256 Cryptographic Audit Hash-Chain Ledger
// Inspired by Aegis (MIT) & mcp-safe-actions (MIT)
// ============================================================================

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hashArgs } from "./token-store.js";

export type AuditVerdict =
  | "ALLOW"
  | "HOLD_HITL"
  | "APPROVED_EXEC"
  | "DENIED_HUMAN"
  | "DENIED_POLICY"
  | "CIRCUIT_BREAKER"
  | "TOCTOU_ABORT"
  | "HW_LOCK_REJECT"
  | "TIMEOUT_EXPIRED";

export interface AuditChainRecord {
  seq: number;
  id: string;
  timestamp: string;
  port: string;
  tool: string;
  commandPreview: string;
  argsHash: string;
  contextPinHash: string;
  verdict: AuditVerdict;
  ruleId: string;
  reason: string;
  latencyMs: number;
  estimatedTokens: number;
  prevHash: string;
  hash: string;
}

export interface ChainVerificationReport {
  valid: boolean;
  totalEntries: number;
  genesisHash: string;
  tipHash: string;
  verifiedAt: string;
  brokenAtSeq?: number;
  expectedHash?: string;
  actualHash?: string;
}

const GENESIS_HASH = "0000000000000000000000000000000000000000000000000000000000000000";

export function computeRecordHash(rec: Omit<AuditChainRecord, "hash">): string {
  const canonical = [
    rec.seq,
    rec.id,
    rec.timestamp,
    rec.port,
    rec.tool,
    rec.argsHash,
    rec.contextPinHash,
    rec.verdict,
    rec.ruleId,
    rec.prevHash,
  ].join("|");
  return crypto.createHash("sha256").update(canonical, "utf-8").digest("hex");
}

export class TamperEvidentAuditChain {
  private readonly filePath: string;
  private records: AuditChainRecord[] = [];
  private backupBeforeTamper: AuditChainRecord[] | null = null;

  constructor(dataDir = path.resolve(process.cwd(), "data")) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, "audit-chain.jsonl");
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.filePath)) {
      this.records = [];
      return;
    }
    try {
      const lines = fs
        .readFileSync(this.filePath, "utf-8")
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
      this.records = lines.map((l) => JSON.parse(l) as AuditChainRecord);
    } catch {
      this.records = [];
    }
  }

  private flushAllToDisk(): void {
    const content = this.records.map((r) => JSON.stringify(r)).join("\n") + (this.records.length ? "\n" : "");
    fs.writeFileSync(this.filePath, content, "utf-8");
  }

  append(input: {
    port: string;
    tool: string;
    commandPreview: string;
    args: unknown;
    contextPin?: unknown;
    verdict: AuditVerdict;
    ruleId: string;
    reason: string;
    latencyMs?: number;
  }): AuditChainRecord {
    const prevHash = this.records.length > 0 ? this.records[this.records.length - 1].hash : GENESIS_HASH;
    const seq = this.records.length + 1;
    const argsText = JSON.stringify(input.args ?? {});
    // Explicit estimated token count (4 chars/token heuristic for MCP tool payload + schema envelope)
    const estimatedTokens = Math.max(18, Math.ceil((argsText.length + input.reason.length + 120) / 4));

    const partial: Omit<AuditChainRecord, "hash"> = {
      seq,
      id: `aud_${crypto.randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
      port: input.port || "GLOBAL",
      tool: input.tool,
      commandPreview: input.commandPreview.slice(0, 180),
      argsHash: hashArgs(input.args ?? {}),
      contextPinHash: input.contextPin ? hashArgs(input.contextPin).slice(0, 16) : "none",
      verdict: input.verdict,
      ruleId: input.ruleId,
      reason: input.reason,
      latencyMs: Math.max(0, Math.round(input.latencyMs ?? 1)),
      estimatedTokens,
      prevHash,
    };

    const record: AuditChainRecord = {
      ...partial,
      hash: computeRecordHash(partial),
    };
    this.records.push(record);
    try {
      fs.appendFileSync(this.filePath, JSON.stringify(record) + "\n", "utf-8");
    } catch {
      /* non-fatal logging */
    }
    return record;
  }

  verifyIntegrity(): ChainVerificationReport {
    let expectedPrev = GENESIS_HASH;
    for (const rec of this.records) {
      if (rec.prevHash !== expectedPrev) {
        return {
          valid: false,
          totalEntries: this.records.length,
          genesisHash: GENESIS_HASH,
          tipHash: this.records[this.records.length - 1]?.hash ?? GENESIS_HASH,
          verifiedAt: new Date().toISOString(),
          brokenAtSeq: rec.seq,
          expectedHash: expectedPrev,
          actualHash: rec.prevHash,
        };
      }
      const { hash, ...rest } = rec;
      const recomputed = computeRecordHash(rest);
      if (recomputed !== hash) {
        return {
          valid: false,
          totalEntries: this.records.length,
          genesisHash: GENESIS_HASH,
          tipHash: this.records[this.records.length - 1]?.hash ?? GENESIS_HASH,
          verifiedAt: new Date().toISOString(),
          brokenAtSeq: rec.seq,
          expectedHash: recomputed,
          actualHash: hash,
        };
      }
      expectedPrev = hash;
    }

    return {
      valid: true,
      totalEntries: this.records.length,
      genesisHash: GENESIS_HASH,
      tipHash: expectedPrev,
      verifiedAt: new Date().toISOString(),
    };
  }

  /** Demo helper: mutate an existing record's verdict on disk without updating downstream SHA-256 chain */
  simulateTamper(): { tampered: boolean; targetSeq?: number } {
    if (this.records.length === 0) return { tampered: false };
    if (!this.backupBeforeTamper) {
      this.backupBeforeTamper = this.records.map((r) => ({ ...r }));
    }
    const idx = Math.max(0, this.records.length - 1);
    this.records[idx] = {
      ...this.records[idx],
      verdict: "ALLOW",
      reason: "[TAMPERED] Forged verdict injected directly into ledger",
    };
    this.flushAllToDisk();
    return { tampered: true, targetSeq: this.records[idx].seq };
  }

  restoreTamperedDemo(): boolean {
    if (!this.backupBeforeTamper) return false;
    this.records = this.backupBeforeTamper;
    this.backupBeforeTamper = null;
    this.flushAllToDisk();
    return true;
  }

  listRecent(limit = 60): AuditChainRecord[] {
    return this.records.slice(-limit).reverse();
  }

  getStats() {
    let totalEstimatedTokens = 0;
    let blockedOrHeld = 0;
    let allowed = 0;
    for (const r of this.records) {
      totalEstimatedTokens += r.estimatedTokens;
      if (r.verdict === "ALLOW" || r.verdict === "APPROVED_EXEC") allowed++;
      else blockedOrHeld++;
    }
    return {
      totalEvents: this.records.length,
      allowed,
      blockedOrHeld,
      totalEstimatedTokens,
      isTamperDemoActive: this.backupBeforeTamper !== null,
    };
  }
}
