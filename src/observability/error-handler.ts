// ============================================================================
// Express Centralized Error Handler
// Maps thrown errors to a safe JSON body with `errorId` for ops correlation.
// ============================================================================

import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { logger } from "./logger.js";

const API_PREFIXES = ["/api", "/mcp", "/metrics", "/health", "/openapi.json", "/version", "/docs"];

export function notFoundHandler(req: Request, res: Response, next: NextFunction): void {
  const isApi = API_PREFIXES.some((p) => req.path.startsWith(p));
  if (!isApi) {
    // Let SPA static handler pick it up (browser route refresh)
    next();
    return;
  }
  res.status(404).json({
    error: "route_not_found",
    path: req.path,
    requestId: (req as Request & { requestId?: string }).requestId,
  });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = (req as Request & { requestId?: string }).requestId || crypto.randomUUID();
  const status = (err as { status?: number; statusCode?: number })?.status ?? 500;
  const message = err instanceof Error ? err.message : String(err);
  logger.error("unhandled error", {
    requestId,
    method: req.method,
    path: req.path,
    status,
    message,
    stack: err instanceof Error ? err.stack?.split("\n").slice(0, 5).join(" | ") : undefined,
  });
  if (!res.headersSent) {
    res.status(status).json({
      error: status >= 500 ? "internal_error" : "request_rejected",
      message: status >= 500 ? "Internal server error — contact ops with this requestId" : message,
      requestId,
    });
  }
}
