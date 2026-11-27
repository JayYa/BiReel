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

set "FORCE_REBUILD=0"
if /i "%~1"=="--rebuild" set "FORCE_REBUILD=1"

if not exist "node_modules" (
  echo [BiReel] 首次启动，正在安装依赖...
  call pnpm.cmd install --frozen-lockfile
  if errorlevel 1 (
    echo [BiReel] 依赖安装失败，请检查 pnpm 与网络环境。
    pause
    exit /b 1
  )
  set "FORCE_REBUILD=1"
)

if "%FORCE_REBUILD%"=="1" goto :build
if not exist "dist\server\index.js" goto :build
if not exist "dist\client\index.html" goto :build

node -e "const fs=require('fs'),p=require('path');const distMtime=Math.min(fs.statSync('dist/server/index.js').mtimeMs,fs.statSync('dist/client/index.html').mtimeMs);const walk=(d)=>{let m=0;for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);m=Math.max(m,e.isDirectory()?walk(f):fs.statSync(f).mtimeMs);}return m;};const inputs=['src','index.html','package.json','vite.config.ts'].filter((x)=>fs.existsSync(x)).map((x)=>fs.statSync(x).isDirectory()?walk(x):fs.statSync(x).mtimeMs);process.exit(Math.max(0,...inputs)>distMtime?1:0);"
if errorlevel 1 goto :build
goto :start

:build
echo [BiReel] 正在构建本地 Web 应用...
call pnpm.cmd run build
if errorlevel 1 (
  echo [BiReel] 构建失败，请查看上方错误信息。
  pause
  exit /b 1
)

:start
echo [BiReel] 正在启动本地服务并打开浏览器...
node dist\server\index.js
if errorlevel 1 (
  echo [BiReel] 服务异常退出。
  pause
  exit /b 1
)
