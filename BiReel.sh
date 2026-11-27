#!/usr/bin/env bash
# BiReel launcher for Linux: checks for node and pnpm, then hands off to the
# cross-platform Node launcher (install, build-if-stale, start).
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "[BiReel] 未检测到 Node.js，请先安装 Node.js 后重试。"
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "[BiReel] 未检测到 pnpm，请先安装 pnpm（例如运行 corepack enable 或 npm install -g pnpm）后重试。"
  exit 1
fi

exec node scripts/launch.mjs "$@"
