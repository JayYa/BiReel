---
name: verify-bireel
description: Run before marking a PR ready for review, writing PR evidence, or claiming a local feature works whenever src/client or src/server changed. Drives the real BiReel web app in an isolated headless Edge/Chrome over CDP, capturing ARIA snapshots, screenshots, API responses, and on-disk side effects. Local behavior only (app shell, settings, environment check); YouTube inspect (解析), downloads, jobs, DeepSeek, and cookie checks are manual-only.
---

# Verify BiReel

BiReel is a local web app. `node dist/server/index.js` serves the built React UI and `/api/*` on `127.0.0.1`, and the user drives it in a desktop browser. This skill starts a **private** server and a **private** headless browser for one run, drives the UI by ARIA role and accessible name, and keeps evidence after teardown.

## Scope: local features only

Agents verify only behavior that stays on this machine. **Everything that talks to YouTube or DeepSeek is manual-only. An agent must not drive it, stub it, or fake it.** Do not click or trigger any of these:

| Manual-only                                                | UI handle that triggers it                                                        |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Video inspect (link validation through the parsed preview) | `button "解析"` on `工作台`, or pressing Enter in `YouTube 视频链接`              |
| Download jobs, progress, cancel, retry, and delete         | `开始下载` and every button in `region "任务列表"`                                |
| Bilingual translation                                      | Any job with a non-Chinese track                                                  |
| DeepSeek configuration and connectivity                    | The `DeepSeek API Key` field, `测试连通性`, and `高级选项（Base URL 与模型名称）` |
| YouTube cookie check and the companion extension           | `检测 Cookies`, `打开扩展文件夹`, and the extension sync flow                     |

If a task asks you to verify one of these, stop. Report that the feature is manual-only under this skill, and name the change a human should test. Do not report it as verified. Do not substitute API calls, the vitest fakes in `tests/helpers/`, or a fake yt-dlp.

The headless browser also blocks every host except `127.0.0.1` and `localhost` (`--host-resolver-rules`), so a stray click cannot reach YouTube from the browser. Server-side yt-dlp and DeepSeek calls are not blocked, and every Environment Check may ask GitHub for the latest yt-dlp release (a read-only metadata lookup). Avoiding the controls above is what keeps a run off YouTube and DeepSeek.

## Helper

Everything goes through one zero-dependency helper. It needs Node ≥ 22 and uses the global `fetch` and `WebSocket`:

```bash
node .claude/skills/verify-bireel/scripts/bireel-verify.mjs <command> --run <RUN_ID> [options]
```

Pick a fresh `RUN_ID` per run, such as `settings-$(date +%s)`. It may contain letters, digits, `_`, `.`, and `-`. Every command needs it. Run all commands from the repo root.

Per-run locations (print them with `paths --run <id>`):

| What                                                                                                     | Where                                            | Removed by cleanup? |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------- |
| Scratch: data dir (`settings.json`, `jobs.json`), downloads, browser profile, `server.log`, `state.json` | `<os.tmpdir()>/bireel-verify/<RUN_ID>/`          | yes                 |
| Evidence (snapshots, screenshots, copied `server.log` + `state.json`)                                    | `<os.tmpdir()>/bireel-verify-evidence/<RUN_ID>/` | **no**              |

On Windows `os.tmpdir()` is `%TEMP%` (e.g. `C:\Users\<you>\AppData\Local\Temp`).

## Launch

```bash
node .claude/skills/verify-bireel/scripts/bireel-verify.mjs launch --run $RUN
```

What it does, in order:

1. Rebuilds `dist/` with `pnpm run build` if it is stale. It shares the rule in `scripts/build-staleness.mjs` with `scripts/launch.mjs`: `dist/server/index.js` or `dist/client/index.html` is missing, or any of `src/`, `index.html`, `package.json` or `vite.config.ts` is newer than the older of the two. A dependency bump in `package.json` alone makes `dist/` stale. Force a rebuild with `--rebuild`. Run `pnpm install` once before the first launch.
2. Creates the scratch dirs and seeds `data/settings.json` with `{"defaultDownloadDir": "<scratch>/downloads"}`. This is verification scaffolding that keeps the user's `~/Downloads/BiReel` untouched. Everything else starts from defaults: no DeepSeek key, cookie source `不使用`, no custom tool paths, and no jobs.
3. Starts `node dist/server/index.js --no-open` detached with `BIREEL_DATA_DIR=<scratch>/data`, `PORT=0` (a random free port), and `BIREEL_NO_OPEN=1`. Pass `--port N` to pin a port.
4. The server is ready when all of these hold:
   - The log line `BiReel 本地服务已启动：http://127.0.0.1:<port>` appears.
   - `/api/extension/identity` answers `{"app":"BiReel"}`.
   - The browser page shows the `主导航` navigation.

   Startup also prints `environmentCheck.status` and whether yt-dlp and ffmpeg were found. Finding them only runs `--version` locally.

5. Starts Edge on Windows, or Chrome or Chromium elsewhere, with `--headless=new`, a throwaway `--user-data-dir`, `--remote-debugging-port=0`, and the host-resolver block. Then it opens the app URL. Override the executable with `BIREEL_VERIFY_BROWSER=<path>`. Add `--headed` to watch the run.

Launch exits 0 and prints `ready: <url>` plus the data, download, and evidence dirs. It refuses to reuse a `RUN_ID` whose server is still alive.

Isolation: any number of runs can coexist. Each has its own port, data dir, download dir, and browser profile. Never point the helper at the user's own BiReel, which uses port 3179 and data dir `%APPDATA%\BiReel`. The helper drives only what its own `launch` started.

## Doctor

Run doctor first whenever anything looks off. It is read-only:

```bash
node .claude/skills/verify-bireel/scripts/bireel-verify.mjs doctor --run $RUN
```

Doctor exits 0 only if every line is `OK`:

- The server pid is alive.
- The port answers as BiReel.
- `/api/settings` reports this run's download dir. This proves the port is _ours_, not the user's instance.
- The Environment Check summary loads.
- `server.log` names this run's data dir.
- `dist` is not stale under the same rule as launch step 1. A stale build means you are testing old code. Run `cleanup`, then `launch --rebuild` with a new run id.
- The browser pid is alive.
- The CDP page is on the app URL.

## Drive

```bash
B="node .claude/skills/verify-bireel/scripts/bireel-verify.mjs browser --run $RUN"
$B snapshot                                   # ARIA tree to stdout: role "name" value="…" [states]
$B click --role button --name 设置
$B fill  --role textbox --name 默认下载路径 --value 'D:\tmp\x'     # single-quote literal Windows paths (or use /); --value "" clears
$B press --key Enter                          # Enter Tab Escape Space ArrowDown ArrowUp Backspace
$B wait  --role heading --name 环境体检 --timeout 10000
$B wait  --gone --name-contains 设置已保存
$B count --role button --name 环境待配置
$B goto [path]                                # reload app root (or a path relative to it)
$B text    [--out file]                       # document.body.innerText, read-only
$B network [--wait] [--timeout 10000] [--last N] [--url substr] [--clear] [--out file]  # read (or wait for) captured /api/* responses from the UI
```

Matching rules:

- `--role` is the Chromium accessibility role, such as `button`, `textbox`, `radio`, `region`, `heading`, `navigation`, `alert`, `StaticText`, or `listitem`.
- `--name` is the exact accessible name with whitespace collapsed. `--name-contains` matches a substring.
- More than one match is an error. Scope with `--within role:name`, for example `--within "region:yt-dlp"`, or pick one with `--nth N`.
- `click` and `fill` scroll the element into view, then dispatch real mouse and keyboard input at its center. `fill` clicks, selects all, deletes, and inserts text, so React sees genuine input events.
- `wait` polls the ARIA tree with a 10-second default timeout. Use it instead of `sleep`.
- `network --url` is a plain substring filter. Pass `--url` and `goto [path]` without a leading slash (for example `--url api/environment-check`) to avoid Git Bash path rewriting on Windows. Add `--wait` (after `network --clear` and clicking a trigger) to poll until at least one matching response arrives before returning.

Stable handles in this app (all Chinese UI, `zh-CN`):

- Shell: `navigation "主导航"` with buttons `工作台` and `设置`. The Environment Check badge is a button in every state: `环境就绪`, `翻译未配置` (tools found but no DeepSeek key, which is the usual baseline here), `工具可更新` (an Outdated Tool: a yt-dlp behind its latest GitHub release or, when GitHub is unreachable, dated more than 60 days ago, or an ffmpeg below 5.0; wins over `翻译未配置`, so it is the baseline instead whenever the local yt-dlp or ffmpeg is outdated), or `环境待配置` (a tool is missing; wins over everything). It reads `体检中…` while loading. Clicking it opens settings. Focusing it (Tab from `设置`) opens `region "环境检查详情"`.
- Workbench: `textbox "YouTube 视频链接"`, `button "解析"` (manual-only), and `region "任务列表"`.
- Settings: `button "保存设置"` and the toast `listitem "设置已保存"`. Textboxes `默认下载路径`, `自定义 yt-dlp 路径（可选）`, and `自定义 ffmpeg 路径（可选）`. `button "重新检测"`, `region "yt-dlp"`, and `region "ffmpeg"`. `radiogroup "YouTube Cookie Source 模式"` with radios `不使用`, `扩展同步（推荐）`, and `从 Firefox 读取`.

The feature map in [`features/README.md`](features/README.md) has the full per-feature recipes. Read its index before driving.

Beyond the manual-only list, never click `选择文件夹`. It opens a native folder dialog on the user's real desktop, not in the sandbox.

## Evidence

```bash
$B snapshot   --out <feature>/<step>.aria.txt
$B screenshot --out <feature>/<step>.png [--full]
$B text       --out <feature>/<step>.txt
$B network    --last 5 --out <feature>/<step>.network.json
```

Relative `--out` paths land in `<os.tmpdir()>/bireel-verify-evidence/<RUN_ID>/`. Passing `--out` writes to the file (stdout only prints the path); omit `--out` to pipe stdout. Standards:

- Exercise the real user path by clicking and typing in the UI. Do not call `/api/*` with curl to _cause_ a state change. Use `browser network` to inspect status codes and JSON error codes from UI-triggered requests, or read-only `GET` as a second view. Do not edit `settings.json` by hand mid-run.
- Capture the action and the resulting state: a snapshot before the action and one after, not only the final screen.
- Verify side effects alongside what is visible. After a save, read `settings.json` in the run's data dir. Get its path from `paths --run $RUN`.
- Prove persistence with a reload: run `$B goto`, then check again.
- Record the feature ID and entry point with each artifact. A file name prefix is enough.

## Cleanup

```bash
node .claude/skills/verify-bireel/scripts/bireel-verify.mjs cleanup --run $RUN
```

Cleanup closes the browser through CDP `Browser.close`. Then it kills the browser and the server **by the PIDs recorded at launch**, never by process name. On Windows it uses `taskkill /T /F`; elsewhere it sends SIGTERM to the process group. It copies `server.log` and `state.json` into the evidence dir and deletes the scratch dir, including the data, downloads, and profile. Evidence stays at `<os.tmpdir()>/bireel-verify-evidence/<RUN_ID>/`. Pass `--keep-scratch` to keep the data dir for inspection. Run cleanup after every run, including failed ones.

## Helpers

`scripts/bireel-verify.mjs` is the only helper. Its commands are `launch`, `doctor`, `browser <goto|snapshot|text|screenshot|click|fill|press|wait|count|network>`, `cleanup`, and `paths`. Each takes `--run <id>`, or you can set `BIREEL_VERIFY_RUN` in the environment instead.

## Known environment facts

- yt-dlp and ffmpeg are resolved from `PATH` or from custom paths in settings. Only their `--version` output is used in local verification. If either is missing, the badge reads `环境待配置`.
- Edge may open an `edge://` sync page target in the background. The helper ignores `edge://` and `chrome://` targets and pins the app page.
