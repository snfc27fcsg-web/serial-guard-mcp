// ============================================================================
// N-Step Horizon Pre-Execution Digital Twin Physics Validator (IEC 62443 OT AI)
// Simulates 60-second thermodynamic & hydraulic ODE dynamics BEFORE any AI
// setpoint mutation touches the physical Modbus TCP PLC!
// ============================================================================

export interface PlantPhysicalState {
  supplyTempC: number;          // TT-101 (°C)
  returnTempC: number;          // TT-102 (°C)
  headerPressureBar: number;    // PT-101 (bar)
  flowRateM3h: number;          // FT-101 (m³/h)
  compressorPowerKw: number;    // PM-101 (kW)
  supplySetpointC: number;      // SP-101 (°C, 40001)
  vfdPumpFreqHz: number;        // VFD-101 (Hz, 40002)
  bypassValvePct: number;       // CV-103 (%, 40003)
  heatLoadKw: number;           // Q-LOAD (kW, 40004)
  chillerRunCoil: boolean;      // KM-101 (00001)
}

export interface TrajectoryPoint {
  tSec: number;
  supplyTempC: number;
  returnTempC: number;
  headerPressureBar: number;
  flowRateM3h: number;
  compressorPowerKw: number;
}

export interface TwinPredictionReport {
  horizonSec: number;
  safe: boolean;
  violationAtSec: number | null;
  violationRule: string | null;
  violationSummary: string | null;
  proposedTag: string;
  currentValue: number | boolean;
  proposedValue: number | boolean;
  projectedEndState: PlantPhysicalState;
  trajectory: TrajectoryPoint[];
}

/** Advance plant thermodynamic + hydraulic state by `dtSec` seconds (coupled first-order ODE) */
export function stepPlantPhysics(state: PlantPhysicalState, dtSec = 1.0): PlantPhysicalState {
  const next = { ...state };
  const freqRatio = Math.max(0, next.vfdPumpFreqHz / 50.0);
  const bypassFrac = Math.max(0, Math.min(1, next.bypassValvePct / 100.0));

  // Affinity laws for centrifugal pump hydraulics:
  // Volumetric flow Q ~ (f / 50) * (0.72 + 0.35 * bypass), Header pressure H ~ (f / 50)^2 * (6.9 - 3.6 * bypass)
  const targetFlow = next.chillerRunCoil || next.vfdPumpFreqHz >= 10 ? 115.0 * freqRatio * (0.72 + 0.28 * bypassFrac) : 0;
  const targetPressure = 0.85 + Math.pow(freqRatio, 2) * (6.35 - 2.95 * bypassFrac);

  next.flowRateM3h = Number((next.flowRateM3h + (targetFlow - next.flowRateM3h) * Math.min(1, 0.35 * dtSec)).toFixed(2));
  next.headerPressureBar = Number(
    Math.max(0.5, next.headerPressureBar + (targetPressure - next.headerPressureBar) * Math.min(1, 0.4 * dtSec)).toFixed(2)
  );

  // Effective process loop flow (bypass short-circuits coolant before reaching fab heat exchanger)
  const processFlowM3h = Math.max(4.0, next.flowRateM3h * (1 - 0.62 * bypassFrac));

  // Chiller cooling capacity & COP physics
  const tempError = next.supplyTempC - next.supplySetpointC;
  const coolingCapacityKw = next.chillerRunCoil
    ? Math.max(15.0, Math.min(280.0, next.heatLoadKw + tempError * 26.0))
    : 0.0;

  // Pump shaft power ~ (f/50)^3 * 18 kW; Compressor electrical power = Q_cool / COP (COP ~ 4.1)
  const pumpKw = Math.pow(freqRatio, 3) * 18.5;
  const compKw = coolingCapacityKw / 4.1;
  next.compressorPowerKw = Number((pumpKw + compKw).toFixed(2));

  // Thermal mass energy balance: C_water * dT/dt = Q_load - Q_cool
  // Low evaporator flow causes rapid local sub-cooling / evaporator freeze risk!
  const evapFlowFactor = Math.max(0.22, next.flowRateM3h / 85.0);
  const dSupply = ((next.heatLoadKw - coolingCapacityKw) / (95.0 * evapFlowFactor)) * dtSec;
  next.supplyTempC = Number(Math.max(-2.0, Math.min(45.0, next.supplyTempC + dSupply)).toFixed(2));

  // Return temperature = Supply + Q_load / (rho * Cp * processFlow)
  const deltaT = next.heatLoadKw / Math.max(8.0, processFlowM3h * 1.16);
  const targetReturn = next.supplyTempC + Math.min(22.0, deltaT);
  next.returnTempC = Number((next.returnTempC + (targetReturn - next.returnTempC) * Math.min(1, 0.25 * dtSec)).toFixed(2));

  return next;
}

/**
 * Run a 60-second lookahead simulation with a proposed tag change BEFORE writing to the PLC.
 * Detects future over-pressure (> 6.20 bar), evaporator freeze (< 3.5 °C), return overheat (> 23.5 °C),
 * and pump cavitation / dead-heading!
 */
export function predictTagMutationImpact(
  currentState: PlantPhysicalState,
  tagKey: string,
  proposedValue: number | boolean,
  horizonSec = 60
): TwinPredictionReport {
  const sim: PlantPhysicalState = { ...currentState };
  let currentVal: number | boolean = 0;

  switch (tagKey) {
    case "supply_temp_setpoint_c":
      currentVal = sim.supplySetpointC;
      sim.supplySetpointC = Number(proposedValue);
      break;
    case "vfd_pump_freq_hz":
      currentVal = sim.vfdPumpFreqHz;
      sim.vfdPumpFreqHz = Number(proposedValue);
      break;
    case "bypass_valve_opening_pct":
      currentVal = sim.bypassValvePct;
      sim.bypassValvePct = Number(proposedValue);
      break;
    case "heat_load_sim_kw":
      currentVal = sim.heatLoadKw;
      sim.heatLoadKw = Number(proposedValue);
      break;
    case "main_chiller_run_coil":
      currentVal = sim.chillerRunCoil;
      sim.chillerRunCoil = Boolean(proposedValue);
      break;
    default:
      currentVal = Number(proposedValue);
  }

  const trajectory: TrajectoryPoint[] = [
    {
      tSec: 0,
      supplyTempC: sim.supplyTempC,
      returnTempC: sim.returnTempC,
      headerPressureBar: sim.headerPressureBar,
      flowRateM3h: sim.flowRateM3h,
      compressorPowerKw: sim.compressorPowerKw,
    },
  ];

  let violationAtSec: number | null = null;
  let violationRule: string | null = null;
  let violationSummary: string | null = null;
  let stateCursor = sim;

  for (let t = 1; t <= horizonSec; t++) {
    stateCursor = stepPlantPhysics(stateCursor, 1.0);
    if (t % 2 === 0 || t === horizonSec) {
      trajectory.push({
        tSec: t,
        supplyTempC: stateCursor.supplyTempC,
        returnTempC: stateCursor.returnTempC,
        headerPressureBar: stateCursor.headerPressureBar,
        flowRateM3h: stateCursor.flowRateM3h,
        compressorPowerKw: stateCursor.compressorPowerKw,
      });
    }

    if (violationAtSec === null) {
      if (stateCursor.headerPressureBar > 6.2) {
        violationAtSec = t;
        violationRule = "TWIN_HYDRAULIC_OVERPRESSURE";
        violationSummary = `Pre-Execution Twin rejected: Header pressure PT-101 projected to breach 6.20 bar safety relief limit at t+${t}s (reaches ${stateCursor.headerPressureBar} bar) due to high VFD speed + closed bypass valve.`;
      } else if (stateCursor.chillerRunCoil && stateCursor.flowRateM3h < 28.0) {
        violationAtSec = t;
        violationRule = "TWIN_EVAPORATOR_LOW_FLOW_CAVITATION";
        violationSummary = `Pre-Execution Twin rejected: Coolant flow FT-101 projected to drop to ${stateCursor.flowRateM3h} m³/h (< 28.0 m³/h minimum evaporator flow) at t+${t}s while compressor KM-101 is running — risks tube freeze rupture.`;
      } else if (stateCursor.supplyTempC < 3.5) {
        violationAtSec = t;
        violationRule = "TWIN_EVAPORATOR_FREEZE_TRIP";
        violationSummary = `Pre-Execution Twin rejected: Supply water TT-101 projected to drop to ${stateCursor.supplyTempC}°C (< 3.5°C anti-freeze trip) at t+${t}s.`;
      } else if (stateCursor.returnTempC > 23.5) {
        violationAtSec = t;
        violationRule = "TWIN_PROCESS_THERMAL_EXCURSION";
        violationSummary = `Pre-Execution Twin rejected: Fab return water TT-102 projected to overheat to ${stateCursor.returnTempC}°C (> 23.5°C process SLA limit) at t+${t}s.`;
      }
    }
  }

  return {
    horizonSec,
    safe: violationAtSec === null,
    violationAtSec,
    violationRule,
    violationSummary,
    proposedTag: tagKey,
    currentValue: currentVal,
    proposedValue,
    projectedEndState: stateCursor,
    trajectory,
  };
}
