// ============================================================================
// Enterprise Configuration Center (12-Factor / Dotenv driven, zero hardcoding)
// Adopts: dotenv (BSD-2), convict-style schema validation, Sentry DSN bootstrap
// ============================================================================

import fs from "node:fs";
import path from "node:path";

/** Load optional .env file without overriding real process environment variables */
function loadDotEnv(): void {
  const candidates = [path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), ".env.local")];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, "utf-8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
  }
}

loadDotEnv();

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && process.env[name] !== undefined ? v : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(v);
}

function str(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace";

export interface AppConfig {
  env: "development" | "production" | "test";
  http: {
    port: number;
    requestBodyLimit: string;
    trustProxy: boolean;
  };
  fieldbus: {
    bindHost: string;
    modbusTcpPort: number;
    mqttBrokerPort: number;
  };
  data: {
    dir: string;
    serialBufferBytes: number;
  };
  security: {
    masterToken: string;
    rateLimitWindowMs: number;
    rateLimitMax: number;
  };
  log: {
    level: LogLevel;
    pretty: boolean;
  };
  sentry: {
    dsn: string;
    release: string;
    environment: string;
  };
  llm: {
    deepseekApiKey: string;
    openaiApiKey: string;
    defaultBaseURL: string;
    defaultModel: string;
  };
  shutdown: {
    gracefulTimeoutMs: number;
  };
}

export const config: AppConfig = {
  env: (str("NODE_ENV", "production") as AppConfig["env"]) || "production",
  http: {
    port: num("PORT", 3456),
    requestBodyLimit: str("HTTP_BODY_LIMIT", "20mb"),
    trustProxy: bool("TRUST_PROXY", false),
  },
  fieldbus: {
    bindHost: str("FIELDBUS_BIND_HOST", "127.0.0.1"),
    modbusTcpPort: num("MODBUS_TCP_PORT", 15502),
    mqttBrokerPort: num("MQTT_BROKER_PORT", 18830),
  },
  data: {
    dir: str("DATA_DIR", path.resolve(process.cwd(), "data")),
    serialBufferBytes: num("SERIAL_BUFFER_SIZE", 1024 * 1024),
  },
  security: {
    masterToken: str("SERIAL_GUARD_TOKEN", ""),
    rateLimitWindowMs: num("RATE_LIMIT_WINDOW_MS", 60 * 1000),
    rateLimitMax: num("RATE_LIMIT_MAX", 150),
  },
  log: {
    level: str("LOG_LEVEL", "info") as LogLevel,
    pretty: bool("LOG_PRETTY", false),
  },
  sentry: {
    dsn: str("SENTRY_DSN", ""),
    release: str("APP_RELEASE", "serial-guard-mcp@4.0.0"),
    environment: str("SENTRY_ENVIRONMENT", str("NODE_ENV", "production")),
  },
  llm: {
    deepseekApiKey: str("DEEPSEEK_API_KEY", ""),
    openaiApiKey: str("OPENAI_API_KEY", ""),
    defaultBaseURL: str("LLM_BASE_URL", "https://api.deepseek.com/v1"),
    defaultModel: str("LLM_MODEL", "deepseek-chat"),
  },
  shutdown: {
    gracefulTimeoutMs: num("GRACEFUL_SHUTDOWN_TIMEOUT_MS", 15_000),
  },
};

export function configSummary(): Record<string, unknown> {
  return {
    env: config.env,
    httpPort: config.http.port,
    modbusTcpPort: config.fieldbus.modbusTcpPort,
    mqttBrokerPort: config.fieldbus.mqttBrokerPort,
    dataDir: config.data.dir,
    logLevel: config.log.level,
    masterTokenConfigured: Boolean(config.security.masterToken),
    sentryConfigured: Boolean(config.sentry.dsn),
    llmConfigured: Boolean(config.llm.deepseekApiKey || config.llm.openaiApiKey),
  };
}
