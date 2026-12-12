# SerialGuard MCP v2.0 — 面向具身智能与工业串口的 AI Agent 硬件语义防火墙

> **Policy-as-Code (YAML + Jexl AST) · 15-Tool MCP Server (Streamable HTTP + Stdio) · Binary Modbus RTU / G-code / SCPI / XMODEM-CRC · Wokwi Digital Twin · Physical ESP32 Firmware · Multi-Visitor Cloud Sandboxes · SHA-256 Audit Chain**

`SerialGuard MCP` 是一个开源的 **AI Agent 物理硬件安全控制平面（Hardware Control Plane & Action Firewall）**。它位于大模型（Claude / DeepSeek / OpenAI / Cursor / Antigravity）与底层物理总线（RS-232 / RS-485 Modbus RTU / UART Bootloader / 3D 打印机 G-code / 程控仪器 SCPI）之间，解决企业与工业现场最核心的落地障碍：**既让 AI Agent 拥有直接读写硬件与烧录固件的能力，又从协议层、状态机层与物理引脚层彻底杜绝提示词注入断电、热失控、过压烧板、损坏固件刷砖与死循环写风暴。**

---

## 四大核心工程壁垒

### 1. Policy-as-Code 声明式硬件规则引擎（`yaml` + `jexl` AST + `ajv`）
- **零硬编码、零 `eval()`**：所有安全策略声明在 [`policies/hardware-guardrails.yaml`](./policies/hardware-guardrails.yaml)，由 `AJV` 校验 Schema 并通过 `Jexl` 沙盒 AST 编译器预编译求值，支持 Web 端在线编辑热生效与沙盒试跑（Dry-Run）。
- **五大工业协议语义解码（[`protocol-decoder.ts`](./src/serial/protocol-decoder.ts)）**：
  - **二进制 Modbus RTU（IEEE CRC-16/MODBUS `0xA001`）& Modbus ASCII（LRC）**：自动解码 `FC 03/04/05/06/0F/10` 线圈与保持寄存器写操作，并在上总线前拦截 CRC 损坏帧。
  - **3D 打印机 / CNC G-code**：解析 `M104`/`M109` 热端、`M140`/`M190` 热床与 `G0`/`G1` 运动指令，防止 AI 幻觉引发 PTFE 热分解超温（`>265°C` 硬阻断）。
  - **IEEE 488.2 SCPI 程控仪器**：解析 `*IDN?`、`SOUR:VOLT`、`SOUR:CURR`、`OUTP OFF`，拦截程控直流电源过压烧毁待测板。
  - **XMODEM / XMODEM-CRC / XMODEM-1K Bootloader 固件预检**：基于 `@yuanchilin/mcp-serial` 内核，发送前校验 **Intel HEX / Motorola SREC (S1/S2/S3)** 逐行校验和与 32 位地址段。

### 2. 真大模型 MCP 对话实验台 + 阻塞式 HITL + TOCTOU 状态锚定
- **DeepSeek / OpenAI SDK 直连 `/mcp`（[`llm-agent.ts`](./src/mcp/llm-agent.ts)）**：内置多轮 Tool-Calling Agent 实验台，自动从 `/mcp` 发现 15 个工具 Schema，支持填入 DeepSeek / SiliconFlow / OpenAI / Ollama Key 实时测试自然语言控制与 **Prompt Injection 越狱攻防**（未填 Key 时自动回退至内置离线 ReAct 规划器，同样走真实 `/mcp` 协议链路）。
- **中途挂起（Mid-Flight HITL）与 TOCTOU 漂移熔断**：高危工具调用在 HTTP/Stdio 传输层直接挂起等待网页端人工确认；挂起瞬间锚定温度、急停与物理写保护状态，若等待期间状态恶化（如物理写保护上锁或温度暴涨 `>8°C`），即使点击批准也会自动触发 `TOCTOU_ABORT` 熔断。

### 3. 软硬一体：零驱动字节级数字孪生 + 20 元 ESP32 真机固件
- **云端零硬件即开即用**：内置 `SIM://ESP32-THERMAL-RIG`、`SIM://MODBUS-PLC-NODE01`、`SIM://STM32-BOOTLOADER` 三块字节级虚拟靶机，联动 **Wokwi SSD1306 128×64 双色像素 OLED、机械伺服阀、物理写保护拨码开关、急停按钮** + **Grafana `uPlot` 60fps 示波器** + **VS Code `xterm.js` 双向串口真终端**。
- **1:1 物理真机同步（[`firmware/esp32_thermal_rig/`](./firmware/esp32_thermal_rig/src/main.cpp)）**：仓库附带完整 PlatformIO / Arduino ESP32 真机固件（含 GPIO4 硬件写保护开关、GPIO5 外部中断急停 ISR、25kHz PWM 风扇、舵机与 SSD1306 I2C 驱动），烧录后插上 `COM3` 即可与本系统无缝联动。

### 4. 公网多访客沙箱隔离 + SHA-256 密码学审计哈希链
- **多租户会话沙箱（[`sandbox-manager.ts`](./src/sandbox-manager.ts)）**：公网部署时按 `X-Sandbox-Session` 为每位面试官/访客分配独立虚拟硬件机架、审批队列与 LRU+TTL 自动回收，结合 `helmet` 与 `express-rate-limit` 防滥用。
- **防篡改审计账本（[`audit-chain.ts`](./src/guardrails/audit-chain.ts)）**：每条工具裁决通过 SHA-256 链式签名追加写入 JSONL，支持一键全链完整性核验与篡改攻击检测演示。

---

## 快速启动与部署

```bash
cd D:/APP/serial-guard-mcp
npm install
npm run build
npm test      # 运行 9 阶段全链路自动化 E2E 测试
npm start     # 启动于 http://localhost:3456
```

Docker 一键公网部署：

```bash
docker compose up -d --build
```

## 开源站在巨人肩膀上（MIT 合规声明）

详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)：整合了 `@yuanchilin/mcp-serial`、`mcp-safe-actions`、`@bvisible/mcp-ssh-manager`、`Aegis` 审计链思想、`@wokwi/elements`、`uPlot`、`@xterm/xterm`、`yaml`、`jexl`、`ajv`、`openai` 与 `serialport`。
