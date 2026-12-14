// ============================================================================
// AI Agent Decision Replayer with Counterfactual 60s Physics GraphDiff
// Captures every Agent turn (initial plant state, tool-call chain, baseline 60s
// ODE rollout) into ACID SQLite WAL and allows ops to replay counterfactual
// What-If setpoints in an isolated digital twin sandbox.
// ============================================================================

import { stepPlantPhysics, type PlantPhysicalState } from "./twin-predictor.js";
import type { EnterpriseSqliteStore } from "./sqlite-store.js";

export interface DecisionNode {
  seq: number;
  tool: string;
  args: Record<string, unknown>;
  result?: unknown;
  auditHash?: string;
}

export interface DecisionTrace {
  traceId: string;
  ts: string;
  userId: string;
  intent: string;
  nodes: DecisionNode[];
  initialState?: PlantPhysicalState | null;
  baselineEndState: PlantPhysicalState | null;
}

export interface GraphDiffReport {
  traceId: string;
  baselineNodeCount: number;
  replayNodeCount: number;
  nodeDelta: number;
  endStateDiff: Partial<
    Record<keyof PlantPhysicalState, { baseline: number | boolean; replay: number | boolean; delta: number }>
  >;
  verdict: "identical" | "minor-drift" | "replay-diverged";
  replaySafe: boolean;
  safetyViolations: string[];
  baselineEndState: PlantPhysicalState | null;
  replayEndState: PlantPhysicalState | null;
  notes: string[];
}

export class DecisionReplayer {
  private traces = new Map<string, DecisionTrace>();

  constructor(private readonly store?: EnterpriseSqliteStore) {
    if (this.store) {
      for (const row of this.store.loadDecisionTraces(100)) {
        try {
          const parsed: DecisionTrace = {
            traceId: row.traceId,
            ts: row.ts,
            userId: row.userId,
            intent: row.intent,
            nodes: JSON.parse(row.nodesJson) as DecisionNode[],
            initialState: row.initialStateJson ? (JSON.parse(row.initialStateJson) as PlantPhysicalState) : null,
            baselineEndState: row.baselineEndStateJson
              ? (JSON.parse(row.baselineEndStateJson) as PlantPhysicalState)
              : null,
          };
          this.traces.set(parsed.traceId, parsed);
        } catch {
          /* skip malformed legacy rows */
        }
      }
    }
  }

  /** Simulate accepted tag mutations + optional What-If override across a true 60-second ODE horizon */
  private rolloutPhysics60s(
    startState: PlantPhysicalState,
    nodes: DecisionNode[],
    overrides?: { tagKey?: string; proposedValue?: number | boolean }
  ): {
    endState: PlantPhysicalState;
    replayNodeCount: number;
    safetyViolations: string[];
    notes: string[];
  } {
    let state: PlantPhysicalState = { ...startState };
    const notes: string[] = [];
    const safetyViolations: string[] = [];
    let replayNodeCount = 0;
    let mutatedAnyPlantTag = false;

    for (const node of nodes) {
      replayNodeCount += 1;
      const resObj = node.result as { isError?: boolean } | undefined;
      if (node.tool === "write_asset_tag") {
        const args = node.args as { tagKey?: string; value?: number | boolean };
        if (resObj?.isError) {
          notes.push(`Blocked write_asset_tag (${args.tagKey}=${String(args.value)}) skipped in baseline physics`);
        } else if (args.tagKey && args.value !== undefined) {
          this.applyTagMutation(state, args.tagKey, args.value);
          mutatedAnyPlantTag = true;
          notes.push(`Applied accepted PLC tag mutation: ${args.tagKey} = ${String(args.value)}`);
        }
      } else if (node.tool === "simulate_tag_impact") {
        notes.push(`Dry-run simulate_tag_impact replayed (read-only forecast)`);
      } else if (node.tool === "serial_send") {
        notes.push(`UART serial_send isolated in sandbox: ${JSON.stringify(node.args)}`);
      } else {
        notes.push(`Read-only MCP tool ${node.tool} replayed`);
      }
    }

    if (overrides?.tagKey && overrides.proposedValue !== undefined) {
      this.applyTagMutation(state, overrides.tagKey, overrides.proposedValue);
      mutatedAnyPlantTag = true;
      notes.push(`Counterfactual What-If override applied: ${overrides.tagKey} = ${String(overrides.proposedValue)}`);
    }

    // Genuine 60-step coupled thermodynamic & hydraulic ODE rollout (capturing pure-function return state!)
    if (mutatedAnyPlantTag || nodes.length > 0) {
      let overpressureLogged = false;
      let lowFlowLogged = false;
      let freezeLogged = false;
      let overheatLogged = false;

      for (let t = 1; t <= 60; t++) {
        state = stepPlantPhysics(state, 1.0);

        if (!overpressureLogged && state.headerPressureBar > 6.2) {
          overpressureLogged = true;
          safetyViolations.push(
            `TWIN_HYDRAULIC_OVERPRESSURE at t+${t}s: PT-101 reached ${state.headerPressureBar} bar (> 6.20 bar relief limit)`
          );
        }
        if (!lowFlowLogged && state.chillerRunCoil && state.flowRateM3h < 28.0) {
          lowFlowLogged = true;
          safetyViolations.push(
            `TWIN_EVAPORATOR_LOW_FLOW at t+${t}s: FT-101 dropped to ${state.flowRateM3h} m³/h (< 28.0 m³/h)`
          );
        }
        if (!freezeLogged && state.supplyTempC < 3.5) {
          freezeLogged = true;
          safetyViolations.push(
            `TWIN_EVAPORATOR_FREEZE_TRIP at t+${t}s: TT-101 dropped to ${state.supplyTempC} °C (< 3.5 °C)`
          );
        }
        if (!overheatLogged && state.returnTempC > 23.5) {
          overheatLogged = true;
          safetyViolations.push(
            `TWIN_PROCESS_THERMAL_EXCURSION at t+${t}s: TT-102 reached ${state.returnTempC} °C (> 23.5 °C)`
          );
        }
      }
    }

    return { endState: state, replayNodeCount, safetyViolations, notes };
  }

  capture(input: {
    traceId: string;
    ts: string;
    userId: string;
    intent: string;
    nodes: DecisionNode[];
    initialState?: PlantPhysicalState | null;
    baselineEndState?: PlantPhysicalState | null;
  }): DecisionTrace {
    const startState = input.initialState ?? input.baselineEndState ?? null;
    const computedBaselineEnd = startState
      ? this.rolloutPhysics60s(startState, input.nodes).endState
      : input.baselineEndState ?? null;

    const trace: DecisionTrace = {
      traceId: input.traceId,
      ts: input.ts,
      userId: input.userId,
      intent: input.intent,
      nodes: input.nodes,
      initialState: startState,
      baselineEndState: computedBaselineEnd,
    };

    this.traces.set(trace.traceId, trace);
    this.store?.saveDecisionTrace({
      traceId: trace.traceId,
      ts: trace.ts,
      userId: trace.userId,
      intent: trace.intent,
      nodesJson: JSON.stringify(trace.nodes),
      initialStateJson: trace.initialState ? JSON.stringify(trace.initialState) : null,
      baselineEndStateJson: trace.baselineEndState ? JSON.stringify(trace.baselineEndState) : null,
    });
    return trace;
  }

  get(traceId: string): DecisionTrace | undefined {
    return this.traces.get(traceId);
  }

  list(): { traceId: string; ts: string; userId: string; intent: string; nodeCount: number; tools: string[] }[] {
    return Array.from(this.traces.values())
      .reverse()
      .map((t) => ({
        traceId: t.traceId,
        ts: t.ts,
        userId: t.userId,
        intent: t.intent,
        nodeCount: t.nodes.length,
        tools: t.nodes.map((n) => n.tool),
      }));
  }

  replay(
    traceId: string,
    overrides?: { tagKey?: string; proposedValue?: number | boolean }
  ): GraphDiffReport | null {
    const trace = this.traces.get(traceId);
    if (!trace) return null;

    const startState = trace.initialState ?? trace.baselineEndState ?? null;
    const baselineEnd =
      trace.baselineEndState ?? (startState ? this.rolloutPhysics60s(startState, trace.nodes).endState : null);

    let replayEndState: PlantPhysicalState | null = null;
    let replayNodeCount = trace.nodes.length;
    let safetyViolations: string[] = [];
    let notes: string[] = [];

    if (startState) {
      const sim = this.rolloutPhysics60s(startState, trace.nodes, overrides);
      replayEndState = sim.endState;
      replayNodeCount = sim.replayNodeCount;
      safetyViolations = sim.safetyViolations;
      notes = sim.notes;
    } else {
      notes = trace.nodes.map((n) => `Replayed ${n.tool}`);
    }

    const endStateDiff: GraphDiffReport["endStateDiff"] = {};
    if (baselineEnd && replayEndState) {
      for (const key of Object.keys(baselineEnd) as (keyof PlantPhysicalState)[]) {
        const baseVal = baselineEnd[key];
        const replayVal = replayEndState[key];
        if (baseVal !== replayVal) {
          endStateDiff[key] = {
            baseline: baseVal,
            replay: replayVal,
            delta:
              typeof baseVal === "number" && typeof replayVal === "number"
                ? Number((replayVal - baseVal).toFixed(3))
                : 0,
          };
        }
      }
    }

    const driftCount = Object.keys(endStateDiff).length;
    const nodeDelta = replayNodeCount - trace.nodes.length;
    let verdict: GraphDiffReport["verdict"] = "identical";
    if (driftCount > 0 || nodeDelta !== 0) {
      verdict = driftCount <= 2 && Math.abs(nodeDelta) <= 1 ? "minor-drift" : "replay-diverged";
    }

    const replaySafe = safetyViolations.length === 0;
    if (!replaySafe) {
      notes.push(...safetyViolations);
    }

    return {
      traceId,
      baselineNodeCount: trace.nodes.length,
      replayNodeCount,
      nodeDelta,
      endStateDiff,
      verdict,
      replaySafe,
      safetyViolations,
      baselineEndState: baselineEnd,
      replayEndState,
      notes,
    };
  }

  private applyTagMutation(state: PlantPhysicalState, tagKey: string, value: number | boolean): void {
    switch (tagKey) {
      case "supply_temp_setpoint_c":
        state.supplySetpointC = Number(value);
        break;
      case "vfd_pump_freq_hz":
        state.vfdPumpFreqHz = Number(value);
        break;
      case "bypass_valve_opening_pct":
        state.bypassValvePct = Number(value);
        break;
      case "heat_load_sim_kw":
        state.heatLoadKw = Number(value);
        break;
      case "main_chiller_run_coil":
        state.chillerRunCoil = Boolean(value);
        break;
      default:
        break;
    }
  }
}
