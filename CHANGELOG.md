# Changelog

All notable changes to SerialGuard MCP are documented here.

## [5.1.0] - 2026-12-15

### Added
- Restored the hardware digital twin front-and-center in the UI and added a unified
  history center for audit and decision review.
- Hardened RBAC, WebSocket and authentication paths; fixed BMS, BM25, policy
  and version reporting issues; polished UI, i18n and 403 error UX.

## [5.0.0] - 2026-12-15

### Added
- Product-first UX redesign: executive security posture, 30s security theater,
  3-step onboarding and policy templates.

## [4.1.0] - 2026-12-15

### Added
- 4-role enterprise hardening, SQLite traffic logging, policy rollback,
  zone-based RBAC, signed callbacks and executive report.

## [4.0.0] - 2026-12-15

### Added
- Universal MCP security reverse proxy.
- PDF datasheet RAG (unpdf + FTS5).
- FUXA SCADA stack integration.
- Minimalist 4-tab gateway UI.

## [3.0.0] - 2026-12-13

### Added
- **19-tool MCP server** over Streamable HTTP and Stdio.
- **60s digital twin** pre-execution prediction with TOCTOU drift abort.
- **Innovation layer** — LLM cost circuit breaker, XPIA firmware-injection scanner,
  AI decision replayer with GraphDiff.
- **Deterministic safety planner** as the no-API-key fallback (replaces the prior
  hardcoded offline ReAct regex branches).
- **Observability** — OpenTelemetry tracing, structured NDJSON logging, Prometheus
  metrics, OpenAPI 3.1 + Scalar UI, health/readiness probes, graceful shutdown.
- **Deployment** — multi-stage Dockerfile (non-root, tini, HEALTHCHECK), docker-compose
  with observability profile, Helm chart, Kubernetes manifests.

### Fixed
- `llm-agent.ts` no-API-key path now uses a data-driven intent→plan→reflect planner
  instead of hardcoded regex if-else branches.
- Decision replayer now captures the real plant physical state for GraphDiff (was `null`).

## [2.0.0] - 2025

### Added
- Policy-as-Code YAML + Jexl engine with dry-run and hot reload.
- Wokwi digital-twin UI, xterm.js serial terminal, uPlot oscilloscope.
- Physical ESP32 thermal-rig firmware.

## [1.0.0] - 2025

### Added
- Initial MCP server with serial / Modbus guardrails.
