export interface TelemetrySample {
  timestamp: number;
  temperatureC: number;
  voltageV: number;
  currentA: number;
  fanPwm: number;
  servoAngle: number;
  pressurePsi: number;
  relayOn: boolean;
}

export interface HardwareTwinSnapshot {
  port: string;
  boardType: "esp32-thermal" | "modbus-plc" | "stm32-bootloader" | "physical-serial";
  timestamp: number;
  temperatureC: number;
  voltageV: number;
  currentA: number;
  fanPwm: number;
  servoAngle: number;
  relayOn: boolean;
  heaterOn: boolean;
  pressurePsi: number;
  gpioWriteProtect: boolean;
  estopLatched: boolean;
  oledLines: string[];
  firmwareVersion: string;
  rxCount: number;
  txCount: number;
}

export interface OpenPortStatus {
  connected: boolean;
  port: string;
  baudRate: number;
  simulated: boolean;
  isPrivate?: boolean;
  startedAt: string | null;
  uptimeMs: number;
  rxBytesTotal: number;
  txBytesTotal: number;
  stats: {
    totalBytes: number;
    chunkCount: number;
    bufferMaxSize: number;
  };
}

export interface PendingApprovalRequest {
  id: string;
  port: string;
  tool: string;
  commandPreview: string;
  args: Record<string, unknown>;
  argsHash: string;
  ruleId: string;
  severity: "safe" | "warning" | "destructive" | "critical";
  summary: string;
  details: string[];
  pinnedContext: {
    port: string;
    temperatureC: number;
    voltageV: number;
    pressurePsi: number;
    relayOn: boolean;
    gpioWriteProtect: boolean;
    estopLatched: boolean;
  };
  approvalToken: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "approved" | "denied" | "expired" | "toctou_aborted";
  resolvedAt?: number;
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

export interface AuditChainRecord {
  seq: number;
  id: string;
  timestamp: string;
  port: string;
  tool: string;
  commandPreview: string;
  argsHash: string;
  contextPinHash: string;
  verdict: string;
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

export interface FirmwareReport {
  kind: "hex" | "srec" | "bin" | "text" | "empty";
  name?: string;
  size: number;
  bytes: number | null;
  entry: number | null;
  entryHex: string | null;
  records: number | null;
  addrWidth: number | null;
  ranges: Array<{ start: number; end: number }>;
  gaps: Array<{ start: number; end: number }>;
  errors: string[];
  warnings: string[];
  valid: boolean;
}

// ---- v3.0 Enterprise OT / SCADA / IEC 62443 Governance Types ----

export type RbacRole = "observer" | "agent_operator" | "ot_supervisor";

export interface IndustrialAsset {
  id: string;
  name: string;
  vendorModel: string;
  zone: string;
  protocol: "modbus-tcp" | "modbus-rtu";
  host: string;
  port: number;
  unitId: number;
  serialPath: string | null;
  baudRate: number;
  pollIntervalMs: number;
  enabled: boolean;
  createdAt: string;
}

export interface AssetTagDefinition {
  assetId?: string;
  tagKey: string;
  displayName: string;
  registerType: "holding" | "input" | "coil" | "discrete";
  address: number;
  registerLabel: string;
  dataType: "uint16" | "int16" | "bool";
  scale: number;
  unit: string;
  access: "RO" | "RW";
  minVal: number | null;
  maxVal: number | null;
  maxStepDelta: number | null;
  alarmLow: number | null;
  alarmHigh: number | null;
  requireHitl: boolean;
  description: string;
}

export interface LivePolledTagValue {
  tagKey: string;
  displayName: string;
  registerLabel: string;
  registerType: "holding" | "input" | "coil" | "discrete";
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
  projectedEndState: {
    supplyTempC: number;
    returnTempC: number;
    headerPressureBar: number;
    flowRateM3h: number;
    compressorPowerKw: number;
    supplySetpointC: number;
    vfdPumpFreqHz: number;
    bypassValvePct: number;
    heatLoadKw: number;
    chillerRunCoil: boolean;
  };
  trajectory: TrajectoryPoint[];
}

export interface RbacApiKeyRecord {
  id: string;
  name: string;
  role: RbacRole;
  keyPrefix: string;
  allowedZones: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
}

export type WebhookProvider = "feishu" | "dingtalk" | "wecom" | "slack" | "generic-hmac";

export interface WebhookChannelRecord {
  id: string;
  name: string;
  provider: WebhookProvider;
  url: string;
  secret: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
}

export interface WebhookDeliveryLog {
  id: string;
  channelId: string;
  channelName: string;
  provider: WebhookProvider;
  eventType: string;
  statusCode: number;
  success: boolean;
  latencyMs: number;
  payloadPreview: string;
  responsePreview: string;
  timestamp: string;
}

export interface CostBucket {
  id: string;
  scope: "global" | "asset" | "session";
  ref: string;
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

export interface XpiaScanResult {
  flagged: boolean;
  risk: "none" | "low" | "medium" | "high" | "critical";
  matchedPatterns: string[];
  sanitizedReply: string;
  explanation: string;
}

export interface XpiaDetectionEvent {
  ts: string;
  source: string;
  risk: XpiaScanResult["risk"];
  matchedPatterns: string[];
  sanitizedPreview: string;
}

export interface DecisionTraceSummary {
  traceId: string;
  ts: string;
  userId: string;
  intent: string;
  nodeCount: number;
  tools?: string[];
}

export interface GraphDiffReport {
  traceId: string;
  baselineNodeCount: number;
  replayNodeCount: number;
  nodeDelta: number;
  endStateDiff: Record<string, { baseline: number | boolean; replay: number | boolean; delta: number }>;
  verdict: "identical" | "minor-drift" | "replay-diverged";
  replaySafe: boolean;
  safetyViolations?: string[];
  baselineEndState?: Record<string, number | boolean> | null;
  replayEndState?: Record<string, number | boolean> | null;
  notes: string[];
}

export interface EnterpriseInnovationSummary {
  cost: {
    buckets: CostBucket[];
    recentRecords: CostRecord[];
    totalSpent: number;
  };
  xpia: {
    totalScanned: number;
    totalBlocked: number;
    recentDetections: XpiaDetectionEvent[];
  };
  traces: DecisionTraceSummary[];
}

export interface UpstreamMcpStatus {
  config: {
    id: string;
    name: string;
    transport: "stdio" | "http";
    command: string | null;
    args: string[];
    url: string | null;
    enabled: boolean;
    createdAt: string;
  };
  connected: boolean;
  lastError: string | null;
  latencyMs: number | null;
  toolCount: number;
  tools: Array<{ originalName: string; proxiedName: string; description: string }>;
}

export interface TrafficEvent {
  id: string;
  ts: string;
  source: "builtin" | "upstream";
  upstreamId: string;
  tool: string;
  callerRole: string;
  argsPreview: string;
  verdict: "ALLOW" | "BLOCKED" | "HITL" | "XPIA_REDACTED" | "ERROR";
  ruleId: string;
  latencyMs: number;
  xpiaFlagged: boolean;
  responsePreview: string;
}

export interface HardwareManualRecord {
  id: string;
  title: string;
  filename: string;
  deviceModel: string;
  mimeType: string;
  pageCount: number;
  chunkCount: number;
  sizeBytes: number;
  createdAt: string;
}

export interface ManualSearchHit {
  chunkId: number;
  manualId: string;
  manualTitle: string;
  deviceModel: string;
  pageNum: number;
  sectionTitle: string;
  score: number;
  snippet: string;
  content: string;
}

export interface EnterpriseOverviewPayload {
  sqlitePath: string;
  modbusTcpServerPort: number;
  mqttBrokerPort: number;
  mqttMessagesPublished: number;
  recentMqttPayloads: Array<{ topic: string; payload: string; timestamp: number }>;
  assets: Record<string, LiveAssetRuntimeSnapshot>;
  lastTwinPrediction: TwinPredictionReport | null;
  apiKeys: RbacApiKeyRecord[];
  webhooks: {
    channels: WebhookChannelRecord[];
    deliveries: WebhookDeliveryLog[];
  };
  innovation?: EnterpriseInnovationSummary;
  proxy?: {
    upstreams: UpstreamMcpStatus[];
    recentTraffic: TrafficEvent[];
  };
  manuals?: HardwareManualRecord[];
}

export interface OverviewResponse {
  version: string;
  sandboxId?: string;
  activeSandboxes?: number;
  llmConfiguredOnServer?: boolean;
  mcpEndpoint: string;
  metricsEndpoint?: string;
  enterprise?: EnterpriseOverviewPayload;
  ports: {
    open: OpenPortStatus[];
    virtualCatalog: Array<{
      path: string;
      manufacturer: string;
      defaultBaudRate: number;
      boardType: string;
      summary: string;
    }>;
    physicalAvailable: Array<{ path: string; manufacturer?: string }>;
  };
  twins: Record<string, HardwareTwinSnapshot>;
  histories: Record<string, TelemetrySample[]>;
  approvals: {
    pending: PendingApprovalRequest[];
    recent: PendingApprovalRequest[];
  };
  policies: PolicyRuleMeta[];
  circuitBreakers: Record<string, { tripped: boolean; remainingMs: number }>;
  audit: {
    records: AuditChainRecord[];
    stats: {
      totalEvents: number;
      allowed: number;
      blockedOrHeld: number;
      totalEstimatedTokens: number;
      isTamperDemoActive: boolean;
    };
    integrity: ChainVerificationReport;
  };
}

export interface WhoAmIResponse {
  authenticated: boolean;
  role: RbacRole;
  keyName: string;
  allowedZones: string[];
  authMode: "api_key" | "master_token" | "loopback" | "open_dev";
  masterTokenConfigured: boolean;
}

export interface PolicyRevisionRecord {
  id: number;
  ts: string;
  authorRole: string;
  note: string;
  yamlContent: string;
}
