@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [BiReel] 未检测到 Node.js，请先安装 Node.js 后重试。
  pause
  exit /b 1
)

where pnpm >nul 2>nul
if errorlevel 1 (
  echo [BiReel] 未检测到 pnpm，请先安装 pnpm（例如运行 corepack enable 或 npm install -g pnpm）后重试。
  pause
  exit /b 1
)

rem Install, build-if-stale and start live in the cross-platform launcher.
node scripts\launch.mjs %*
if errorlevel 1 (
  pause
  exit /b 1
)
