# Third-Party Open-Source Notices

SerialGuard MCP stands on the shoulders of the following open-source projects:

1. **@yuanchilin/mcp-serial** (`https://github.com/yuanchilin/mcp-serial`)
   - License: MIT License
   - Components Adapted: Persistent multi-port ring buffer (`ring-buffer.ts`), XMODEM / XMODEM-CRC / XMODEM-1K protocol sender (`xmodem.ts`), port privacy registry (`port-privacy.ts`), log throttle (`log-throttle.ts`), multi-port session monitor (`serial-monitor.ts`), and Intel HEX / Motorola SREC firmware analyzer (`firmware-inspector.ts`).

2. **mcp-safe-actions** (`https://github.com/techsaurabh-394/mcp-safe-actions`)
   - License: MIT License (Copyright (c) 2026 Saurabh Pathak)
   - Components Adapted: Deterministic SHA-256 argument canonicalization, single-use cryptographic approval token store (`token-store.ts`), and TOCTOU hardware context-pinning architecture.

3. **@bvisible/mcp-ssh-manager** (`https://github.com/bvisible/mcp-ssh-manager`)
   - License: MIT License
   - Components Adapted: Control-plane UI design tokens, typography (`Karla`, `JetBrains Mono`, `Forum` under SIL OFL 1.1), blocking Human-in-the-Loop Waiting Queue UX pattern, and tool-group context optimization architecture.

4. **Aegis Runtime Policy & Audit Architecture** (`https://github.com/Justin0504/Aegis`)
   - License: MIT License
   - Architectural Reference: Append-only SHA-256 tamper-evident cryptographic audit hash-chain verification (`audit-chain.ts`).

5. **@wokwi/elements** (`https://github.com/wokwi/wokwi-elements`)
   - License: MIT License (Copyright (c) Uri Shaked)
   - Usage: Interactive electronic hardware Web Components (SSD1306 128x64 OLED, Servo actuator, NeoPixel, 7-Segment, LEDs, Physical Write-Protect Slide Switch, and Emergency Stop Pushbutton).

6. **uPlot** (`https://github.com/leeoniya/uPlot`)
   - License: MIT License (Copyright (c) Leon Sorokin)
   - Usage: High-frequency 60fps Canvas time-series digital oscilloscope for live UART telemetry waveforms.

7. **@xterm/xterm** (`https://github.com/xtermjs/xterm.js`)
   - License: MIT License
   - Usage: Live bidirectional UART RX/TX terminal emulator over WebSocket.

8. **FUXA Web-Based Process Visualization SCADA/HMI** (`https://github.com/frangoteam/FUXA`)
   - License: MIT License (Copyright (c) Frango Team)
   - Components Adapted: ISA-101 / ISA-5.1 industrial vector P&ID centrifugal pump (`proceng-pumpcentri1`) and rotary screw chiller compressor (`proceng-compscrew`) SVG mimic geometry (`ScadaPidMimicPanel.tsx`).

9. **modbus-serial** (`https://github.com/yaacov/node-modbus-serial`)
   - License: ISC License (Copyright (c) Yaacov Zamir)
   - Usage: IEEE Modbus TCP Plant Server (`ServerTCP`) and industrial PLC polling/write engine (`ModbusRTU`).

10. **Aedes & MQTT.js** (`https://github.com/moscajs/aedes`, `https://github.com/mqttjs/MQTT.js`)
    - License: MIT License
    - Usage: Embedded industrial IIoT MQTT v3.1.1/v5 broker and telemetry subscriber/bridge (`fieldbus-runtime.ts`).

11. **prom-client & OpenTelemetry JS SDK** (`https://github.com/siimon/prom-client`, `https://github.com/open-telemetry/opentelemetry-js`)
    - License: Apache License 2.0
    - Usage: CNCF OpenMetrics `/metrics` industrial gauges/counters and OTLP distributed HTTP/Express tracing.

12. **@asteasolutions/zod-to-openapi & Scalar API Reference** (`https://github.com/asteasolutions/zod-to-openapi`)
    - License: MIT License
    - Usage: Single-source-of-truth OpenAPI 3.1 schema generation (`/openapi.json`) and interactive `/docs` explorer.
