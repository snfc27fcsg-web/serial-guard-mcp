# Changelog

All notable changes to SerialGuard MCP are documented here.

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
