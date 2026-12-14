// ============================================================================
// Enterprise Graceful Shutdown Orchestrator (SIGTERM / SIGINT aware)
// Drains HTTP connections, closes MQTT/Modbus brokers, SQLite WAL flush, sandbox
// sessions; honors Kubernetes terminationGracePeriodSeconds via timeout.
// ============================================================================

import { logger } from "./logger.js";
import { config } from "../config/index.js";

export type ShutdownHook = () => Promise<void>;

export class GracefulShutdown {
  private hooks: ShutdownHook[] = [];
  private shuttingDown = false;

  onShutdown(hook: ShutdownHook): void {
    this.hooks.push(hook);
  }

  async run(reason: string): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    logger.warn("Graceful shutdown initiated", { reason, pendingHooks: this.hooks.length });

    const timeout = config.shutdown.gracefulTimeoutMs;
    const forceExit = setTimeout(() => {
      logger.error("Graceful shutdown timed out — forcing exit", { timeoutMs: timeout });
      process.exit(1);
    }, timeout);
    forceExit.unref();

    for (const hook of this.hooks) {
      try {
        await hook();
      } catch (e) {
        logger.error("Shutdown hook failed", { error: e instanceof Error ? e.message : String(e) });
      }
    }
    clearTimeout(forceExit);
    logger.info("Graceful shutdown complete", { reason });
  }

  attach(): void {
    process.on("SIGTERM", () => this.run("SIGTERM"));
    process.on("SIGINT", () => this.run("SIGINT"));
  }
}
