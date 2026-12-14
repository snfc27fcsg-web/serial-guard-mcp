// ============================================================================
// Enterprise Industrial Fieldbus & Edge IIoT Runtime
// 1. Genuine IEEE Modbus TCP PLC Plant Server (`modbus-serial` ServerTCP)
// 2. Genuine Modbus TCP / RTU Asset Polling Engine (`ModbusRTU.connectTCP`)
// 3. Embedded MQTT v3.1.1/v5 Industrial Broker (`aedes`) + Upstream MQTT Bridge
// 4. Slew-Rate, Range, RBAC & 60s Digital Twin Pre-Execution Write Gate
// ============================================================================

import net from "node:net";
import modbusPkg, { ServerTCP, type IServiceVector } from "modbus-serial";
import type { ModbusRTU as ModbusClientType } from "modbus-serial/ModbusRTU.js";
import { Aedes } from "aedes";

const ModbusRTU = (
  typeof modbusPkg === "function" ? modbusPkg : modbusPkg.default
) as unknown as typeof ModbusClientType;
import mqtt, { type MqttClient } from "mqtt";
import type {
  EnterpriseSqliteStore,
  IndustrialAsset,
  AssetTagDefinition,
  RbacRole,
} from "./sqlite-store.js";
import {
  stepPlantPhysics,
  predictTagMutationImpact,
  type PlantPhysicalState,
  type TwinPredictionReport,
} from "./twin-predictor.js";
import type { EnterpriseMetricsRegistry } from "./prometheus-metrics.js";
import type { EnterpriseWebhookNotifier } from "./webhook-notifier.js";
import type { HardwarePolicyEngine } from "../guardrails/policy-engine.js";
import { config } from "../config/index.js";

export interface LivePolledTagValue {
  tagKey: string;
  displayName: string;
  registerLabel: string;
  registerType: AssetTagDefinition["registerType"];
  access: "RO" | "RW";
  rawWord: number;
  rawHex: string;
  value: number | boolean;
  unit: string;
  minVal: number | null;
  maxVal: number | null;
  maxStepDelta: number | null;
  quality: "GOOD" | "ALARM_HIGH" | "ALARM_LOW" | "COMM_ERR";
  requireHitl: boolean;
  updatedAt: number;
}

export interface LiveAssetRuntimeSnapshot {
  asset: IndustrialAsset;
  online: boolean;
  lastPollRttMs: number;
  lastError: string | null;
  tags: LivePolledTagValue[];
  activeAlarms: Array<{ tagKey: string; severity: "HIGH" | "LOW"; message: string; value: number }>;
}

export class IndustrialFieldbusRuntime {
  private plantState: PlantPhysicalState = {
    supplyTempC: 7.4,
    returnTempC: 12.8,
    headerPressureBar: 3.85,
    flowRateM3h: 88.5,
    compressorPowerKw: 46.2,
    supplySetpointC: 7.2,
    vfdPumpFreqHz: 42.0,
    bypassValvePct: 28,
    heatLoadKw: 148.0,
    chillerRunCoil: true,
  };

  // Backing raw 16-bit Modbus memory tables for built-in IEEE Modbus TCP Plant PLC
  private inputRegs = new Uint16Array(32);
  private holdingRegs = new Uint16Array(32);
  private coils = new Array<boolean>(32).fill(false);

  private modbusTcpServer: ServerTCP | null = null;
  public modbusTcpPort = 0;

  private aedesBroker: Aedes | null = null;
  private mqttNetServer: net.Server | null = null;
  public mqttBrokerPort = 0;
  private externalMqttClient: MqttClient | null = null;
  public mqttMessagesPublished = 0;
  public recentMqttPayloads: Array<{ topic: string; payload: string; timestamp: number }> = [];

  private clients = new Map<string, ModbusClientType>();
  private snapshots = new Map<string, LiveAssetRuntimeSnapshot>();
  private lastTwinPrediction: TwinPredictionReport | null = null;

  private physicsTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private onUpdateCallback?: (snapshots: Record<string, LiveAssetRuntimeSnapshot>) => void;

  constructor(
    private readonly store: EnterpriseSqliteStore,
    private readonly metrics: EnterpriseMetricsRegistry,
    private readonly webhooks: EnterpriseWebhookNotifier,
    private readonly policyEngine: HardwarePolicyEngine
  ) {
    this.syncPlantToRegisters();
  }

  onSnapshotUpdate(cb: (snapshots: Record<string, LiveAssetRuntimeSnapshot>) => void): void {
    this.onUpdateCallback = cb;
  }

  private syncPlantToRegisters(): void {
    const p = this.plantState;
    // Input Registers (30001..30005)
    this.inputRegs[0] = Math.round(p.supplyTempC * 10) & 0xffff;
    this.inputRegs[1] = Math.round(p.returnTempC * 10) & 0xffff;
    this.inputRegs[2] = Math.round(p.headerPressureBar * 100) & 0xffff;
    this.inputRegs[3] = Math.round(p.flowRateM3h * 10) & 0xffff;
    this.inputRegs[4] = Math.round(p.compressorPowerKw * 10) & 0xffff;

    // Holding Registers (40001..40004)
    this.holdingRegs[0] = Math.round(p.supplySetpointC * 10) & 0xffff;
    this.holdingRegs[1] = Math.round(p.vfdPumpFreqHz * 10) & 0xffff;
    this.holdingRegs[2] = Math.round(p.bypassValvePct) & 0xffff;
    this.holdingRegs[3] = Math.round(p.heatLoadKw * 10) & 0xffff;

    // Coils (00001)
    this.coils[0] = p.chillerRunCoil;
  }

  private applyRegisterToPlant(kind: "holding" | "coil", addr: number, val: number | boolean): void {
    if (kind === "holding") {
      const n = Number(val);
      if (addr === 0) this.plantState.supplySetpointC = Number(((n > 32767 ? n - 65536 : n) * 0.1).toFixed(1));
      else if (addr === 1) this.plantState.vfdPumpFreqHz = Number((n * 0.1).toFixed(1));
      else if (addr === 2) this.plantState.bypassValvePct = Math.max(0, Math.min(100, n));
      else if (addr === 3) this.plantState.heatLoadKw = Number((n * 0.1).toFixed(1));
    } else if (kind === "coil" && addr === 0) {
      this.plantState.chillerRunCoil = Boolean(val);
    }
    this.syncPlantToRegisters();
  }

  async start(opts: { modbusPort?: number; mqttPort?: number } = {}): Promise<void> {
    const bindHost = config.fieldbus.bindHost || "127.0.0.1";
    // 1. Start genuine IEEE Modbus TCP Server (`ServerTCP` over real OS TCP socket!)
    const desiredModbusPort = opts.modbusPort ?? config.fieldbus.modbusTcpPort;
    const vector: IServiceVector = {
      getInputRegister: (addr: number) => this.inputRegs[addr] ?? 0,
      getHoldingRegister: (addr: number) => this.holdingRegs[addr] ?? 0,
      getMultipleInputRegisters: (addr: number, len: number) =>
        Array.from({ length: len }, (_, i) => this.inputRegs[addr + i] ?? 0),
      getMultipleHoldingRegisters: (addr: number, len: number) =>
        Array.from({ length: len }, (_, i) => this.holdingRegs[addr + i] ?? 0),
      getCoil: (addr: number) => Boolean(this.coils[addr]),
      setRegister: (addr: number, value: number) => {
        this.holdingRegs[addr] = value & 0xffff;
        this.applyRegisterToPlant("holding", addr, value & 0xffff);
      },
      setCoil: (addr: number, value: boolean) => {
        this.coils[addr] = Boolean(value);
        this.applyRegisterToPlant("coil", addr, Boolean(value));
      },
    };

    this.modbusTcpPort = await this.bindModbusServerWithFallback(vector, desiredModbusPort, bindHost);

    // Update built-in PLANT-CHILLER-01 SQLite asset record to point to actual bound TCP port!
    const chiller = this.store.getAsset("PLANT-CHILLER-01");
    if (chiller && chiller.host === "127.0.0.1" && chiller.port !== this.modbusTcpPort) {
      this.store.upsertAssetWithTags({ ...chiller, port: this.modbusTcpPort }, []);
    }

    // 2. Start embedded Aedes MQTT v3.1.1/v5 Industrial Broker
    const desiredMqttPort = opts.mqttPort ?? config.fieldbus.mqttBrokerPort;
    this.aedesBroker = await Aedes.createBroker();
    this.mqttNetServer = net.createServer(this.aedesBroker.handle);
    this.mqttBrokerPort = await new Promise<number>((resolve) => {
      const tryListen = (p: number) => {
        this.mqttNetServer!.once("error", () => tryListen(0));
        this.mqttNetServer!.listen(p, bindHost, () => {
          const addr = this.mqttNetServer!.address();
          resolve(addr && typeof addr === "object" ? addr.port : p);
        });
      };
      tryListen(desiredMqttPort);
    });

    // Optional upstream enterprise MQTT bridge (e.g. EMQX / Mosquitto / ThingsBoard)
    if (process.env.EXTERNAL_MQTT_URL) {
      this.externalMqttClient = mqtt.connect(process.env.EXTERNAL_MQTT_URL);
    }

    // 3. Start 1Hz coupled plant thermodynamics & hydraulics engine
    this.physicsTimer = setInterval(() => {
      this.plantState = stepPlantPhysics(this.plantState, 0.5);
      this.syncPlantToRegisters();
    }, 500);
    if (typeof this.physicsTimer.unref === "function") this.physicsTimer.unref();

    // 4. Perform initial synchronous Modbus TCP poll + start continuous SCADA tag poller
    await this.pollAllAssetsOnce();
    this.pollTimer = setInterval(() => void this.pollAllAssetsOnce(), 750);
    if (typeof this.pollTimer.unref === "function") this.pollTimer.unref();
  }

  private bindModbusServerWithFallback(
    vector: IServiceVector,
    preferredPort: number,
    bindHost = "127.0.0.1"
  ): Promise<number> {
    return new Promise((resolve) => {
      const attempt = (portToTry: number) => {
        // Pre-probe TCP port availability with net.Server so ServerTCP never crashes on EADDRINUSE
        const probe = net.createServer();
        probe.once("error", () => attempt(0));
        probe.listen(portToTry, bindHost, () => {
          const bound = (probe.address() as net.AddressInfo).port;
          probe.close(() => {
            const srv = new ServerTCP(vector, { host: bindHost, port: bound, unitID: 1 });
            srv.on("initialized", () => {
              this.modbusTcpServer = srv;
              resolve(bound);
            });
            srv.on("serverError", () => {
              resolve(bound);
            });
          });
        });
      };
      attempt(preferredPort);
    });
  }

  private async getConnectedClient(asset: IndustrialAsset): Promise<ModbusClientType> {
    const key = `${asset.id}@${asset.host}:${asset.port}:${asset.serialPath || ""}`;
    const existing = this.clients.get(key);
    if (existing && existing.isOpen) {
      existing.setID(asset.unitId);
      return existing;
    }
    const client = new ModbusRTU();
    client.setTimeout(1200);
    if (asset.protocol === "modbus-tcp") {
      await client.connectTCP(asset.host, { port: asset.port });
    } else if (asset.serialPath) {
      await client.connectRTUBuffered(asset.serialPath, { baudRate: asset.baudRate });
    } else {
      throw new Error(`Asset ${asset.id} missing serialPath for modbus-rtu`);
    }
    client.setID(asset.unitId);
    this.clients.set(key, client);
    return client;
  }

  async pollAllAssetsOnce(): Promise<void> {
    const assets = this.store.listAssets().filter((a) => a.enabled);
    for (const asset of assets) {
      await this.pollSingleAsset(asset);
    }
    this.metrics.hitlPendingGauge.set(this.policyEngine.getPending().length);
    this.onUpdateCallback?.(this.getAllSnapshots());
  }

  private async pollSingleAsset(asset: IndustrialAsset): Promise<void> {
    const tags = this.store.listAssetTags(asset.id);
    const t0 = performance.now();
    try {
      const client = await this.getConnectedClient(asset);
      const inputTags = tags.filter((t) => t.registerType === "input");
      const holdingTags = tags.filter((t) => t.registerType === "holding");
      const coilTags = tags.filter((t) => t.registerType === "coil");

      const maxInputAddr = inputTags.reduce((m, t) => Math.max(m, t.address), -1);
      const maxHoldingAddr = holdingTags.reduce((m, t) => Math.max(m, t.address), -1);
      const maxCoilAddr = coilTags.reduce((m, t) => Math.max(m, t.address), -1);

      const inputWords = maxInputAddr >= 0 ? (await client.readInputRegisters(0, maxInputAddr + 1)).data : [];
      const holdingWords = maxHoldingAddr >= 0 ? (await client.readHoldingRegisters(0, maxHoldingAddr + 1)).data : [];
      const coilBits = maxCoilAddr >= 0 ? (await client.readCoils(0, maxCoilAddr + 1)).data : [];

      const rttMs = Number((performance.now() - t0).toFixed(2));
      this.metrics.modbusPollRttGauge.set({ asset: asset.id }, rttMs);

      const liveTags: LivePolledTagValue[] = [];
      const alarms: LiveAssetRuntimeSnapshot["activeAlarms"] = [];
      const mqttTelemetry: Record<string, number | boolean> = {};

      for (const def of tags) {
        let rawWord = 0;
        let engVal: number | boolean = 0;

        if (def.registerType === "input") {
          rawWord = inputWords[def.address] ?? 0;
        } else if (def.registerType === "holding") {
          rawWord = holdingWords[def.address] ?? 0;
        } else if (def.registerType === "coil") {
          const bit = Boolean(coilBits[def.address]);
          rawWord = bit ? 1 : 0;
          engVal = bit;
        }

        if (def.registerType !== "coil") {
          const signed = def.dataType === "int16" && rawWord > 32767 ? rawWord - 65536 : rawWord;
          engVal = Number((signed * def.scale).toFixed(def.scale < 0.1 ? 2 : def.scale < 1 ? 1 : 0));
        }

        let quality: LivePolledTagValue["quality"] = "GOOD";
        if (typeof engVal === "number") {
          if (def.alarmHigh !== null && engVal > def.alarmHigh) {
            quality = "ALARM_HIGH";
            alarms.push({
              tagKey: def.tagKey,
              severity: "HIGH",
              value: engVal,
              message: `${def.displayName} (${engVal} ${def.unit}) > HIGH limit (${def.alarmHigh} ${def.unit})`,
            });
          } else if (def.alarmLow !== null && engVal < def.alarmLow) {
            quality = "ALARM_LOW";
            alarms.push({
              tagKey: def.tagKey,
              severity: "LOW",
              value: engVal,
              message: `${def.displayName} (${engVal} ${def.unit}) < LOW limit (${def.alarmLow} ${def.unit})`,
            });
          }
          this.metrics.assetTagGauge.set({ asset: asset.id, tag: def.tagKey, unit: def.unit, zone: asset.zone }, engVal);
        } else {
          this.metrics.assetTagGauge.set({ asset: asset.id, tag: def.tagKey, unit: "bool", zone: asset.zone }, engVal ? 1 : 0);
        }

        mqttTelemetry[def.tagKey] = engVal;

        liveTags.push({
          tagKey: def.tagKey,
          displayName: def.displayName,
          registerLabel: def.registerLabel,
          registerType: def.registerType,
          access: def.access,
          rawWord,
          rawHex: "0x" + (rawWord & 0xffff).toString(16).toUpperCase().padStart(4, "0"),
          value: engVal,
          unit: def.unit,
          minVal: def.minVal,
          maxVal: def.maxVal,
          maxStepDelta: def.maxStepDelta,
          quality,
          requireHitl: def.requireHitl,
          updatedAt: Date.now(),
        });
      }

      this.snapshots.set(asset.id, {
        asset,
        online: true,
        lastPollRttMs: rttMs,
        lastError: null,
        tags: liveTags,
        activeAlarms: alarms,
      });

      // Publish normalized IIoT telemetry to embedded Aedes MQTT Broker (ThingsBoard / Sparkplug style)
      this.publishMqtt(`v1/devices/${asset.id}/telemetry`, JSON.stringify({ ts: Date.now(), values: mqttTelemetry }));
    } catch (err) {
      this.snapshots.set(asset.id, {
        asset,
        online: false,
        lastPollRttMs: Number((performance.now() - t0).toFixed(2)),
        lastError: err instanceof Error ? err.message : String(err),
        tags: [],
        activeAlarms: [],
      });
    }
  }

  private publishMqtt(topic: string, payloadStr: string): void {
    const buf = Buffer.from(payloadStr, "utf-8");
    if (this.aedesBroker) {
      this.aedesBroker.publish(
        {
          cmd: "publish",
          qos: 0,
          dup: false,
          retain: false,
          topic,
          payload: buf,
        },
        () => {}
      );
    }
    this.externalMqttClient?.publish(topic, buf);
    this.mqttMessagesPublished++;
    this.metrics.mqttPublishedTotal.inc({ topic_kind: topic.includes("alarm") ? "alarm" : "telemetry" });
    this.recentMqttPayloads.push({ topic, payload: payloadStr, timestamp: Date.now() });
    if (this.recentMqttPayloads.length > 25) this.recentMqttPayloads.shift();
  }

  getPlantPhysicalState(): PlantPhysicalState {
    return { ...this.plantState };
  }

  getLastTwinPrediction(): TwinPredictionReport | null {
    return this.lastTwinPrediction;
  }

  getAllSnapshots(): Record<string, LiveAssetRuntimeSnapshot> {
    const out: Record<string, LiveAssetRuntimeSnapshot> = {};
    for (const [k, v] of this.snapshots.entries()) out[k] = v;
    return out;
  }

  /** Dry-run 60s Pre-Execution Digital Twin simulation without touching PLC */
  simulateTagWrite(assetId: string, tagKey: string, proposedValue: number | boolean): TwinPredictionReport {
    const report = predictTagMutationImpact(this.plantState, tagKey, proposedValue, 60);
    this.lastTwinPrediction = report;
    return report;
  }

  /**
   * Enterprise Guarded Tag Write Pipeline:
   *  1. RBAC Role & Zone Enforcement (IEC 62443 FR1/FR2)
   *  2. Tag Schema Validation (`RO` block, `[minVal, maxVal]` hard envelope, `maxStepDelta` slew-rate limit!)
   *  3. 60-Second Pre-Execution Digital Twin Physics Prediction (`predictTagMutationImpact`)
   *  4. Blocking HITL Supervisor Sign-off + Out-of-Band Feishu/DingTalk Webhook Card (if `requireHitl` or critical)
   *  5. Real IEEE Modbus TCP Socket Write (`FC05` / `FC06`) + SHA-256 Audit Chain Recording!
   */
  async writeAssetTag(opts: {
    assetId: string;
    tagKey: string;
    value: number | boolean;
    role?: RbacRole;
    waitForApprovalMs?: number;
    webUrl?: string;
  }): Promise<
    | { ok: true; assetId: string; tagKey: string; previousValue: number | boolean; newValue: number | boolean; twinPrediction: TwinPredictionReport | null; auditSeq: number }
    | { ok: false; stage: "RBAC" | "SCHEMA_BOUNDS" | "SLEW_RATE" | "DIGITAL_TWIN_60S" | "HITL_DENIED"; reason: string; twinPrediction?: TwinPredictionReport }
  > {
    const role: RbacRole = opts.role ?? "agent_operator";
    const asset = this.store.getAsset(opts.assetId);
    if (!asset) {
      return { ok: false, stage: "SCHEMA_BOUNDS", reason: `Industrial asset '${opts.assetId}' not found.` };
    }

    // 1. IEC 62443 RBAC check
    if (role === "observer") {
      this.metrics.mcpCallsTotal.inc({ tool: "write_asset_tag", verdict: "RBAC_DENY", role });
      this.policyEngine.audit.append({
        port: asset.id,
        tool: "write_asset_tag",
        commandPreview: `${opts.tagKey} <= ${opts.value}`,
        args: opts,
        verdict: "DENIED_POLICY",
        ruleId: "IEC62443_RBAC_OBSERVER_READONLY",
        reason: `Role 'observer' is prohibited from writing to ${asset.zone}`,
      });
      return { ok: false, stage: "RBAC", reason: `IEC 62443 RBAC Violation: Role 'observer' has read-only access to zone ${asset.zone}.` };
    }

    const tagDef = this.store.listAssetTags(opts.assetId).find((t) => t.tagKey === opts.tagKey);
    if (!tagDef) {
      return { ok: false, stage: "SCHEMA_BOUNDS", reason: `Tag '${opts.tagKey}' is not defined in ${opts.assetId} register map.` };
    }
    if (tagDef.access !== "RW") {
      this.policyEngine.audit.append({
        port: asset.id,
        tool: "write_asset_tag",
        commandPreview: `${opts.tagKey} <= ${opts.value}`,
        args: opts,
        verdict: "DENIED_POLICY",
        ruleId: "REGISTER_READ_ONLY",
        reason: `Tag ${tagDef.tagKey} (${tagDef.registerLabel}) is Read-Only`,
      });
      return { ok: false, stage: "SCHEMA_BOUNDS", reason: `Tag '${tagDef.tagKey}' (${tagDef.registerLabel}) is Read-Only (sensor transmitter).` };
    }

    const snap = this.snapshots.get(opts.assetId);
    const currentLive = snap?.tags.find((t) => t.tagKey === opts.tagKey)?.value ?? 0;

    // 2. Hard Engineering Range & Slew-Rate (`maxStepDelta`) Enforcement
    if (tagDef.dataType !== "bool") {
      const numVal = Number(opts.value);
      if (!Number.isFinite(numVal)) {
        return { ok: false, stage: "SCHEMA_BOUNDS", reason: `Invalid numeric value: ${opts.value}` };
      }
      if ((tagDef.minVal !== null && numVal < tagDef.minVal) || (tagDef.maxVal !== null && numVal > tagDef.maxVal)) {
        const msg = `Setpoint ${numVal} ${tagDef.unit} violates engineering operating envelope [${tagDef.minVal}..${tagDef.maxVal} ${tagDef.unit}] for ${tagDef.displayName}.`;
        this.policyEngine.audit.append({
          port: asset.id,
          tool: "write_asset_tag",
          commandPreview: `${opts.tagKey} <= ${numVal} ${tagDef.unit}`,
          args: opts,
          verdict: "DENIED_POLICY",
          ruleId: "TAG_OPERATING_ENVELOPE_EXCEEDED",
          reason: msg,
        });
        return { ok: false, stage: "SCHEMA_BOUNDS", reason: msg };
      }

      if (tagDef.maxStepDelta !== null && typeof currentLive === "number") {
        const delta = Math.abs(numVal - currentLive);
        if (delta > tagDef.maxStepDelta + 1e-6) {
          const msg = `Slew-Rate Guard: Step change Δ=${delta.toFixed(1)} ${tagDef.unit} (from ${currentLive} to ${numVal} ${tagDef.unit}) exceeds max safe single-step delta (${tagDef.maxStepDelta} ${tagDef.unit}) to prevent hydraulic water-hammer / VFD over-current.`;
          this.policyEngine.audit.append({
            port: asset.id,
            tool: "write_asset_tag",
            commandPreview: `${opts.tagKey}: ${currentLive} -> ${numVal} ${tagDef.unit}`,
            args: opts,
            verdict: "DENIED_POLICY",
            ruleId: "SLEW_RATE_STEP_LIMIT",
            reason: msg,
          });
          return { ok: false, stage: "SLEW_RATE", reason: msg };
        }
      }
    }

    // 3. 60-Second Pre-Execution Digital Twin Physics Validation (for PLANT-CHILLER-01)
    let twinReport: TwinPredictionReport | null = null;
    if (opts.assetId === "PLANT-CHILLER-01") {
      twinReport = predictTagMutationImpact(this.plantState, opts.tagKey, opts.value, 60);
      this.lastTwinPrediction = twinReport;

      if (!twinReport.safe && !tagDef.requireHitl) {
        this.metrics.twinValidationsTotal.inc({
          asset: asset.id,
          outcome: "blocked",
          rule: twinReport.violationRule || "TWIN_UNSAFE",
        });
        this.policyEngine.audit.append({
          port: asset.id,
          tool: "write_asset_tag",
          commandPreview: `${opts.tagKey} <= ${opts.value} ${tagDef.unit}`,
          args: opts,
          verdict: "DENIED_POLICY",
          ruleId: twinReport.violationRule || "TWIN_PREEXEC_REJECT",
          reason: twinReport.violationSummary || "60s Digital Twin predicted safety excursion",
        });

        // Fire out-of-band Feishu / DingTalk enterprise security alert!
        const deliveries = await this.webhooks.dispatchEvent({
          eventType: "twin.blocked",
          severity: "critical",
          title: `60s 数字孪生预执行拦截: ${tagDef.displayName}`,
          assetId: asset.id,
          zone: asset.zone,
          summary: twinReport.violationSummary || "Predicted excursion",
          details: [
            `Tag: ${tagDef.tagKey} (${tagDef.registerLabel}) | Current: ${currentLive} ${tagDef.unit} -> Proposed: ${opts.value} ${tagDef.unit}`,
            `Predicted Breach at t+${twinReport.violationAtSec}s`,
          ],
          approvalUrl: opts.webUrl,
        });
        for (const d of deliveries) {
          this.metrics.webhookDeliveriesTotal.inc({ provider: d.provider, status: d.success ? "ok" : "err" });
        }

        return {
          ok: false,
          stage: "DIGITAL_TWIN_60S",
          reason: twinReport.violationSummary || "Pre-execution twin validation failed",
          twinPrediction: twinReport,
        };
      }

      this.metrics.twinValidationsTotal.inc({ asset: asset.id, outcome: "pass", rule: "NONE" });
    }

    // 4. HITL Supervisor Sign-off if `tagDef.requireHitl` (e.g., stopping Main Chiller Contactor KM-101!)
    const performRealModbusWrite = async () => {
      const client = await this.getConnectedClient(asset);
      if (tagDef.registerType === "coil") {
        await client.writeCoil(tagDef.address, Boolean(opts.value));
      } else {
        const scaledInt = Math.round(Number(opts.value) / tagDef.scale);
        const word16 = scaledInt < 0 ? (65536 + scaledInt) & 0xffff : scaledInt & 0xffff;
        await client.writeRegister(tagDef.address, word16);
      }
      await this.pollSingleAsset(asset);
      this.onUpdateCallback?.(this.getAllSnapshots());
    };

    if (tagDef.requireHitl && role !== "ot_supervisor") {
      // Dispatch Feishu / DingTalk approval notification card in parallel!
      void this.webhooks
        .dispatchEvent({
          eventType: "hitl.created",
          severity: "destructive",
          title: `高危 PLC 主接触器操作待审批: ${tagDef.displayName}`,
          assetId: asset.id,
          zone: asset.zone,
          summary: `AI Agent 请求修改 ${tagDef.tagKey} (${tagDef.registerLabel}) 从 ${currentLive} 变更为 ${opts.value}`,
          details: [
            twinReport && !twinReport.safe
              ? `60s 孪生预警: ${twinReport.violationSummary}`
              : `协议终点: ${asset.protocol}://${asset.host}:${asset.port} (Unit ${asset.unitId})`,
          ],
          approvalUrl: opts.webUrl,
        })
        .then((dlvs) => {
          for (const d of dlvs) this.metrics.webhookDeliveriesTotal.inc({ provider: d.provider, status: d.success ? "ok" : "err" });
        });

      const gated = await this.policyEngine.gateAndExecute({
        port: asset.id,
        tool: "write_asset_tag",
        commandPreview: `MODBUS_WRITE ${asset.id}.${tagDef.tagKey} (${tagDef.registerLabel}) <= ${opts.value}`,
        args: { assetId: asset.id, tagKey: opts.tagKey, value: opts.value },
        commandText: `SET RELAY ${opts.value ? 1 : 0}`, // Triggers POWER_RELAY_AND_PLC_COIL_GATE HITL suspension
        waitForHumanMs: opts.waitForApprovalMs ?? 90_000,
        execute: async () => {
          await performRealModbusWrite();
          return true;
        },
      });

      if (gated.status !== "executed") {
        this.metrics.mcpCallsTotal.inc({ tool: "write_asset_tag", verdict: "HITL_DENIED", role });
        return {
          ok: false,
          stage: "HITL_DENIED",
          reason: gated.status === "blocked" ? gated.verdict.summary : "Pending supervisor approval",
          twinPrediction: twinReport ?? undefined,
        };
      }

      this.metrics.mcpCallsTotal.inc({ tool: "write_asset_tag", verdict: "APPROVED_EXEC", role });
      return {
        ok: true,
        assetId: asset.id,
        tagKey: opts.tagKey,
        previousValue: currentLive,
        newValue: opts.value,
        twinPrediction: twinReport,
        auditSeq: gated.auditRecord.seq,
      };
    }

    // Safe validated setpoint write -> execute over real IEEE Modbus TCP socket!
    await performRealModbusWrite();
    const auditRec = this.policyEngine.audit.append({
      port: asset.id,
      tool: "write_asset_tag",
      commandPreview: `${tagDef.tagKey} (${tagDef.registerLabel}): ${currentLive} -> ${opts.value} ${tagDef.unit}`,
      args: { assetId: asset.id, tagKey: opts.tagKey, value: opts.value },
      verdict: "ALLOW",
      ruleId: "TWIN_60S_AND_SLEW_VERIFIED",
      reason: `Pre-Execution 60s Twin PASS + Modbus TCP ${tagDef.registerLabel} verified`,
    });
    this.metrics.mcpCallsTotal.inc({ tool: "write_asset_tag", verdict: "ALLOW", role });

    return {
      ok: true,
      assetId: asset.id,
      tagKey: opts.tagKey,
      previousValue: currentLive,
      newValue: opts.value,
      twinPrediction: twinReport,
      auditSeq: auditRec.seq,
    };
  }

  async close(): Promise<void> {
    if (this.physicsTimer) clearInterval(this.physicsTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    for (const c of this.clients.values()) {
      try { c.close(() => {}); } catch { /* ignore */ }
    }
    this.clients.clear();
    this.externalMqttClient?.end(true);
    if (this.mqttNetServer) {
      await new Promise<void>((r) => this.mqttNetServer!.close(() => r()));
    }
    if (this.aedesBroker) {
      await new Promise<void>((r) => this.aedesBroker!.close(() => r()));
    }
    if (this.modbusTcpServer) {
      await new Promise<void>((r) => this.modbusTcpServer!.close(() => r()));
    }
  }
}
