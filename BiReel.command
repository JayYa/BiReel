#!/usr/bin/env bash
# BiReel launcher for macOS (double-click in Finder): checks for node and pnpm,
# then hands off to the cross-platform Node launcher (install, build-if-stale,
# start). On failure it waits for a key press so the Terminal window's message
# stays readable.
cd "$(dirname "$0")" || exit 1

# Finder starts a login shell without the user's interactive PATH additions,
# so add the usual Homebrew locations before looking for node and pnpm.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

pause_and_exit() {
  read -r -p "按回车键关闭窗口..." _
  exit 1
}

if ! command -v node >/dev/null 2>&1; then
  echo "[BiReel] 未检测到 Node.js，请先安装 Node.js 后重试（例如运行 brew install node）。"
  pause_and_exit
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "[BiReel] 未检测到 pnpm，请先安装 pnpm（例如运行 corepack enable 或 npm install -g pnpm）后重试。"
  pause_and_exit
fi

node scripts/launch.mjs "$@" || pause_and_exit
