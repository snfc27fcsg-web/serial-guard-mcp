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

export interface OverviewResponse {
  version: string;
  sandboxId?: string;
  activeSandboxes?: number;
  llmConfiguredOnServer?: boolean;
  mcpEndpoint: string;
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
