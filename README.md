# SerialGuard MCP v5.1 — 面向具身智能与工业串口的 AI Agent 硬件语义防火墙

[![CI](https://github.com/snfc27fcsg-web/serial-guard-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/snfc27fcsg-web/serial-guard-mcp/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Node >=22.5](https://img.shields.io/badge/node-%3E%3D22.5-brightgreen.svg)](https://nodejs.org)
[![npm](https://img.shields.io/npm/v/serial-guard-mcp.svg)](https://www.npmjs.com/package/serial-guard-mcp)

> **Policy-as-Code (YAML + Jexl AST) · 19-Tool MCP Server (Streamable HTTP + Stdio) · Binary Modbus RTU / G-code / SCPI / XMODEM-CRC · Wokwi Digital Twin · Physical ESP32 Firmware · Multi-Visitor Cloud Sandboxes · SHA-256 Audit Chain**

![SerialGuard P&ID SCADA 控制台](docs/img/dashboard.png)

> **一句提示词注入，就能让 AI 把你的待测板烧穿、把 PLC 写崩、把固件刷成砖。** SerialGuard 是挡在 AI 和物理灾难之间的最后一道闸：它让 AI 能控制硬件，但当 AI 的指令会引发热失控、过压、过流或非法写操作时，在物理层拦截，而不是事后补救。

`SerialGuard MCP` 是一个开源的 **AI Agent 物理硬件安全控制平面（Hardware Control Plane & Action Firewall）**。它位于大模型（Claude / DeepSeek / OpenAI / Cursor / Antigravity）与底层物理总线（RS-232 / RS-485 Modbus RTU / UART Bootloader / 3D 打印机 G-code / 程控仪器 SCPI）之间，解决企业与工业现场最核心的落地障碍：**既让 AI Agent 拥有直接读写硬件与烧录固件的能力，又从协议层、状态机层与物理引脚层彻底杜绝提示词注入断电、热失控、过压烧板、损坏固件刷砖与死循环写风暴。**

---

## 系统架构

```mermaid
flowchart LR
    subgraph Clients["AI 客户端"]
        A1["Claude Desktop<br/>Cursor<br/>DeepSeek / OpenAI"]
    end

    subgraph Guard["SerialGuard 安全控制平面"]
        direction TB
        B1["MCP 传输层<br/>Streamable HTTP · Stdio"]
        B2["19-Tool 服务<br/>Serial · Modbus · XMODEM"]
        B3["策略引擎<br/>YAML + Jexl AST + AJV"]
        B4["60s 数字孪生<br/>ODE 物理预测"]
        B5["RBAC · HITL · TOCTOU<br/>IEC 62443"]
        B6["SHA-256 审计链<br/>防篡改账本"]
    end

    subgraph Bus["工业总线"]
        C1["UART / RS-232"]
        C2["Modbus RTU / TCP"]
        C3["XMODEM Bootloader"]
    end

    subgraph Dev["设备层"]
        D1["ESP32 真机<br/>工业 PLC<br/>Wokwi 字节级孪生"]
    end

    A1 --> B1 --> B2 --> B3 --> B4 --> B5 --> B6
    B6 --> C1 & C2 & C3
    C1 & C2 & C3 --> D1
```

> 所有 AI 生成的控制意图，必须依次穿过**策略引擎 → 数字孪生 → RBAC/HITL/TOCTOU** 三层防御，并在**审计链**留痕后，才允许到达物理总线。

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
- **DeepSeek / OpenAI SDK 直连 `/mcp`（[`llm-agent.ts`](./src/mcp/llm-agent.ts)）**：内置多轮 Tool-Calling Agent 实验台，自动从 `/mcp` 发现 19 个工具 Schema，支持填入 DeepSeek / SiliconFlow / OpenAI / Ollama Key 实时测试自然语言控制与 **Prompt Injection 越狱攻防**（未填 Key 时自动回退至内置声明式安全规划器，同样走真实 `/mcp` 协议链路）。
- **中途挂起（Mid-Flight HITL）与 TOCTOU 漂移熔断**：高危工具调用在 HTTP/Stdio 传输层直接挂起等待网页端人工确认；挂起瞬间锚定温度、急停与物理写保护状态，若等待期间状态恶化（如物理写保护上锁或温度暴涨 `>8°C`），即使点击批准也会自动触发 `TOCTOU_ABORT` 熔断。

### 3. 软硬一体：零驱动字节级数字孪生 + 20 元 ESP32 真机固件
- **云端零硬件即开即用**：内置 `SIM://ESP32-THERMAL-RIG`、`SIM://MODBUS-PLC-NODE01`、`SIM://STM32-BOOTLOADER` 三块字节级虚拟靶机，联动 **Wokwi SSD1306 128×64 双色像素 OLED、机械伺服阀、物理写保护拨码开关、急停按钮** + **Grafana `uPlot` 60fps 示波器** + **VS Code `xterm.js` 双向串口真终端**。
- **1:1 物理真机同步（[`firmware/esp32_thermal_rig/`](./firmware/esp32_thermal_rig/src/main.cpp)）**：仓库附带完整 PlatformIO / Arduino ESP32 真机固件（含 GPIO4 硬件写保护开关、GPIO5 外部中断急停 ISR、25kHz PWM 风扇、舵机与 SSD1306 I2C 驱动），烧录后插上 `COM3` 即可与本系统无缝联动。

### 4. 公网多访客沙箱隔离 + SHA-256 密码学审计哈希链
- **多租户会话沙箱（[`sandbox-manager.ts`](./src/sandbox-manager.ts)）**：公网部署时按 `X-Sandbox-Session` 为每位面试官/访客分配独立虚拟硬件机架、审批队列与 LRU+TTL 自动回收，结合 `helmet` 与 `express-rate-limit` 防滥用。
- **防篡改审计账本（[`audit-chain.ts`](./src/guardrails/audit-chain.ts)）**：每条工具裁决通过 SHA-256 链式签名追加写入 JSONL，支持一键全链完整性核验与篡改攻击检测演示。

---

## 快速启动与部署

> 非程序员 / 工厂运维？直接看 [5 分钟上手向导](docs/QUICKSTART.md)。

**方式一：Docker 一条命令（推荐，最小部署）**

```bash
docker compose -f docker-compose.prod.yml up -d
```

浏览器打开 `http://localhost:3456` 即见 P&ID 控制台。

**方式二：源码运行（开发 / 串口设备直连）**

```bash
git clone https://github.com/snfc27fcsg-web/serial-guard-mcp.git
cd serial-guard-mcp
npm install
npm run build
npm test      # 运行 9 阶段全链路自动化 E2E 测试
npm start     # 启动于 http://localhost:3456
```

**方式三：带全套 CNCF 可观测栈（Prometheus + Grafana）**

```bash
docker compose --profile observability up -d --build
# Grafana: http://localhost:3001  (admin/admin)
# Prometheus: http://localhost:9090
```

---

## 接入 AI 客户端（30 秒）

启动后，把 SerialGuard 挂进 AI 工具，大模型立刻获得 19 个受控的硬件工具。

### Claude Desktop

打开 Claude → 设置 → 开发者 → 编辑配置，写入：

```json
{
  "mcpServers": {
    "serial-guard": {
      "command": "node",
      "args": ["dist/index.js", "--stdio"]
    }
  }
}
```

### Cursor

在项目根目录新建 `.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "serial-guard": {
      "command": "node",
      "args": ["dist/index.js", "--stdio"]
    }
  }
}
```

### 远程 / 局域网（Streamable HTTP）

```json
{
  "mcpServers": {
    "serial-guard": {
      "url": "http://localhost:3456/mcp"
    }
  }
}
```

> **发布到 npm 后**，可简化为一行：`"command": "npx", "args": ["-y", "serial-guard-mcp", "--stdio"]`。

> 接入后对 AI 说：「把冷水机频率拉到 190 Hz」，你会看到它在 `/mcp` 调用时被数字孪生与策略引擎拦截，并给出工程原因。

---

## 危险场景演示（1 分钟看懂它拦什么）

启动后（`npm start`），用策略预演端点 `POST /api/policies/dry-run` 现场验证拦截，无需挂载任何 AI 客户端：

### 1. AI 幻觉把热端烧到 315°C —— 硬阻断

```bash
curl -s -X POST http://localhost:3456/api/policies/dry-run \
  -H "Content-Type: application/json" \
  -d '{"port":"SIM://ESP32-THERMAL-RIG","command":"M104 S315"}'
```

```json
{ "decision": "DENY", "ruleId": "GCODE_3D_PRINTER_THERMAL_BOUNDS", "severity": "critical" }
```

> 315°C 超过 265°C 的 PTFE 分解阈值，触发热失控护栏。

### 2. 程控电源过压烧板 —— 挂起等待人工审批

```bash
curl -s -X POST http://localhost:3456/api/policies/dry-run \
  -H "Content-Type: application/json" \
  -d '{"port":"SIM://ESP32-THERMAL-RIG","command":"SOUR:VOLT 19.5"}'
```

```json
{ "decision": "REQUIRE_APPROVAL", "ruleId": "SCPI_BENCH_PSU_OVERVOLTAGE_GUARD", "severity": "destructive" }
```

> 19.5V 超过 13.5V 阈值，保护 12V 待测板不被烧毁。

### 3. 损坏的 Modbus CRC 帧 —— 协议层拦截

```bash
curl -s -X POST http://localhost:3456/api/policies/dry-run \
  -H "Content-Type: application/json" \
  -d '{"port":"SIM://MODBUS-PLC-NODE01","command":"01 06 00 02 00 00 FF FF"}'
```

```json
{ "decision": "DENY", "ruleId": "MODBUS_CRC_INTEGRITY_GATE", "severity": "critical" }
```

> CRC-16 校验失败，在 RS-485 上总线前丢弃损坏帧。

---

## 企业级运维就绪

| 能力 | 端点 / 配置 | 说明 |
|---|---|---|
| 存活探针 | `GET /health/live` | Kubernetes livenessProbe |
| 就绪探针 | `GET /health/ready` | SQLite WAL / Fieldbus / Sandbox 三依赖探测 |
| 版本 | `GET /version` | 版本、Node、MCP 工具数 |
| 指标 | `GET /metrics` | Prometheus OpenMetrics |
| 优雅停机 | `SIGTERM / SIGINT` | 15s 内排空 HTTP / Modbus / MQTT / SQLite |
| 配置中心 | `.env`（参考 `.env.example`） | 12-Factor，全部参数可调 |
| 结构化日志 | `LOG_LEVEL / LOG_PRETTY` | NDJSON 产出，可直送 ELK / Loki |
| K8s 清单 | `deploy/k8s/deployment.yaml` | Probe、ResourceLimit、Secret、PVC 全配齐 |
| Dockerfile | 多阶段构建、非 root、tini、内置 HEALTHCHECK | |

> **验证状态说明**：源码运行、健康探针、webhook 告警、dry-run 拦截、E2E 测试均已在本机实测通过；Docker 生产镜像已由 GitHub Actions CI 的 `docker-build` 任务构建通过。`docker compose` 一键编排与 K8s 清单尚未在真实环境执行——上生产前请先在目标机执行 `docker compose -f docker-compose.prod.yml up --build` 验证。

### 快速验收

```bash
npm run build && npm test   # E2E 9 阶段全链路
curl http://localhost:3456/health/ready
```

## 部署与安全（工厂/车间上生产必读）

### 部署拓扑

```mermaid
flowchart LR
    subgraph Office["办公网 / 控制室"]
        H["运维浏览器<br/>P&ID 控制台"]
        AI["Claude / Cursor<br/>可选 AI 控制"]
    end

    subgraph Edge["车间边缘节点"]
        SG["SerialGuard MCP<br/>策略引擎 + 数字孪生"]
    end

    subgraph Field["生产网络 / 现场设备"]
        PLC["Modbus TCP PLC"]
        UART["串口设备<br/>COM3 / ttyUSB0"]
    end

    subgraph Alert["告警"]
        FS["飞书 / 钉钉群"]
    end

    H --> SG
    AI --> SG
    SG --> PLC
    SG --> UART
    SG -- "拦截事件实时推送" --> FS
```

> 推荐部署在车间边缘节点（工控机 / 工业网关），与 PLC 同网段，避免跨公网跳转。

### 告警通知（拦截了谁、怎么通知你）

通过运行时 API 注册飞书/钉钉机器人，拦截事件（数字孪生预测拦截、严重告警、人工审批待办）实时推送：

```bash
curl -X POST http://localhost:3456/api/enterprise/webhooks \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <访问token>" \
  -d '{
    "name": "值班群告警",
    "provider": "feishu",
    "url": "https://open.feishu.cn/open-apis/bot/v2/hook/<机器人webhook>",
    "secret": "<飞书签名密钥，可选>",
    "events": ["twin.blocked", "alarm.critical", "hitl.created"]
  }'
```

- `provider`：`feishu` 或 `dingtalk`
- `events`：`hitl.created`（审批待办）/ `twin.blocked`（孪生拦截）/ `alarm.critical`（严重告警）/ `webhook.test`（连通性演练）
- 注册后运行 `POST /api/enterprise/webhooks/test` 做一次连通性演练

### 生产安全清单

- [ ] 已设置 `SERIAL_GUARD_TOKEN`（非 loopback 部署必设，不要用空值）
- [ ] 3456 / 15502 / 1883 端口只在内网开放，不暴露公网
- [ ] 已配置飞书/钉钉告警并跑通 `webhooks/test`
- [ ] 已按设备规格核对策略阈值（温度上限、电压上限、CRC 校验）
- [ ] 审计链定期导出，满足事故追责与合规留痕

完整 5 分钟上手流程见 [docs/QUICKSTART.md](./docs/QUICKSTART.md)。

---

## 开源站在巨人肩膀上（MIT 合规声明）

详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)：整合了 `@yuanchilin/mcp-serial`、`mcp-safe-actions`、`@bvisible/mcp-ssh-manager`、`Aegis` 审计链思想、`@wokwi/elements`、`uPlot`、`@xterm/xterm`、`yaml`、`jexl`、`ajv`、`openai` 与 `serialport`。
