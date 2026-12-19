#!/usr/bin/env bash
# SerialGuard MCP 一键安装（Linux / macOS）
# 用法: bash install.sh
set -euo pipefail

echo ""
echo "  SerialGuard MCP — AI Agent 硬件语义防火墙"
echo "  https://github.com/snfc27fcsg-web/serial-guard-mcp"
echo ""

echo "==> [1/4] 检查 Node.js 版本（要求 >= 22.5，因使用 node:sqlite）"
if ! command -v node >/dev/null 2>&1; then
  echo "  [错误] 未检测到 Node.js。请先安装: https://nodejs.org (LTS >= 22.5)" >&2
  exit 1
fi
NODE_MAJOR=$(node -v | sed 's/^v//' | cut -d. -f1)
NODE_MINOR=$(node -v | sed 's/^v//' | cut -d. -f2)
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  echo "  [错误] Node $(node -v) 过低，需要 >= 22.5.0" >&2
  exit 1
fi
echo "  Node $(node -v)  ✓"

echo "==> [2/4] 安装依赖..."
npm install

echo "==> [3/4] 构建（前端 + 服务端）..."
npm run build

echo "==> [4/4] 运行 E2E 全链路测试..."
npm test

echo ""
echo "  ✔ 安装完成！"
echo "  启动 Web 控制台:  npm start        -> http://localhost:3456"
echo "  作为 MCP 挂载:    serial-guard-mcp --stdio"
echo "  或 Docker 一键:   docker compose up -d --build"
echo ""
