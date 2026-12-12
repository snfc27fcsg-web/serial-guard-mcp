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
