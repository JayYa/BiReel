# Environment check

The `环境体检` section on the settings page shows whether yt-dlp and ffmpeg were found, with version and resolved path. It accepts optional custom executable paths and offers `重新检测`. When a tool is missing, the section shows install guidance with `复制命令`, the top bar badge switches to `环境待配置`, and the workbench shows an alert that lists the missing tools. When a tool is an Outdated Tool (ffmpeg below 5.0), its region shows `可更新`, the current and minimum version, the platform upgrade command with `复制命令` (Linux ffmpeg gets a distro package manager hint instead) and a note for other install methods, and the badge switches to `工具可更新`.

## Sub-features

- `env-status` shows `region "yt-dlp"` and `region "ffmpeg"`, each with `已就绪` plus version and `路径：…`, `可更新` plus upgrade guidance, or `未检测到` plus an install hint.
- `env-custom-path` uses a saved custom path instead of `PATH`. A bad custom path makes that tool `未检测到`.
- `env-recheck` refreshes the status with `重新检测`.
- `env-copy-command` copies the install command with `复制命令` and shows the toast `已复制` or `复制失败`.
- `env-workbench-alert` shows an alert on the workbench: `本机缺少必要依赖：<tools>` with `前往设置`.

## How to get to it (user POV)

- Choose `设置`. The `环境体检` section is the first section.
- Choose the `环境待配置` badge.
- Choose `前往设置` in the workbench missing-dependency alert.

## Driving it with bireel-verify

Preconditions:

- Baseline run is launched, `doctor` passes, and launch printed `ytDlp=true ffmpeg=true`.
- `BAD` is a path that does not exist inside the run's scratch dir, for example `<scratch>\no-such-yt-dlp.exe`.

- **Status ready.** Run `$B click --role button --name 设置` and then `$B wait --role heading --name 环境体检`. Then run `$B snapshot --out env/01-ready.aria.txt`. Under `region "yt-dlp"` and `region "ffmpeg"`, the text includes `已就绪` and a `路径：` line.
- **Bad custom path.** Run `$B fill --role textbox --name "自定义 yt-dlp 路径（可选）" --value "$BAD"`, `$B click --role button --name 保存设置`, and `$B wait --name-contains 设置已保存`. The snapshot shows `未检测到` under `region "yt-dlp"`, because save triggers a recheck.
- **Side effect.** `<scratch>/data/settings.json` has `binaries.ytDlpPath` equal to `$BAD`.
- **Badge and alert.** Run `$B wait --role button --name 环境待配置`, `$B click --role button --name 工作台`, and `$B wait --name-contains 本机缺少必要依赖`. An alert shows `本机缺少必要依赖：yt-dlp` and a `前往设置` button. Capture it with `$B screenshot --out env/02-missing.png`.
- **Recheck.** Go back to settings and clear the field with `$B fill --role textbox --name "自定义 yt-dlp 路径（可选）" --value ""`, then save. Then run `$B click --role button --name 重新检测`. `region "yt-dlp"` shows `已就绪` again, and the badge shows `翻译未配置` (no DeepSeek key in a verify run).

## Gotchas

- A custom path fully replaces the `PATH` lookup for that tool. It does not fall back.
- Health is computed when the app loads and when the user saves or rechecks. Changing `PATH` behind a running server shows nothing until `重新检测`.
- `复制命令` appears only when a tool is missing, and it writes to the user's real clipboard. Headless clipboard access can fail and show `复制失败`. Report that result as the observed state, not as a pass.
- The health check runs only `--version` locally. It never contacts YouTube. Do not go further on the workbench, because `解析` is manual-only.
