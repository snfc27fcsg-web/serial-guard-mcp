# SerialGuard MCP 一键安装（Windows PowerShell）
# 用法: powershell -ExecutionPolicy Bypass -File .\install.ps1
$ErrorActionPreference = "Stop"

Write-Host "" 
Write-Host "  SerialGuard MCP — AI Agent 硬件语义防火墙" -ForegroundColor Cyan
Write-Host "  https://github.com/snfc27fcsg-web/serial-guard-mcp" -ForegroundColor DarkGray
Write-Host ""

Write-Host "==> [1/4] 检查 Node.js 版本（要求 >= 22.5，因使用 node:sqlite）" -ForegroundColor Cyan
$nodeVer = node -v 2>$null
if (-not $nodeVer) {
    Write-Host "  [错误] 未检测到 Node.js。请先安装: https://nodejs.org (LTS >= 22.5)" -ForegroundColor Red
    exit 1
}
$major = [int]($nodeVer.TrimStart('v').Split('.')[0])
$minor = [int]($nodeVer.TrimStart('v').Split('.')[1])
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 5)) {
    Write-Host "  [错误] Node $nodeVer 过低，需要 >= 22.5.0" -ForegroundColor Red
    exit 1
}
Write-Host "  Node $nodeVer  ✓" -ForegroundColor Green

Write-Host "==> [2/4] 安装依赖..." -ForegroundColor Cyan
npm install
if ($LASTEXITCODE -ne 0) { Write-Host "  [错误] npm install 失败" -ForegroundColor Red; exit 1 }

Write-Host "==> [3/4] 构建（前端 + 服务端）..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { Write-Host "  [错误] 构建失败" -ForegroundColor Red; exit 1 }

Write-Host "==> [4/4] 运行 E2E 全链路测试..." -ForegroundColor Cyan
npm test
if ($LASTEXITCODE -ne 0) { Write-Host "  [错误] 测试失败" -ForegroundColor Red; exit 1 }

Write-Host ""
Write-Host "  ✔ 安装完成！" -ForegroundColor Green
Write-Host "  启动 Web 控制台:  npm start        -> http://localhost:3456" -ForegroundColor White
Write-Host "  作为 MCP 挂载:    serial-guard-mcp --stdio" -ForegroundColor White
Write-Host "  或 Docker 一键:   docker compose up -d --build" -ForegroundColor White
Write-Host ""
