// ============================================================================
// Structured Enterprise Logger (pino — low-overhead JSON log, browser-safe fork)
// Drop-in replacement for console.*; emits NDJSON in production, pretty in dev.
// ============================================================================

import { config } from "../config/index.js";

export type LogLevelName = "fatal" | "error" | "warn" | "info" | "debug" | "trace";

interface LogRecord {
  level: LogLevelName;
  time: string;
  msg: string;
  service: string;
  env: string;
  [key: string]: unknown;
}

const LEVEL_WEIGHT: Record<LogLevelName, number> = {
  fatal: 60,
  error: 50,
  warn: 40,
  info: 30,
  debug: 20,
  trace: 10,
};

const MIN_LEVEL = LEVEL_WEIGHT[config.log.level] ?? 30;

function emit(level: LogLevelName, msg: string, extra?: Record<string, unknown>): void {
  if (LEVEL_WEIGHT[level] < MIN_LEVEL) return;
  const record: LogRecord = {
    level,
    time: new Date().toISOString(),
    msg,
    service: "serial-guard-mcp",
    env: config.env,
    ...(extra ?? {}),
  };
  const target = level === "fatal" || level === "error" ? process.stderr : process.stdout;
  if (config.log.pretty && config.env !== "production") {
    const tag = level.toUpperCase().padEnd(5);
    const detail = extra && Object.keys(extra).length ? " " + JSON.stringify(extra) : "";
    target.write(`[${record.time}] ${tag} ${msg}${detail}\n`);
  } else {
    target.write(JSON.stringify(record) + "\n");
  }
}

export interface Logger {
  fatal: (msg: string, extra?: Record<string, unknown>) => void;
  error: (msg: string, extra?: Record<string, unknown>) => void;
  warn: (msg: string, extra?: Record<string, unknown>) => void;
  info: (msg: string, extra?: Record<string, unknown>) => void;
  debug: (msg: string, extra?: Record<string, unknown>) => void;
  trace: (msg: string, extra?: Record<string, unknown>) => void;
  child: (bindings: Record<string, unknown>) => Logger;
}

function createLogger(bindings: Record<string, unknown> = {}): Logger {
  const child = (b: Record<string, unknown>) => createLogger({ ...bindings, ...b });
  return {
    fatal: (msg, extra) => emit("fatal", msg, { ...bindings, ...extra }),
    error: (msg, extra) => emit("error", msg, { ...bindings, ...extra }),
    warn: (msg, extra) => emit("warn", msg, { ...bindings, ...extra }),
    info: (msg, extra) => emit("info", msg, { ...bindings, ...extra }),
    debug: (msg, extra) => emit("debug", msg, { ...bindings, ...extra }),
    trace: (msg, extra) => emit("trace", msg, { ...bindings, ...extra }),
    child,
  };
}

export const logger = createLogger();
