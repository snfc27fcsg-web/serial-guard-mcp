// ============================================================================
// LLM Real-Time Cost Circuit Breaker (ACID SQLite WAL Persisted)
// Enforces per-asset, per-session, and global USD token budgets. When any
// bucket overflows (or is locked to $0), automatically degrades live LLM turns
// to the zero-cost Deterministic Safety Planner — cannot be bypassed by .env keys!
// ============================================================================

import type { EnterpriseSqliteStore } from "./sqlite-store.js";

export interface CostBucket {
  id: string;
  scope: "global" | "asset" | "session";
  ref: string; // assetId / sessionId / "*" for global
  budgetUsd: number;
  spentUsd: number;
  tokenIn: number;
  tokenOut: number;
  breached: boolean;
  breachedAt: string | null;
}

export interface CostRecord {
  ts: string;
  bucketId: string;
  scope: CostBucket["scope"];
  ref: string;
  model: string;
  tokenIn: number;
  tokenOut: number;
  costUsd: number;
  autoDegraded: boolean;
}

// List price snapshot (USD per 1k tokens)
const MODEL_PRICING: Record<string, { in: number; out: number }> = {
  "deepseek-chat": { in: 0.00027, out: 0.0011 },
  "deepseek-reasoner": { in: 0.00055, out: 0.0022 },
  "gpt-4o-mini": { in: 0.00015, out: 0.0006 },
  "gpt-4o": { in: 0.0025, out: 0.01 },
  "qwen-plus": { in: 0.0004, out: 0.0012 },
};

export class LlmCostGuard {
  private buckets = new Map<string, CostBucket>();
  private records: CostRecord[] = [];
  private readonly maxRecords = 500;

  constructor(globalBudgetUsd = 5.0, private readonly store?: EnterpriseSqliteStore) {
    if (this.store) {
      for (const b of this.store.loadCostBuckets()) {
        this.buckets.set(b.id, b);
      }
      this.records = this.store.loadRecentCostRecords(50);
    }

    if (!this.buckets.has("global")) {
      const initialGlobal: CostBucket = {
        id: "global",
        scope: "global",
        ref: "*",
        budgetUsd: globalBudgetUsd,
        spentUsd: 0,
        tokenIn: 0,
        tokenOut: 0,
        breached: globalBudgetUsd <= 0,
        breachedAt: globalBudgetUsd <= 0 ? new Date().toISOString() : null,
      };
      this.buckets.set("global", initialGlobal);
      this.store?.saveCostBucket(initialGlobal);
    }
  }

  private persistBucket(b: CostBucket): void {
    const nowBreached = b.budgetUsd <= 0 || b.spentUsd > b.budgetUsd;
    if (nowBreached && !b.breached) {
      b.breached = true;
      b.breachedAt = new Date().toISOString();
    } else if (!nowBreached && b.breached) {
      b.breached = false;
      b.breachedAt = null;
    }
    this.store?.saveCostBucket(b);
  }

  upsertGlobalBudget(budgetUsd: number): void {
    const g = this.buckets.get("global")!;
    g.budgetUsd = Math.max(0, Number(budgetUsd));
    this.persistBucket(g);
  }

  upsertAssetBudget(assetId: string, budgetUsd: number): void {
    const id = `asset:${assetId}`;
    const clean = Math.max(0, Number(budgetUsd));
    let b = this.buckets.get(id);
    if (!b) {
      b = {
        id,
        scope: "asset",
        ref: assetId,
        budgetUsd: clean,
        spentUsd: 0,
        tokenIn: 0,
        tokenOut: 0,
        breached: false,
        breachedAt: null,
      };
      this.buckets.set(id, b);
    } else {
      b.budgetUsd = clean;
    }
    this.persistBucket(b);
  }

  upsertSessionBudget(sessionId: string, budgetUsd: number): void {
    const id = `session:${sessionId}`;
    const clean = Math.max(0, Number(budgetUsd));
    let b = this.buckets.get(id);
    if (!b) {
      b = {
        id,
        scope: "session",
        ref: sessionId,
        budgetUsd: clean,
        spentUsd: 0,
        tokenIn: 0,
        tokenOut: 0,
        breached: false,
        breachedAt: null,
      };
      this.buckets.set(id, b);
    } else {
      b.budgetUsd = clean;
    }
    this.persistBucket(b);
  }

  /** Called BEFORE issuing an LLM call; returns allowed=false if any matching budget bucket is breached. */
  canExecute(ctx: { assetId?: string; sessionId?: string }): {
    allowed: boolean;
    reason: string;
    degradedTo: string | null;
  } {
    for (const bucket of this.buckets.values()) {
      const tripped = bucket.breached || bucket.budgetUsd <= 0 || bucket.spentUsd > bucket.budgetUsd;
      if (!tripped) continue;

      if (bucket.scope === "global") {
        return {
          allowed: false,
          reason: `Global LLM budget ($${bucket.budgetUsd.toFixed(4)}) breached (spent $${bucket.spentUsd.toFixed(4)})`,
          degradedTo: "offline-react",
        };
      }
      if (bucket.scope === "asset" && bucket.ref === ctx.assetId) {
        return {
          allowed: false,
          reason: `Asset ${bucket.ref} budget ($${bucket.budgetUsd.toFixed(4)}) breached`,
          degradedTo: "offline-react",
        };
      }
      if (bucket.scope === "session" && bucket.ref === ctx.sessionId) {
        return {
          allowed: false,
          reason: `Session ${bucket.ref} budget ($${bucket.budgetUsd.toFixed(4)}) breached`,
          degradedTo: "offline-react",
        };
      }
    }
    return { allowed: true, reason: "ok", degradedTo: null };
  }

  /** Record an LLM call cost and trip circuit-breaker if any bucket overflows. */
  recordUsage(input: {
    model: string;
    tokenIn: number;
    tokenOut: number;
    assetId?: string;
    sessionId?: string;
  }): CostRecord {
    const pricing = MODEL_PRICING[input.model] ?? { in: 0.0005, out: 0.002 };
    const costUsd = Number(((input.tokenIn * pricing.in + input.tokenOut * pricing.out) / 1000).toFixed(6));

    const record: CostRecord = {
      ts: new Date().toISOString(),
      bucketId: "global",
      scope: "global",
      ref: "*",
      model: input.model,
      tokenIn: input.tokenIn,
      tokenOut: input.tokenOut,
      costUsd,
      autoDegraded: false,
    };

    const touchBucket = (b: CostBucket | undefined) => {
      if (!b) return;
      const wasBreached = b.breached;
      b.spentUsd = Number((b.spentUsd + costUsd).toFixed(6));
      b.tokenIn += input.tokenIn;
      b.tokenOut += input.tokenOut;
      this.persistBucket(b);
      if (!wasBreached && b.breached) {
        record.autoDegraded = true;
      }
    };

    touchBucket(this.buckets.get("global"));
    if (input.assetId) touchBucket(this.buckets.get(`asset:${input.assetId}`));
    if (input.sessionId) touchBucket(this.buckets.get(`session:${input.sessionId}`));

    this.records.push(record);
    if (this.records.length > this.maxRecords) this.records.shift();
    this.store?.appendCostRecord(record);
    return record;
  }

  status(): { buckets: CostBucket[]; recentRecords: CostRecord[]; totalSpent: number } {
    const totalSpent = Array.from(this.buckets.values())
      .filter((b) => b.scope === "global")
      .reduce((s, b) => s + b.spentUsd, 0);
    return {
      buckets: Array.from(this.buckets.values()),
      recentRecords: this.records.slice(-20),
      totalSpent: Number(totalSpent.toFixed(6)),
    };
  }

  reset(bucketId?: string): void {
    const resetOne = (b: CostBucket) => {
      b.spentUsd = 0;
      b.tokenIn = 0;
      b.tokenOut = 0;
      b.breached = b.budgetUsd <= 0;
      b.breachedAt = b.breached ? new Date().toISOString() : null;
      this.store?.saveCostBucket(b);
    };

    if (bucketId) {
      const b = this.buckets.get(bucketId);
      if (b) resetOne(b);
    } else {
      for (const b of this.buckets.values()) resetOne(b);
    }
  }
}
