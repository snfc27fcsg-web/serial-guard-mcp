// ============================================================================
// Multi-Visitor Public Cloud Sandbox Isolation Manager (LRU + Idle TTL GC)
// Ensures concurrent interviewers/visitors on a public demo URL each get their
// own isolated VirtualHardwareBus, PortRegistry, and HITL Approval Queue!
// ============================================================================

import fs from "node:fs";
import path from "node:path";
import express from "express";
import { PortRegistry } from "./serial/port-registry.js";
import { SerialMonitor, type TelemetrySample } from "./serial/serial-monitor.js";
import { VirtualHardwareBus, virtualHardwareBus } from "./simulator/virtual-boards.js";
import { HardwarePolicyEngine } from "./guardrails/policy-engine.js";

export interface SandboxContext {
  id: string;
  hwBus: VirtualHardwareBus;
  registry: PortRegistry;
  policy: HardwarePolicyEngine;
  sseSubscribers: Set<express.Response>;
  lastActiveAt: number;
  broadcast: (event: string, payload: unknown) => void;
  dispose: () => Promise<void>;
}

const SANDBOX_TTL_MS = 25 * 60 * 1000; // 25 min idle eviction
const MAX_SANDBOXES = 36;

export function sanitizeSandboxId(raw?: unknown): string {
  if (typeof raw !== "string") return "default";
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 36);
  return cleaned.length >= 4 ? cleaned : "default";
}

export class SandboxManager {
  private sandboxes = new Map<string, SandboxContext>();
  private pendingInit = new Map<string, Promise<SandboxContext>>();
  private gcTimer: NodeJS.Timeout;

  constructor(
    private readonly baseDataDir: string,
    private readonly bufferMaxSize: number,
    private readonly autoOpenSimulators: boolean
  ) {
    fs.mkdirSync(baseDataDir, { recursive: true });
    this.gcTimer = setInterval(() => void this.evictStale(), 60_000);
    if (typeof this.gcTimer.unref === "function") this.gcTimer.unref();
  }

  async getOrCreate(rawId?: unknown): Promise<SandboxContext> {
    const id = sanitizeSandboxId(rawId);
    const existing = this.sandboxes.get(id);
    if (existing) {
      existing.lastActiveAt = Date.now();
      return existing;
    }

    const inflight = this.pendingInit.get(id);
    if (inflight) return inflight;

    const promise = this.createSandbox(id);
    this.pendingInit.set(id, promise);
    try {
      const ctx = await promise;
      this.sandboxes.set(id, ctx);
      return ctx;
    } finally {
      this.pendingInit.delete(id);
    }
  }

  private async createSandbox(id: string): Promise<SandboxContext> {
    // Evict oldest non-default sandbox if capacity reached
    if (this.sandboxes.size >= MAX_SANDBOXES) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.sandboxes) {
        if (k !== "default" && v.lastActiveAt < oldestTs) {
          oldestTs = v.lastActiveAt;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        const victim = this.sandboxes.get(oldestKey);
        this.sandboxes.delete(oldestKey);
        await victim?.dispose();
      }
    }

    const sandboxDir = id === "default" ? this.baseDataDir : path.join(this.baseDataDir, "sandboxes", id);
    fs.mkdirSync(sandboxDir, { recursive: true });

    const hwBus = id === "default" ? virtualHardwareBus : new VirtualHardwareBus();
    const registry = new PortRegistry(
      this.bufferMaxSize,
      (max) => new SerialMonitor(max, hwBus),
      { privacyFile: path.join(sandboxDir, "private-ports.json") }
    );
    const policy = new HardwarePolicyEngine(sandboxDir, { hwBus });
    const sseSubscribers = new Set<express.Response>();

    const broadcast = (event: string, payload: unknown) => {
      if (sseSubscribers.size === 0) return;
      const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
      for (const res of sseSubscribers) {
        try { res.write(frame); } catch { sseSubscribers.delete(res); }
      }
    };

    policy.onEvent((event, data) => broadcast(event, data));

    if (this.autoOpenSimulators && process.env.SERIAL_NO_SIM_AUTOCONNECT !== "true") {
      for (const vp of hwBus.listVirtualPorts()) {
        const mon = await registry.open(vp.path, vp.defaultBaudRate);
        mon.onFrameHook = (p: string, dir: "rx" | "tx", bytes: number, sample?: TelemetrySample) => {
          if (sample) {
            broadcast("telemetry:sample", {
              port: p,
              sample,
              snapshot: hwBus.getBoard(p)?.getSnapshot(),
            });
          } else if (dir === "tx") {
            broadcast("uart:tx", { port: p, bytes, timestamp: Date.now() });
          }
        };
      }
    }

    return {
      id,
      hwBus,
      registry,
      policy,
      sseSubscribers,
      lastActiveAt: Date.now(),
      broadcast,
      dispose: async () => {
        for (const r of sseSubscribers) {
          try { r.end(); } catch { /* ignore */ }
        }
        sseSubscribers.clear();
        policy.dispose();
        await registry.closeAll();
        registry.disposeAll();
        if (id !== "default") {
          hwBus.dispose();
        }
      },
    };
  }

  private async evictStale(): Promise<void> {
    const now = Date.now();
    for (const [id, ctx] of [...this.sandboxes.entries()]) {
      if (id === "default") continue;
      if (ctx.sseSubscribers.size === 0 && now - ctx.lastActiveAt > SANDBOX_TTL_MS) {
        this.sandboxes.delete(id);
        await ctx.dispose();
      }
    }
  }

  activeSandboxCount(): number {
    return this.sandboxes.size;
  }

  async disposeAll(): Promise<void> {
    clearInterval(this.gcTimer);
    for (const ctx of this.sandboxes.values()) {
      await ctx.dispose();
    }
    this.sandboxes.clear();
  }
}
