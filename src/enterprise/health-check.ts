// ============================================================================
// Enterprise Kubernetes-native Health Probes
//   /health/live  -> liveness   (process up, event loop healthy)
//   /health/ready -> readiness  (sqlite + fieldbus + registry ready)
//   /health/metrics-deps -> deep dependency probe for ops dashboards
// ============================================================================

import os from "node:os";
import { logger } from "../observability/logger.js";

export interface HealthProbeResult {
  name: string;
  ok: boolean;
  detail?: unknown;
  latencyMs: number;
}

export type ProbeFn = () => Promise<Omit<HealthProbeResult, "latencyMs"> | Omit<HealthProbeResult, "latencyMs">[]>;

export class HealthRegistry {
  private readinessProbes = new Map<string, ProbeFn>();
  private startedAt = Date.now();

  registerReadiness(name: string, probe: ProbeFn): void {
    this.readinessProbes.set(name, probe);
  }

  liveness(): { status: "ok"; uptimeSec: number; hostname: string; ts: string } {
    return {
      status: "ok",
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      hostname: os.hostname(),
      ts: new Date().toISOString(),
    };
  }

  async readiness(): Promise<{ status: "ready" | "degraded" | "unavailable"; checks: HealthProbeResult[]; uptimeSec: number; ts: string }> {
    const checks: HealthProbeResult[] = [];
    let failureCount = 0;
    for (const [name, probe] of this.readinessProbes) {
      const t0 = Date.now();
      try {
        const raw = await probe();
        const arr = Array.isArray(raw) ? raw : [raw];
        for (const r of arr) {
          checks.push({ name: r.name || name, ok: r.ok, detail: r.detail, latencyMs: Date.now() - t0 });
          if (!r.ok) failureCount += 1;
        }
      } catch (e) {
        failureCount += 1;
        checks.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e), latencyMs: Date.now() - t0 });
      }
    }
    const status = failureCount === 0 ? "ready" : failureCount >= this.readinessProbes.size ? "unavailable" : "degraded";
    if (status !== "ready") {
      logger.warn("Readiness probe degraded", { status, failing: failureCount });
    }
    return {
      status,
      checks,
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      ts: new Date().toISOString(),
    };
  }
}
