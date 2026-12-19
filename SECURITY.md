# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 5.x     | ✅        |
| < 5.0   | ❌        |

## Security Model

SerialGuard MCP is a **defense-in-depth** hardware-semantic firewall for AI agents. Its
protections are layered, not a single gate:

1. **Protocol layer** — Modbus RTU CRC-16 / LRC, G-code, SCPI and XMODEM checksums are
   validated before any byte reaches the physical bus.
2. **Policy layer** — YAML + Jexl AST policies are sandboxed and precompiled; no `eval()`.
3. **State layer** — a 60s digital twin predicts physical outcomes before commit and
   aborts on predicted over-pressure / freeze / thermal-runaway.
4. **Authorization layer** — IEC 62443-inspired RBAC with SHA-256-hashed API keys and
   single-use, argument-bound approval tokens.
5. **Audit layer** — SHA-256 chained, append-only JSONL ledger with tamper detection.

## Reporting a Vulnerability

Do **not** open a public issue for a security vulnerability. Report it privately with:

- the affected component and version,
- a minimal reproduction,
- the potential impact.

Allow 90 days for a fix before public disclosure.

## Known Limitations

- The default `SIM://` targets are **virtual hardware twins**, not physical devices.
  Physical ports use the `serialport` driver and require explicit opt-in via port names
  (`COM3`, `/dev/ttyUSB0`, …).
- The offline fallback planner is **deterministic**, not an LLM; it does not reason about
  novel inputs. For general reasoning, configure a real model API key.
- This project is a security *control plane*, not a guarantee. Production deployment
  should add network segmentation, hardware interlocks, and independent safety PLCs.
