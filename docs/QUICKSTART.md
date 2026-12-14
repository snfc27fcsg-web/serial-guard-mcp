# 快速上手（5 分钟，无需编程）

> 面向工厂/车间的运维与管理人员。目标：5 分钟内跑起来 → 接上设备 → 看到拦截 → 配置告警。

## 第 0 步：确认你的设备类型

| 你的设备 | 推荐部署方式 |
|---|---|
| Modbus TCP PLC（三菱/西门子/施耐德等，走网线） | Docker（一条命令） |
| 串口设备（USB 转 RS-485/232、3D 打印机、程控电源） | 宿主机直接运行 |
| 只是想先看看效果（无真实设备） | Docker（内置虚拟设备） |

## 第 1 步：启动

**方式 A —— Docker（网络设备 / 快速体验）：**

```bash
docker compose -f docker-compose.prod.yml up -d
```

**方式 B —— 宿主机（串口设备）：**

```bash
npm install && npm run build && npm start
```

启动后浏览器打开 `http://localhost:3456`，看到 P&ID 控制台（冷水机组 + 实时温度/压力/流量）即成功。

## 第 2 步：接上你的设备

**串口设备（COM3 / /dev/ttyUSB0）：**

1. 插上 USB 转串口线，在设备管理器（Windows）或 `ls /dev/ttyUSB*`（Linux）找到端口号
2. 打开控制台「资产接入」，添加资产，端口填 `COM3` 或 `/dev/ttyUSB0`
3. 波特率按设备规格填（常见 115200 / 9600）

**Modbus TCP PLC：**

1. 记下 PLC 的 IP 地址和端口（默认 502）
2. 打开控制台「资产接入」，类型选 Modbus TCP，填 PLC 的 IP

## 第 3 步：看它拦截一次（1 分钟，不接 AI 也能验证）

```bash
curl -X POST http://localhost:3456/api/policies/dry-run \
  -H "Content-Type: application/json" \
  -d '{"port":"SIM://ESP32-THERMAL-RIG","command":"M104 S315"}'
```

看到 `"decision": "DENY"` 即护栏生效——AI 想把热端烧到 315°C，被物理层拦下。

## 第 4 步：配置告警（出事立刻通知值班群）

**飞书机器人：**

```bash
curl -X POST http://localhost:3456/api/enterprise/webhooks \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <访问token>" \
  -d '{
    "name": "值班群告警",
    "provider": "feishu",
    "url": "https://open.feishu.cn/open-apis/bot/v2/hook/<机器人webhook>",
    "events": ["twin.blocked", "alarm.critical", "hitl.created"]
  }'
```

> **Windows PowerShell 提示**：`Invoke-RestMethod` 默认用系统编码发送中文会乱码（实测 `"值班群告警"` 会变成 `????`）。请直接用上面的 `curl`（UTF-8），或先执行 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8` 再发。

**钉钉机器人：** 把 `"provider"` 改为 `"dingtalk"`，`url` 换成钉钉群机器人地址。

配置后，每当系统拦截危险操作（数字孪生预测拦截、严重告警、人工审批待办），群里会实时收到消息。

## 第 5 步（可选）：接入 AI，让大模型控制设备

见 [README](../README.md) 的「接入 AI 客户端」章节，复制一段 `mcp.json` 到 Claude / Cursor 即可。

---

## 生产安全清单（上生产前必看）

- [ ] 已设置 `SERIAL_GUARD_TOKEN`（访问口令，不要用默认空值）
- [ ] 3456 端口未暴露到公网（只在内网/防火墙后）
- [ ] 已配置飞书/钉钉告警，并跑过一次 `webhooks/test` 连通性演练
- [ ] 已在「策略」页面确认默认护栏规则符合你的设备安全阈值（如温度上限、电压上限）

详细部署拓扑与安全说明见 [README](../README.md)「部署与安全」章节。
