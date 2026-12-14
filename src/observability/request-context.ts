// ============================================================================
// Request-ID Correlation Middleware
// Injects `x-request-id` (incoming or generated), exposes via locals & headers,
// and stamps every log line produced during the request lifecycle.
// ============================================================================

import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { logger } from "./logger.js";

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers["x-request-id"];
  const requestId = typeof incoming === "string" && incoming.length <= 128 ? incoming : crypto.randomUUID();
  res.setHeader("x-request-id", requestId);
  (req as Request & { requestId?: string }).requestId = requestId;
  (res as Response & { locals: Record<string, unknown> }).locals.requestId = requestId;

  req.on("end", () => {
    if (req.path === "/metrics" || req.path === "/health/live") return;
    logger.debug("http request", {
      requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ip: req.socket.remoteAddress,
    });
  });

  next();
}
