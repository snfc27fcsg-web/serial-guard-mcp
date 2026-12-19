# Contributing

感谢你愿意为 SerialGuard MCP 贡献代码！

## 开发环境

- Node.js >= 22.5（使用 `node:sqlite` 内置模块）
- npm >= 10

```bash
git clone https://github.com/snfc27fcsg-web/serial-guard-mcp.git
cd serial-guard-mcp
npm install
npm run dev        # 前端 HMR + 后端 tsx 热重载
```

## 目录结构

```
src/            # 后端（TypeScript + Express 5）
  mcp/          # MCP server + LLM agent / 安全规划器
  serial/       # 串口、协议解码、XMODEM、固件检查
  guardrails/   # 策略引擎、审计链、单次审批 token
  enterprise/   # 数字孪生、现场总线、SQLite、webhook、可观测
  simulator/    # 字节级虚拟硬件孪生
ui/             # 前端（React 19 + Vite + Tailwind）
firmware/       # ESP32 真机固件（PlatformIO / Arduino）
policies/       # 默认安全策略 YAML
test/           # E2E 全链路测试
```

## 提交前检查

```bash
npm run build    # 必须通过（前端 + 服务端）
npm test         # 必须通过（9 阶段 E2E）
```

## Commit 规范

使用 [Conventional Commits](https://www.conventionalcommits.org/)：

- `feat:` 新功能
- `fix:` 修复
- `docs:` 文档
- `refactor:` 重构
- `test:` 测试
- `chore:` 构建/工具

## 提交流程

1. Fork 本仓库
2. 创建特性分支：`git checkout -b feat/xxx`
3. 提交并推送
4. 发起 Pull Request，说明改动动机、实现思路和测试结果

## 安全相关

如果你发现安全漏洞，请勿提交公开 issue，直接参考 [SECURITY.md](./SECURITY.md) 的私密报告流程。
