# Environment check

The `环境体检` section on the settings page shows whether yt-dlp and ffmpeg were found, with version and resolved path. It accepts optional custom executable paths and offers `重新检测`. When a tool is missing, the section shows install guidance with `复制命令`, the top bar badge switches to `环境待配置`, and the workbench shows an alert that lists the missing tools. When a tool is an Outdated Tool, its region shows `可更新`, `当前版本 <version>` with its baseline, the platform upgrade command with `复制命令` (Linux ffmpeg gets the hint `sudo apt install --only-upgrade ffmpeg` instead) and a note for other install methods, and the badge switches to `工具可更新`. For yt-dlp the baseline is `最新版本 <tag>` from GitHub, or `无法获取最新版本，按发布日期估算` when GitHub is unreachable (then a yt-dlp dated more than 60 days ago counts as outdated), and the note adds that a standalone exe can run `yt-dlp -U`. For ffmpeg the baseline is `最低版本 5.0`.

## Sub-features

- `env-status` shows `region "yt-dlp"` and `region "ffmpeg"`: each available tool renders a collapsed collapsible button `<name> <version>` (plus `可更新` when outdated) that expands to reveal its resolved path; missing tools show `<name> 未检测到` plus an install hint. When `ffmpeg` is available without the `ass` (`libass`) filter, `环境体检` starts expanded as `需要留意 环境体检 缺少 libass，无法烧录字幕` (joined with `·` if tools are also outdated) and renders `如需烧录字幕，请安装支持 ass 滤镜（libass）的 ffmpeg。下载、翻译和无字幕导出不受影响。`. When Environment Check fails with no prior result, both tool regions are omitted, the `环境体检` toggle reads `待处理 环境体检 体检失败` (expanded), and the top-level alert offers `重试体检`.
- `env-custom-path` uses a saved custom path instead of `PATH`. A bad custom path makes that tool `未检测到`.
- `env-recheck` refreshes the status with `重新检测`, which sends `GET /api/environment-check?refresh=1` so the server asks GitHub again instead of reusing its cached latest yt-dlp release, and shows the `已重新检测` toast when the check result updates while still on settings (navigating away suppresses the toast; failure sets the top-level `环境体检失败` alert). Loading the app and saving settings send plain `GET /api/environment-check`.
- `env-outdated` shows `可更新` with versions, the upgrade command and the note when a tool is outdated. Only reachable when the machine's own yt-dlp or ffmpeg is outdated.
- `env-copy-command` copies the install command with `复制命令` and shows the toast `已复制` or `复制失败`.
- `env-workbench-alert` shows an alert on the workbench: `本机缺少必要依赖：<tools>` with `前往设置`.

## How to get to it (user POV)

- Choose `设置`. The `环境体检` section is the first section. It is collapsed when both tools are fine (including `libass`) and expanded when one is outdated, missing, or lacks `libass`.
- Choose the `环境待配置` badge.
- Choose `前往设置` in the workbench missing-dependency alert.

## Driving it with bireel-verify

Preconditions:

- Baseline run is launched, `doctor` passes, and launch printed `ytDlp=true ffmpeg=true`.
- `BAD` is a path that does not exist inside the run's scratch dir, for example `<scratch>\no-such-yt-dlp.exe`.

- **Status ready.** Run `$B click --role button --name 设置`, `$B wait --role region --name 环境体检`, and `$B click --role button --name-contains 环境体检 --within "region:环境体检"` to expand it. Its toggle reads `通过 环境体检 已就绪` (or `需要留意` when a tool is outdated). Then run `$B snapshot --out env/01-ready.aria.txt`. Under `region "yt-dlp"` and `region "ffmpeg"`, each available tool renders a collapsible button `<name> <ver>`; clicking it reveals the resolved executable path.
- **Bad custom path.** Run `$B fill --role textbox --name "yt-dlp 路径" --value "$BAD"`, `$B click --role button --name 保存设置`, and `$B wait --name-contains 设置已保存`. The snapshot shows `未检测到` under `region "yt-dlp"`, because save triggers a recheck, and the toggle reads `待处理 环境体检 缺少 yt-dlp`.
- **Side effect.** `<scratch>/data/settings.json` has `binaries.ytDlpPath` equal to `$BAD`.
- **Badge and alert.** Run `$B wait --role button --name 环境待配置`, `$B click --role button --name 工作台`, and `$B wait --name-contains 本机缺少必要依赖`. An alert shows `本机缺少必要依赖：yt-dlp` and a `前往设置` button. Capture it with `$B screenshot --out env/02-missing.png`.
- **Recheck.** Go back to settings with the `环境待配置` badge. The section opens expanded because it is `待处理`. Clear the field with `$B fill --role textbox --name "yt-dlp 路径" --value ""`, then save. Run `$B network --clear`, then `$B click --role button --name 重新检测`, and wait for the forced refresh with `$B network --wait --url "api/environment-check?refresh=1" --last 1 --timeout 20000 --out env/03-recheck.network.json` (the `listitem "已重新检测"` toast also appears when the result updates). Only then snapshot: the toggle reads `通过 环境体检 已就绪` (or `需要留意` when a tool is outdated) again, and the badge shows the run's baseline: `翻译未配置` (no DeepSeek key in a verify run), or `工具可更新` if a local tool is outdated. Do not wait on the badge text alone to prove recheck finished, because the badge already displays the same text before the click.
- **Outdated (only when a local tool is outdated).** Run `$B snapshot --out env/04-outdated.aria.txt`. The outdated tool's region shows `可更新`, `当前版本`, `最新版本 <tag>` or `无法获取最新版本，按发布日期估算` for yt-dlp (`最低版本 5.0` for ffmpeg), the upgrade command with `复制命令`, and the note. The `/api/environment-check` JSON for that tool has `outdated: true` and its `versionBaseline`. If neither tool is outdated, report `env-outdated` as not reachable on this machine.

## Gotchas

- A custom path fully replaces the `PATH` lookup for that tool. It does not fall back. In a mock run, never set a custom yt-dlp path. It would bypass the fake yt-dlp, and `doctor` fails until you clear it.
- In a mock run, yt-dlp reports the fake version `2099.01.01`, so `env-outdated` cannot be reached for yt-dlp. Drive this feature in a plain run.
- The Environment Check runs when the app loads and when the user saves or rechecks. Changing `PATH` behind a running server shows nothing until `重新检测`.
- `复制命令` appears only when a tool is missing or outdated, and it writes to the user's real clipboard. Headless clipboard access can fail and show `复制失败`. Report that result as the observed state, not as a pass.
- The Environment Check runs only `--version` (and `ffmpeg -hide_banner -filters` to detect `libass`, reported as `ffmpeg.assFilter`) locally, plus a read-only GitHub lookup of the latest yt-dlp release (cached 6 hours, a failure cached 30 minutes, skipped while yt-dlp is missing). It never contacts YouTube. In a plain run, do not go further on the workbench, because `解析` needs a mock run.
