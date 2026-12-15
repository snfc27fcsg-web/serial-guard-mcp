// ============================================================================
// Enterprise ACID Relational Store (Native Node.js v22.5+/v24 `node:sqlite` WAL)
// Stores: Industrial Assets, Modbus Register Tag Maps, IEC 62443 RBAC API Keys,
//         Enterprise Webhook Channels (Feishu/DingTalk/WeCom/Slack) & Deliveries
// ============================================================================

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type RbacRole = "observer" | "agent_operator" | "ot_supervisor";

export interface IndustrialAsset {
  id: string;
  name: string;
  vendorModel: string;
  zone: string; // e.g. "IEC62443-Zone2-Utilities"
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
  assetId: string;
  tagKey: string;
  displayName: string;
  registerType: "holding" | "input" | "coil" | "discrete";
  address: number; // 0-based Modbus protocol offset
  registerLabel: string; // e.g. "40001", "30001", "00001"
  dataType: "uint16" | "int16" | "bool";
  scale: number; // engineering_value = raw_register * scale
  unit: string;
  access: "RO" | "RW";
  minVal: number | null;
  maxVal: number | null;
  maxStepDelta: number | null; // Slew-rate limit per single AI write!
  alarmLow: number | null;
  alarmHigh: number | null;
  requireHitl: boolean;
  description: string;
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
  events: string[]; // e.g. ["hitl.created", "twin.blocked", "alarm.critical"]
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

export interface UpstreamMcpConfig {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  createdAt: string;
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

export interface PersistedTrafficEvent {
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

export interface PolicyRevisionRecord {
  id: number;
  ts: string;
  authorRole: string;
  note: string;
  yamlContent: string;
}

function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf-8").digest("hex");
}

export class EnterpriseSqliteStore {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dataDir: string, defaultModbusTcpPort = 15502) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, "serialguard-enterprise.db");
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
    this.seedDefaultsIfEmpty(defaultModbusTcpPort);
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS industrial_assets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        vendor_model TEXT NOT NULL,
        zone TEXT NOT NULL,
        protocol TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        unit_id INTEGER NOT NULL DEFAULT 1,
        serial_path TEXT,
        baud_rate INTEGER NOT NULL DEFAULT 9600,
        poll_interval_ms INTEGER NOT NULL DEFAULT 500,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS asset_tags (
        asset_id TEXT NOT NULL,
        tag_key TEXT NOT NULL,
        display_name TEXT NOT NULL,
        register_type TEXT NOT NULL,
        address INTEGER NOT NULL,
        register_label TEXT NOT NULL,
        data_type TEXT NOT NULL,
        scale REAL NOT NULL DEFAULT 1.0,
        unit TEXT NOT NULL DEFAULT '',
        access TEXT NOT NULL DEFAULT 'RO',
        min_val REAL,
        max_val REAL,
        max_step_delta REAL,
        alarm_low REAL,
        alarm_high REAL,
        require_hitl INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (asset_id, tag_key),
        FOREIGN KEY (asset_id) REFERENCES industrial_assets(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS rbac_api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_sha256 TEXT NOT NULL UNIQUE,
        allowed_zones TEXT NOT NULL DEFAULT '["*"]',
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        revoked INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS webhook_channels (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        url TEXT NOT NULL,
        secret TEXT NOT NULL DEFAULT '',
        events TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        channel_name TEXT NOT NULL,
        provider TEXT NOT NULL,
        event_type TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        success INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        payload_preview TEXT NOT NULL,
        response_preview TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS llm_cost_buckets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        ref TEXT NOT NULL,
        budget_usd REAL NOT NULL,
        spent_usd REAL NOT NULL DEFAULT 0,
        token_in INTEGER NOT NULL DEFAULT 0,
        token_out INTEGER NOT NULL DEFAULT 0,
        breached INTEGER NOT NULL DEFAULT 0,
        breached_at TEXT
      );

      CREATE TABLE IF NOT EXISTS llm_cost_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        bucket_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        ref TEXT NOT NULL,
        model TEXT NOT NULL,
        token_in INTEGER NOT NULL,
        token_out INTEGER NOT NULL,
        cost_usd REAL NOT NULL,
        auto_degraded INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS agent_decision_traces (
        trace_id TEXT PRIMARY KEY,
        ts TEXT NOT NULL,
        user_id TEXT NOT NULL,
        intent TEXT NOT NULL,
        nodes_json TEXT NOT NULL,
        initial_state_json TEXT,
        baseline_end_state_json TEXT
      );

      CREATE TABLE IF NOT EXISTS mcp_upstreams (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        env_json TEXT NOT NULL DEFAULT '{}',
        url TEXT,
        headers_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hardware_manuals (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        filename TEXT NOT NULL,
        device_model TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        page_count INTEGER NOT NULL,
        chunk_count INTEGER NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS manual_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        manual_id TEXT NOT NULL,
        page_num INTEGER NOT NULL,
        section_title TEXT NOT NULL,
        content TEXT NOT NULL,
        FOREIGN KEY (manual_id) REFERENCES hardware_manuals(id) ON DELETE CASCADE
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS manual_chunks_fts USING fts5(
        manual_id UNINDEXED,
        chunk_id UNINDEXED,
        title,
        content,
        tokenize='unicode61'
      );

      CREATE TABLE IF NOT EXISTS mcp_traffic_log (
        id TEXT PRIMARY KEY,
        ts TEXT NOT NULL,
        source TEXT NOT NULL,
        upstream_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        caller_role TEXT NOT NULL,
        args_preview TEXT NOT NULL,
        verdict TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        latency_ms REAL NOT NULL,
        xpia_flagged INTEGER NOT NULL DEFAULT 0,
        response_preview TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mcp_traffic_ts ON mcp_traffic_log(ts DESC);

      CREATE TABLE IF NOT EXISTS policy_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        author_role TEXT NOT NULL,
        note TEXT NOT NULL,
        yaml_content TEXT NOT NULL
      );
    `);
  }

  private seedDefaultsIfEmpty(defaultModbusPort: number): void {
    const countRow = this.db.prepare("SELECT COUNT(*) as cnt FROM industrial_assets").get() as { cnt: number };
    if (countRow.cnt === 0) {
      const now = new Date().toISOString();
      this.db
        .prepare(`
          INSERT INTO industrial_assets (id, name, vendor_model, zone, protocol, host, port, unit_id, serial_path, baud_rate, poll_interval_ms, enabled, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
        `)
        .run(
          "PLANT-CHILLER-01",
          "Fab-2 Chilled Water & VFD Loop #01",
          "Schneider Modicon M580 + Inovance MD810 VFD",
          "IEC62443-Zone2-FabUtilities",
          "modbus-tcp",
          "127.0.0.1",
          defaultModbusPort,
          1,
          null,
          9600,
          500,
          now
        );

      const defaultTags: Omit<AssetTagDefinition, "assetId">[] = [
        {
          tagKey: "chiller_supply_temp_c",
          displayName: "冷冻水出水温度 (TT-101)",
          registerType: "input",
          address: 0,
          registerLabel: "30001",
          dataType: "int16",
          scale: 0.1,
          unit: "°C",
          access: "RO",
          minVal: null,
          maxVal: null,
          maxStepDelta: null,
          alarmLow: 3.5,
          alarmHigh: 15.5,
          requireHitl: false,
          description: "Chilled water supply header temperature transmitter TT-101 (freeze trip < 3.2°C)",
        },
        {
          tagKey: "chiller_return_temp_c",
          displayName: "工艺回水温度 (TT-102)",
          registerType: "input",
          address: 1,
          registerLabel: "30002",
          dataType: "int16",
          scale: 0.1,
          unit: "°C",
          access: "RO",
          minVal: null,
          maxVal: null,
          maxStepDelta: null,
          alarmLow: null,
          alarmHigh: 24.0,
          requireHitl: false,
          description: "Process heat-exchanger return water temperature TT-102",
        },
        {
          tagKey: "header_pressure_bar",
          displayName: "供水母管压力 (PT-101)",
          registerType: "input",
          address: 2,
          registerLabel: "30003",
          dataType: "uint16",
          scale: 0.01,
          unit: "bar",
          access: "RO",
          minVal: null,
          maxVal: null,
          maxStepDelta: null,
          alarmLow: 1.2,
          alarmHigh: 6.2,
          requireHitl: false,
          description: "Main chilled-water supply manifold pressure PT-101 (safety relief bursts @ 6.5 bar)",
        },
        {
          tagKey: "flow_rate_m3h",
          displayName: "主管道流量 (FT-101)",
          registerType: "input",
          address: 3,
          registerLabel: "30004",
          dataType: "uint16",
          scale: 0.1,
          unit: "m³/h",
          access: "RO",
          minVal: null,
          maxVal: null,
          maxStepDelta: null,
          alarmLow: 28.0,
          alarmHigh: null,
          requireHitl: false,
          description: "Electromagnetic flowmeter FT-101 volumetric coolant flow",
        },
        {
          tagKey: "compressor_power_kw",
          displayName: "压缩机与泵组总功率 (PM-101)",
          registerType: "input",
          address: 4,
          registerLabel: "30005",
          dataType: "uint16",
          scale: 0.1,
          unit: "kW",
          access: "RO",
          minVal: null,
          maxVal: null,
          maxStepDelta: null,
          alarmLow: null,
          alarmHigh: 115.0,
          requireHitl: false,
          description: "3-phase smart power meter total active power",
        },
        {
          tagKey: "supply_temp_setpoint_c",
          displayName: "出水温度目标设定值 (SP-101)",
          registerType: "holding",
          address: 0,
          registerLabel: "40001",
          dataType: "int16",
          scale: 0.1,
          unit: "°C",
          access: "RW",
          minVal: 5.0,
          maxVal: 15.0,
          maxStepDelta: 3.0,
          alarmLow: 4.5,
          alarmHigh: 16.0,
          requireHitl: false,
          description: "Target chilled water supply setpoint (5.0..15.0 °C, max step 3.0 °C per command)",
        },
        {
          tagKey: "vfd_pump_freq_hz",
          displayName: "主循环泵变频器频率 (VFD-101)",
          registerType: "holding",
          address: 1,
          registerLabel: "40002",
          dataType: "uint16",
          scale: 0.1,
          unit: "Hz",
          access: "RW",
          minVal: 22.0,
          maxVal: 50.0,
          maxStepDelta: 10.0,
          alarmLow: 20.0,
          alarmHigh: 51.0,
          requireHitl: false,
          description: "Inovance MD810 VFD frequency setpoint (22.0..50.0 Hz, slew limit 10 Hz/write)",
        },
        {
          tagKey: "bypass_valve_opening_pct",
          displayName: "压差旁通电动调节阀开度 (CV-103)",
          registerType: "holding",
          address: 2,
          registerLabel: "40003",
          dataType: "uint16",
          scale: 1.0,
          unit: "%",
          access: "RW",
          minVal: 5,
          maxVal: 100,
          maxStepDelta: 35,
          alarmLow: null,
          alarmHigh: null,
          requireHitl: false,
          description: "Motorized proportional differential-pressure bypass valve CV-103 (5..100%)",
        },
        {
          tagKey: "heat_load_sim_kw",
          displayName: "产线工艺热负荷 (Q-LOAD)",
          registerType: "holding",
          address: 3,
          registerLabel: "40004",
          dataType: "uint16",
          scale: 0.1,
          unit: "kW",
          access: "RW",
          minVal: 20.0,
          maxVal: 260.0,
          maxStepDelta: 80.0,
          alarmLow: null,
          alarmHigh: 240.0,
          requireHitl: false,
          description: "Fab process thermal heat rejection load (kW)",
        },
        {
          tagKey: "main_chiller_run_coil",
          displayName: "冷水主机启停主接触器 (KM-101)",
          registerType: "coil",
          address: 0,
          registerLabel: "00001",
          dataType: "bool",
          scale: 1.0,
          unit: "",
          access: "RW",
          minVal: 0,
          maxVal: 1,
          maxStepDelta: null,
          alarmLow: null,
          alarmHigh: null,
          requireHitl: true,
          description: "Main chiller compressor contactor KM-101 (Stopping or starting always requires HITL supervisor sign-off)",
        },
      ];

      const insertTag = this.db.prepare(`
        INSERT INTO asset_tags (
          asset_id, tag_key, display_name, register_type, address, register_label,
          data_type, scale, unit, access, min_val, max_val, max_step_delta,
          alarm_low, alarm_high, require_hitl, description
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const t of defaultTags) {
        insertTag.run(
          "PLANT-CHILLER-01",
          t.tagKey,
          t.displayName,
          t.registerType,
          t.address,
          t.registerLabel,
          t.dataType,
          t.scale,
          t.unit,
          t.access,
          t.minVal,
          t.maxVal,
          t.maxStepDelta,
          t.alarmLow,
          t.alarmHigh,
          t.requireHitl ? 1 : 0,
          t.description
        );
      }
    } else {
      // Ensure embedded loopback asset port matches current runtime bound port
      this.db
        .prepare("UPDATE industrial_assets SET port = ? WHERE id = 'PLANT-CHILLER-01' AND host = '127.0.0.1'")
        .run(defaultModbusPort);
    }

    // Seed default enterprise webhook loopbacks / templates if empty
    const whCount = (this.db.prepare("SELECT COUNT(*) as cnt FROM webhook_channels").get() as { cnt: number }).cnt;
    if (whCount === 0) {
      this.createWebhookChannel({
        name: "飞书制造安全值班群 (Feishu SecOps Bot)",
        provider: "feishu",
        url: "http://127.0.0.1:0/loopback-feishu-inspector",
        secret: "sec_feishu_hmac_demo_key",
        events: ["hitl.created", "twin.blocked", "alarm.critical"],
        enabled: true,
      });
      this.createWebhookChannel({
        name: "钉钉设备工程审批机器人 (DingTalk OT Duty)",
        provider: "dingtalk",
        url: "http://127.0.0.1:0/loopback-dingtalk-inspector",
        secret: "SEC_dingtalk_sign_demo",
        events: ["hitl.created", "twin.blocked"],
        enabled: true,
      });
    }
  }

  // ---- Asset & Register Map Operations ----
  listAssets(): IndustrialAsset[] {
    const rows = this.db.prepare("SELECT * FROM industrial_assets ORDER BY created_at ASC").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      vendorModel: String(r.vendor_model),
      zone: String(r.zone),
      protocol: r.protocol as "modbus-tcp" | "modbus-rtu",
      host: String(r.host),
      port: Number(r.port),
      unitId: Number(r.unit_id),
      serialPath: r.serial_path ? String(r.serial_path) : null,
      baudRate: Number(r.baud_rate),
      pollIntervalMs: Number(r.poll_interval_ms),
      enabled: Number(r.enabled) === 1,
      createdAt: String(r.created_at),
    }));
  }

  getAsset(assetId: string): IndustrialAsset | undefined {
    return this.listAssets().find((a) => a.id === assetId);
  }

  listAssetTags(assetId: string): AssetTagDefinition[] {
    const rows = this.db
      .prepare("SELECT * FROM asset_tags WHERE asset_id = ? ORDER BY register_type ASC, address ASC")
      .all(assetId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      assetId: String(r.asset_id),
      tagKey: String(r.tag_key),
      displayName: String(r.display_name),
      registerType: r.register_type as AssetTagDefinition["registerType"],
      address: Number(r.address),
      registerLabel: String(r.register_label),
      dataType: r.data_type as AssetTagDefinition["dataType"],
      scale: Number(r.scale),
      unit: String(r.unit),
      access: r.access as "RO" | "RW",
      minVal: r.min_val !== null ? Number(r.min_val) : null,
      maxVal: r.max_val !== null ? Number(r.max_val) : null,
      maxStepDelta: r.max_step_delta !== null ? Number(r.max_step_delta) : null,
      alarmLow: r.alarm_low !== null ? Number(r.alarm_low) : null,
      alarmHigh: r.alarm_high !== null ? Number(r.alarm_high) : null,
      requireHitl: Number(r.require_hitl) === 1,
      description: String(r.description),
    }));
  }

  upsertAssetWithTags(asset: Omit<IndustrialAsset, "createdAt">, tags: Omit<AssetTagDefinition, "assetId">[]): IndustrialAsset {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO industrial_assets (id, name, vendor_model, zone, protocol, host, port, unit_id, serial_path, baud_rate, poll_interval_ms, enabled, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name, vendor_model=excluded.vendor_model, zone=excluded.zone,
          protocol=excluded.protocol, host=excluded.host, port=excluded.port, unit_id=excluded.unit_id,
          serial_path=excluded.serial_path, baud_rate=excluded.baud_rate, poll_interval_ms=excluded.poll_interval_ms,
          enabled=excluded.enabled
      `)
      .run(
        asset.id,
        asset.name,
        asset.vendorModel,
        asset.zone,
        asset.protocol,
        asset.host,
        asset.port,
        asset.unitId,
        asset.serialPath,
        asset.baudRate,
        asset.pollIntervalMs,
        asset.enabled ? 1 : 0,
        now
      );

    if (tags.length > 0) {
      this.db.prepare("DELETE FROM asset_tags WHERE asset_id = ?").run(asset.id);
      const ins = this.db.prepare(`
        INSERT INTO asset_tags (
          asset_id, tag_key, display_name, register_type, address, register_label,
          data_type, scale, unit, access, min_val, max_val, max_step_delta,
          alarm_low, alarm_high, require_hitl, description
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const t of tags) {
        ins.run(
          asset.id,
          t.tagKey,
          t.displayName,
          t.registerType,
          t.address,
          t.registerLabel,
          t.dataType,
          t.scale,
          t.unit,
          t.access,
          t.minVal,
          t.maxVal,
          t.maxStepDelta,
          t.alarmLow,
          t.alarmHigh,
          t.requireHitl ? 1 : 0,
          t.description
        );
      }
    }
    return this.getAsset(asset.id)!;
  }

  deleteAsset(assetId: string): boolean {
    if (assetId === "PLANT-CHILLER-01") return false; // Protect core built-in plant twin
    const res = this.db.prepare("DELETE FROM industrial_assets WHERE id = ?").run(assetId);
    return Number(res.changes) > 0;
  }

  // ---- IEC 62443 Scoped RBAC API Keys ----
  issueApiKey(name: string, role: RbacRole, allowedZones: string[] = ["*"]): { rawKey: string; record: RbacApiKeyRecord } {
    const id = `key_${crypto.randomUUID().slice(0, 8)}`;
    const rawSecret = `sgk_${role.slice(0, 3)}_${crypto.randomBytes(18).toString("hex")}`;
    const keyPrefix = rawSecret.slice(0, 14) + "...";
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO rbac_api_keys (id, name, role, key_prefix, key_sha256, allowed_zones, created_at, revoked)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0)
      `)
      .run(id, name, role, keyPrefix, sha256Hex(rawSecret), JSON.stringify(allowedZones), now);

    return {
      rawKey: rawSecret,
      record: {
        id,
        name,
        role,
        keyPrefix,
        allowedZones,
        createdAt: now,
        lastUsedAt: null,
        revoked: false,
      },
    };
  }

  verifyApiKey(rawToken: string): RbacApiKeyRecord | null {
    const hash = sha256Hex(rawToken.trim());
    const row = this.db
      .prepare("SELECT * FROM rbac_api_keys WHERE key_sha256 = ? AND revoked = 0")
      .get(hash) as Record<string, unknown> | undefined;
    if (!row) return null;
    const now = new Date().toISOString();
    this.db.prepare("UPDATE rbac_api_keys SET last_used_at = ? WHERE id = ?").run(now, String(row.id));
    return {
      id: String(row.id),
      name: String(row.name),
      role: row.role as RbacRole,
      keyPrefix: String(row.key_prefix),
      allowedZones: JSON.parse(String(row.allowed_zones || '["*"]')),
      createdAt: String(row.created_at),
      lastUsedAt: now,
      revoked: false,
    };
  }

  listApiKeys(): RbacApiKeyRecord[] {
    const rows = this.db.prepare("SELECT * FROM rbac_api_keys ORDER BY created_at DESC").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      role: r.role as RbacRole,
      keyPrefix: String(r.key_prefix),
      allowedZones: JSON.parse(String(r.allowed_zones || '["*"]')),
      createdAt: String(r.created_at),
      lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
      revoked: Number(r.revoked) === 1,
    }));
  }

  revokeApiKey(id: string): boolean {
    const res = this.db.prepare("UPDATE rbac_api_keys SET revoked = 1 WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // ---- Enterprise Webhooks (Feishu / DingTalk / WeCom / Slack) ----
  createWebhookChannel(input: {
    name: string;
    provider: WebhookProvider;
    url: string;
    secret?: string;
    events: string[];
    enabled?: boolean;
  }): WebhookChannelRecord {
    const id = `wh_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO webhook_channels (id, name, provider, url, secret, events, enabled, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(id, input.name, input.provider, input.url, input.secret ?? "", JSON.stringify(input.events), input.enabled !== false ? 1 : 0, now);
    return {
      id,
      name: input.name,
      provider: input.provider,
      url: input.url,
      secret: input.secret ?? "",
      events: input.events,
      enabled: input.enabled !== false,
      createdAt: now,
    };
  }

  listWebhookChannels(): WebhookChannelRecord[] {
    const rows = this.db.prepare("SELECT * FROM webhook_channels ORDER BY created_at ASC").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      provider: r.provider as WebhookProvider,
      url: String(r.url),
      secret: String(r.secret),
      events: JSON.parse(String(r.events || "[]")),
      enabled: Number(r.enabled) === 1,
      createdAt: String(r.created_at),
    }));
  }

  deleteWebhookChannel(id: string): boolean {
    const res = this.db.prepare("DELETE FROM webhook_channels WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  recordWebhookDelivery(entry: Omit<WebhookDeliveryLog, "id" | "timestamp">): WebhookDeliveryLog {
    const id = `dlv_${crypto.randomUUID().slice(0, 8)}`;
    const timestamp = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO webhook_deliveries (
          id, channel_id, channel_name, provider, event_type,
          status_code, success, latency_ms, payload_preview, response_preview, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        entry.channelId,
        entry.channelName,
        entry.provider,
        entry.eventType,
        entry.statusCode,
        entry.success ? 1 : 0,
        entry.latencyMs,
        entry.payloadPreview.slice(0, 1800),
        entry.responsePreview.slice(0, 400),
        timestamp
      );
    return { id, timestamp, ...entry };
  }

  listWebhookDeliveries(limit = 30): WebhookDeliveryLog[] {
    const rows = this.db
      .prepare("SELECT * FROM webhook_deliveries ORDER BY timestamp DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      channelId: String(r.channel_id),
      channelName: String(r.channel_name),
      provider: r.provider as WebhookProvider,
      eventType: String(r.event_type),
      statusCode: Number(r.status_code),
      success: Number(r.success) === 1,
      latencyMs: Number(r.latency_ms),
      payloadPreview: String(r.payload_preview),
      responsePreview: String(r.response_preview),
      timestamp: String(r.timestamp),
    }));
  }

  // ---- SQLite Persistence for LLM Cost Circuit Breaker ----
  saveCostBucket(bucket: {
    id: string;
    scope: string;
    ref: string;
    budgetUsd: number;
    spentUsd: number;
    tokenIn: number;
    tokenOut: number;
    breached: boolean;
    breachedAt: string | null;
  }): void {
    this.db
      .prepare(`
        INSERT INTO llm_cost_buckets (id, scope, ref, budget_usd, spent_usd, token_in, token_out, breached, breached_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          budget_usd = excluded.budget_usd,
          spent_usd = excluded.spent_usd,
          token_in = excluded.token_in,
          token_out = excluded.token_out,
          breached = excluded.breached,
          breached_at = excluded.breached_at
      `)
      .run(
        bucket.id,
        bucket.scope,
        bucket.ref,
        bucket.budgetUsd,
        bucket.spentUsd,
        bucket.tokenIn,
        bucket.tokenOut,
        bucket.breached ? 1 : 0,
        bucket.breachedAt
      );
  }

  loadCostBuckets(): Array<{
    id: string;
    scope: "global" | "asset" | "session";
    ref: string;
    budgetUsd: number;
    spentUsd: number;
    tokenIn: number;
    tokenOut: number;
    breached: boolean;
    breachedAt: string | null;
  }> {
    const rows = this.db.prepare("SELECT * FROM llm_cost_buckets").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      scope: r.scope as "global" | "asset" | "session",
      ref: String(r.ref),
      budgetUsd: Number(r.budget_usd),
      spentUsd: Number(r.spent_usd),
      tokenIn: Number(r.token_in),
      tokenOut: Number(r.token_out),
      breached: Number(r.breached) === 1,
      breachedAt: r.breached_at ? String(r.breached_at) : null,
    }));
  }

  appendCostRecord(rec: {
    ts: string;
    bucketId: string;
    scope: string;
    ref: string;
    model: string;
    tokenIn: number;
    tokenOut: number;
    costUsd: number;
    autoDegraded: boolean;
  }): void {
    this.db
      .prepare(`
        INSERT INTO llm_cost_records (ts, bucket_id, scope, ref, model, token_in, token_out, cost_usd, auto_degraded)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(rec.ts, rec.bucketId, rec.scope, rec.ref, rec.model, rec.tokenIn, rec.tokenOut, rec.costUsd, rec.autoDegraded ? 1 : 0);
  }

  loadRecentCostRecords(limit = 30): Array<{
    ts: string;
    bucketId: string;
    scope: "global" | "asset" | "session";
    ref: string;
    model: string;
    tokenIn: number;
    tokenOut: number;
    costUsd: number;
    autoDegraded: boolean;
  }> {
    const rows = this.db
      .prepare("SELECT * FROM llm_cost_records ORDER BY id DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      ts: String(r.ts),
      bucketId: String(r.bucket_id),
      scope: r.scope as "global" | "asset" | "session",
      ref: String(r.ref),
      model: String(r.model),
      tokenIn: Number(r.token_in),
      tokenOut: Number(r.token_out),
      costUsd: Number(r.cost_usd),
      autoDegraded: Number(r.auto_degraded) === 1,
    }));
  }

  // ---- SQLite Persistence for Agent Decision Replayer ----
  saveDecisionTrace(trace: {
    traceId: string;
    ts: string;
    userId: string;
    intent: string;
    nodesJson: string;
    initialStateJson: string | null;
    baselineEndStateJson: string | null;
  }): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO agent_decision_traces (
          trace_id, ts, user_id, intent, nodes_json, initial_state_json, baseline_end_state_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        trace.traceId,
        trace.ts,
        trace.userId,
        trace.intent,
        trace.nodesJson,
        trace.initialStateJson,
        trace.baselineEndStateJson
      );
  }

  loadDecisionTraces(limit = 100): Array<{
    traceId: string;
    ts: string;
    userId: string;
    intent: string;
    nodesJson: string;
    initialStateJson: string | null;
    baselineEndStateJson: string | null;
  }> {
    const rows = this.db
      .prepare("SELECT * FROM agent_decision_traces ORDER BY ts DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      traceId: String(r.trace_id),
      ts: String(r.ts),
      userId: String(r.user_id),
      intent: String(r.intent),
      nodesJson: String(r.nodes_json),
      initialStateJson: r.initial_state_json ? String(r.initial_state_json) : null,
      baselineEndStateJson: r.baseline_end_state_json ? String(r.baseline_end_state_json) : null,
    }));
  }

  // ---- Universal Upstream MCP Reverse Proxy Registry ----
  upsertUpstream(input: Omit<UpstreamMcpConfig, "createdAt">): UpstreamMcpConfig {
    const existing = this.getUpstream(input.id);
    const createdAt = existing?.createdAt ?? new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO mcp_upstreams (id, name, transport, command, args_json, env_json, url, headers_json, enabled, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          transport = excluded.transport,
          command = excluded.command,
          args_json = excluded.args_json,
          env_json = excluded.env_json,
          url = excluded.url,
          headers_json = excluded.headers_json,
          enabled = excluded.enabled
      `)
      .run(
        input.id,
        input.name,
        input.transport,
        input.command ?? null,
        JSON.stringify(input.args ?? []),
        JSON.stringify(input.env ?? {}),
        input.url ?? null,
        JSON.stringify(input.headers ?? {}),
        input.enabled !== false ? 1 : 0,
        createdAt
      );
    return this.getUpstream(input.id)!;
  }

  private mapUpstreamRow(r: Record<string, unknown>): UpstreamMcpConfig {
    return {
      id: String(r.id),
      name: String(r.name),
      transport: r.transport as "stdio" | "http",
      command: r.command ? String(r.command) : null,
      args: JSON.parse(String(r.args_json || "[]")) as string[],
      env: JSON.parse(String(r.env_json || "{}")) as Record<string, string>,
      url: r.url ? String(r.url) : null,
      headers: JSON.parse(String(r.headers_json || "{}")) as Record<string, string>,
      enabled: Number(r.enabled) === 1,
      createdAt: String(r.created_at),
    };
  }

  getUpstream(id: string): UpstreamMcpConfig | null {
    const row = this.db.prepare("SELECT * FROM mcp_upstreams WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.mapUpstreamRow(row) : null;
  }

  listUpstreams(): UpstreamMcpConfig[] {
    const rows = this.db.prepare("SELECT * FROM mcp_upstreams ORDER BY created_at ASC").all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapUpstreamRow(r));
  }

  deleteUpstream(id: string): boolean {
    const res = this.db.prepare("DELETE FROM mcp_upstreams WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // ---- Hardware Datasheet & PLC Manual RAG (SQLite FTS5 BM25 + CJK fallback) ----
  insertManualWithChunks(
    manual: Omit<HardwareManualRecord, "createdAt" | "chunkCount">,
    chunks: Array<{ pageNum: number; sectionTitle: string; content: string }>
  ): HardwareManualRecord {
    const createdAt = new Date().toISOString();
    // Clean up if replacing an existing manual with the same ID
    this.deleteManual(manual.id);

    this.db
      .prepare(`
        INSERT INTO hardware_manuals (id, title, filename, device_model, mime_type, page_count, chunk_count, size_bytes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        manual.id,
        manual.title,
        manual.filename,
        manual.deviceModel,
        manual.mimeType,
        manual.pageCount,
        chunks.length,
        manual.sizeBytes,
        createdAt
      );

    const insChunk = this.db.prepare(`
      INSERT INTO manual_chunks (manual_id, page_num, section_title, content)
      VALUES (?, ?, ?, ?)
    `);
    const insFts = this.db.prepare(`
      INSERT INTO manual_chunks_fts (manual_id, chunk_id, title, content)
      VALUES (?, ?, ?, ?)
    `);

    for (const c of chunks) {
      const info = insChunk.run(manual.id, c.pageNum, c.sectionTitle, c.content);
      const chunkId = Number(info.lastInsertRowid);
      insFts.run(manual.id, chunkId, `${manual.title} ${manual.deviceModel} ${c.sectionTitle}`, c.content);
    }

    return { ...manual, chunkCount: chunks.length, createdAt };
  }

  listManuals(): HardwareManualRecord[] {
    const rows = this.db.prepare("SELECT * FROM hardware_manuals ORDER BY created_at DESC").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      filename: String(r.filename),
      deviceModel: String(r.device_model),
      mimeType: String(r.mime_type),
      pageCount: Number(r.page_count),
      chunkCount: Number(r.chunk_count),
      sizeBytes: Number(r.size_bytes),
      createdAt: String(r.created_at),
    }));
  }

  deleteManual(id: string): boolean {
    this.db.prepare("DELETE FROM manual_chunks_fts WHERE manual_id = ?").run(id);
    const res = this.db.prepare("DELETE FROM hardware_manuals WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  searchManualChunks(query: string, opts: { manualId?: string; limit?: number } = {}): ManualSearchHit[] {
    const q = query.trim();
    const limit = Math.max(1, Math.min(20, opts.limit ?? 6));
    if (!q) return [];

    const hits = new Map<number, ManualSearchHit>();

    // 1. Tokenized FTS5 BM25 search (fast & accurate for registers, hex, English terms, spaced phrases)
    const tokens = q
      .replace(/[^\p{L}\p{N}_]+/gu, " ")
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 1)
      .slice(0, 8);

    if (tokens.length > 0) {
      const ftsExpr = tokens.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
      try {
        const sql = `
          SELECT c.id AS chunk_id, c.manual_id, m.title AS manual_title, m.device_model,
                 c.page_num, c.section_title, c.content,
                 bm25(manual_chunks_fts) AS rank_score
          FROM manual_chunks_fts
          JOIN manual_chunks c ON c.id = CAST(manual_chunks_fts.chunk_id AS INTEGER)
          JOIN hardware_manuals m ON m.id = c.manual_id
          WHERE manual_chunks_fts MATCH ?
          ${opts.manualId ? "AND c.manual_id = ?" : ""}
          ORDER BY rank_score ASC
          LIMIT ?
        `;
        const rows = (
          opts.manualId
            ? this.db.prepare(sql).all(ftsExpr, opts.manualId, limit)
            : this.db.prepare(sql).all(ftsExpr, limit)
        ) as Array<Record<string, unknown>>;

        for (const r of rows) {
          const cid = Number(r.chunk_id);
          const content = String(r.content);
          const sectionTitle = String(r.section_title);
          let score = Number(Math.abs(Number(r.rank_score) || 0).toFixed(4));
          if (score < 0.0001) {
            // Small-corpus IDF in SQLite FTS5 can evaluate bm25() to 0; fall back to TF-weighted score
            const hay = `${sectionTitle} ${content}`.toLowerCase();
            let tf = 0;
            for (const t of tokens) {
              const needle = t.toLowerCase();
              let idx = hay.indexOf(needle);
              while (idx !== -1) {
                tf += 1;
                idx = hay.indexOf(needle, idx + needle.length);
              }
            }
            score = Number((0.6 + Math.min(1.4, tf * 0.15)).toFixed(4));
          }
          hits.set(cid, {
            chunkId: cid,
            manualId: String(r.manual_id),
            manualTitle: String(r.manual_title),
            deviceModel: String(r.device_model),
            pageNum: Number(r.page_num),
            sectionTitle,
            score,
            snippet: content.slice(0, 260),
            content,
          });
        }
      } catch {
        /* FTS syntax fallback handled below */
      }
    }

    // 2. Substring LIKE fallback for unspaced CJK technical terms (e.g., "过压保护", "变频器参数")
    if (hits.size < limit) {
      const likeTerms = [q, ...tokens.filter((t) => t.length >= 2)].slice(0, 4);
      for (const term of likeTerms) {
        if (hits.size >= limit) break;
        const sql = `
          SELECT c.id AS chunk_id, c.manual_id, m.title AS manual_title, m.device_model,
                 c.page_num, c.section_title, c.content
          FROM manual_chunks c
          JOIN hardware_manuals m ON m.id = c.manual_id
          WHERE (c.content LIKE ? OR c.section_title LIKE ? OR m.title LIKE ?)
          ${opts.manualId ? "AND c.manual_id = ?" : ""}
          LIMIT ?
        `;
        const pat = `%${term}%`;
        const rows = (
          opts.manualId
            ? this.db.prepare(sql).all(pat, pat, pat, opts.manualId, limit)
            : this.db.prepare(sql).all(pat, pat, pat, limit)
        ) as Array<Record<string, unknown>>;

        for (const r of rows) {
          const cid = Number(r.chunk_id);
          if (hits.has(cid)) continue;
          const content = String(r.content);
          const idx = content.toLowerCase().indexOf(term.toLowerCase());
          const start = Math.max(0, idx - 60);
          const snippet = (start > 0 ? "..." : "") + content.slice(start, start + 260);
          hits.set(cid, {
            chunkId: cid,
            manualId: String(r.manual_id),
            manualTitle: String(r.manual_title),
            deviceModel: String(r.device_model),
            pageNum: Number(r.page_num),
            sectionTitle: String(r.section_title),
            score: 0.5,
            snippet,
            content,
          });
        }
      }
    }

    return Array.from(hits.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  // ---- Persistent MCP Traffic Log (survives process restarts) ----
  appendTrafficLog(ev: PersistedTrafficEvent): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO mcp_traffic_log
        (id, ts, source, upstream_id, tool, caller_role, args_preview, verdict, rule_id, latency_ms, xpia_flagged, response_preview)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        ev.id,
        ev.ts,
        ev.source,
        ev.upstreamId,
        ev.tool,
        ev.callerRole,
        ev.argsPreview,
        ev.verdict,
        ev.ruleId,
        ev.latencyMs,
        ev.xpiaFlagged ? 1 : 0,
        ev.responsePreview
      );

    // Keep SQLite traffic table bounded to most recent 500 entries
    this.db
      .prepare(`
        DELETE FROM mcp_traffic_log
        WHERE id NOT IN (SELECT id FROM mcp_traffic_log ORDER BY ts DESC LIMIT 500)
      `)
      .run();
  }

  listTrafficLog(limit = 80): PersistedTrafficEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM mcp_traffic_log ORDER BY ts DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      ts: String(r.ts),
      source: (r.source === "upstream" ? "upstream" : "builtin") as "builtin" | "upstream",
      upstreamId: String(r.upstream_id),
      tool: String(r.tool),
      callerRole: String(r.caller_role),
      argsPreview: String(r.args_preview),
      verdict: String(r.verdict) as PersistedTrafficEvent["verdict"],
      ruleId: String(r.rule_id),
      latencyMs: Number(r.latency_ms),
      xpiaFlagged: Boolean(r.xpia_flagged),
      responsePreview: String(r.response_preview),
    }));
  }

  // ---- YAML Policy Revision History & Rollback ----
  savePolicyRevision(authorRole: string, note: string, yamlContent: string): PolicyRevisionRecord {
    const ts = new Date().toISOString();
    const res = this.db
      .prepare("INSERT INTO policy_revisions (ts, author_role, note, yaml_content) VALUES (?, ?, ?, ?)")
      .run(ts, authorRole, note, yamlContent);
    return {
      id: Number(res.lastInsertRowid),
      ts,
      authorRole,
      note,
      yamlContent,
    };
  }

  listPolicyRevisions(limit = 30): PolicyRevisionRecord[] {
    const rows = this.db
      .prepare("SELECT id, ts, author_role, note, yaml_content FROM policy_revisions ORDER BY id DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      ts: String(r.ts),
      authorRole: String(r.author_role),
      note: String(r.note),
      yamlContent: String(r.yaml_content),
    }));
  }

  getPolicyRevision(id: number): PolicyRevisionRecord | null {
    const r = this.db
      .prepare("SELECT id, ts, author_role, note, yaml_content FROM policy_revisions WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: Number(r.id),
      ts: String(r.ts),
      authorRole: String(r.author_role),
      note: String(r.note),
      yamlContent: String(r.yaml_content),
    };
  }

  close(): void {
    try { this.db.close(); } catch { /* ignore */ }
  }
}
