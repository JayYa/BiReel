---
name: verify-bireel
description: Run before marking a PR ready for review, writing PR evidence, or claiming a local feature works whenever src/client or src/server changed. Drives the real BiReel web app in an isolated headless Edge/Chrome over CDP, capturing ARIA snapshots, screenshots, API responses, and on-disk side effects. YouTube and DeepSeek are never contacted; with `launch --mock-upstreams` a fake yt-dlp and a mock DeepSeek let it drive inspect (解析), downloads, jobs, translation, and the cookie check offline.
---

# Verify BiReel

BiReel is a local web app. `node dist/server/index.js` serves the built React UI and `/api/*` on `127.0.0.1`, and the user drives it in a desktop browser. This skill starts a **private** server and a **private** headless browser for one run, drives the UI by ARIA role and accessible name, and keeps evidence after teardown.

## Scope: never the real YouTube or DeepSeek

An agent must never make the app talk to the real YouTube or DeepSeek. Everything that would goes through **mock upstreams** instead, which `launch --mock-upstreams` sets up for one run (see [Mock upstreams](#mock-upstreams)):

| Flow                                                         | Plain run (`launch`) | Mock run (`launch --mock-upstreams`)       | Recipe                                   |
| ------------------------------------------------------------ | -------------------- | ------------------------------------------ | ---------------------------------------- |
| App shell, settings, environment check                       | drive                | drive (yt-dlp shows the fake `2099.01.01`) | [features/](features/README.md)          |
| Video inspect (`解析`), download jobs, cancel, retry, delete | **do not click**     | drive                                      | [video-jobs](features/video-jobs.md)     |
| DeepSeek key, `测试连通性`, bilingual translation            | **do not click**     | drive, with Base URL set to the mock first | [translation](features/translation.md)   |
| `检测 Cookies`                                               | **do not click**     | drive                                      | [cookie-check](features/cookie-check.md) |
| Companion extension sync, `打开扩展文件夹`                   | manual-only          | manual-only                                | —                                        |

What the mocks prove: the real UI, the real server routes, job ledger, download stage, subtitle pipeline, translation stage, ASS output and error mapping, all fed by fixture upstream behavior. What they cannot prove: that real YouTube or DeepSeek still behave like the fixtures (yt-dlp output format, live bot checks, DeepSeek reply shape, Firefox cookie reading). Report these as **verified against mock upstreams**, never as verified against YouTube or DeepSeek, and list a real-network smoke test as manual when the change depends on upstream behavior (for example a new yt-dlp flag, a new failure pattern, or a new DeepSeek request field).

Rules:

- In a plain run, the table's **do not click** controls stay untouched. On `工作台` that means `button "解析"`, pressing Enter in `YouTube 视频链接`, `开始下载`, and every button in `region "任务列表"`. In settings it means `DeepSeek API Key`, `测试连通性`, and `检测 Cookies`.
- In a mock run, set `DeepSeek Base URL` to the mock URL **before** typing a key or clicking `测试连通性`. The default Base URL is the real `https://api.deepseek.com`. Never set a custom yt-dlp path in a mock run. It would bypass the fake, and `doctor` fails when that happens.
- Never substitute direct `/api/*` calls, the vitest fakes in `tests/helpers/`, or a UI-side fixture proxy for the mock run. The mocks sit behind the real server, so the UI and server code under test are the shipped ones.

The headless browser blocks every host except `127.0.0.1` and `localhost` (`--host-resolver-rules`). Server-side calls are not blocked. Every Environment Check may ask GitHub for the latest yt-dlp release, a read-only metadata lookup.

## Helper

Everything goes through one zero-dependency helper (also exposed as `pnpm run verify:bireel <command> ...`). It needs Node ≥ 22 and uses the global `fetch` and `WebSocket`:

```bash
node .agents/skills/verify-bireel/scripts/bireel-verify.mjs <command> --run <RUN_ID> [options]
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
node .agents/skills/verify-bireel/scripts/bireel-verify.mjs launch --run $RUN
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

Add `--mock-upstreams` for a mock run (see [Mock upstreams](#mock-upstreams)).

Launch exits 0 and prints `ready: <url>` plus the data, download, and evidence dirs. It refuses to reuse a `RUN_ID` whose server is still alive.

Isolation: any number of runs can coexist. Each has its own port, data dir, download dir, and browser profile. Never point the helper at the user's own BiReel, which uses port 3179 and data dir `%APPDATA%\BiReel`. The helper drives only what its own `launch` started.

## Mock upstreams

`launch --mock-upstreams` adds two stand-ins to the run before the server starts. Both live in `scripts/fakes/` and log every call into the run's scratch dir:

- **Fake yt-dlp** (`fakes/fake-yt-dlp.mjs`). It is placed first on the server's `PATH` as `<scratch>/bin/yt-dlp(.exe)`. On Windows the `.exe` is a tiny launcher compiled per run from `fakes/YtDlpShim.cs` with the .NET Framework `csc.exe` that ships with Windows, because Node cannot spawn `.cmd` files without a shell. `--version` prints `2099.01.01`, so the environment check stays `已就绪` and never shows `工具可更新`. Inspect returns a fixture whose title is `BiReel 模拟视频 <id>` and whose thumbnail is an inline SVG. Download prints real-format `[download] NN.N%` lines, then writes a placeholder video and a `.vtt` subtitle. The cookie check prints an id. The 11-character video id in the pasted link picks the scenario:

  | Video id                                | Behavior                                                                   |
  | --------------------------------------- | -------------------------------------------------------------------------- |
  | `mockok00001` (any id not listed below) | English manual + Japanese auto subtitles, download finishes in about 1.5 s |
  | `mockzhsub01` (`mockzh…`)               | Chinese manual subtitle only (no translation step)                         |
  | `mocknosub01` (`mocknosub…`)            | no subtitles                                                               |
  | `mockslow001` (`mockslow…`)             | download takes 60 s (1.7 % per second), for progress and `取消` evidence   |
  | `mockbot0001` (`mockbot…`)              | inspect works; download fails at 40 % with YouTube's bot-check error       |
  | `mockpriv001` (`mockpriv…`)             | inspect fails with `Private video`                                         |

- **Mock DeepSeek** (`fakes/mock-deepseek.mjs`) is an OpenAI-style `POST /chat/completions` server on `127.0.0.1:<random>`. Launch prints its URL as `mock DeepSeek Base URL: http://127.0.0.1:<port>`; it is also `mockDeepSeekUrl` in `<scratch>/state.json`. The API key typed into the UI picks the scenario. A key containing `401` gets an authentication error. A key containing `slow` waits 2 s per reply, so `翻译中` stays on screen. Any other key (use `sk-mock-ok`) succeeds. Translations come back as `（模拟译文 <index>）<source text>`, and the pre-analysis summary is fixed.

Launch refuses to report ready unless the server's Environment Check resolves yt-dlp to this run's fake at version `2099.01.01` and the mock DeepSeek answers `GET /health`. Call logs: `<scratch>/fake-yt-dlp.log` and `<scratch>/mock-deepseek.log`, one JSON line per call (action, URL, cookie source, sub langs; or kind `test`/`preAnalysis`/`translation` and HTTP status). Cleanup copies both into the evidence dir. They are your proof that a flow hit the mocks and nothing else. For visual screenshots of active, failed, or translating states, drive these mock scenarios (`mockslow001`, `mockbot0001`, `slow` DeepSeek key) rather than hand-rolling a temporary mock API proxy.

## Doctor

Run doctor first whenever anything looks off. It is read-only:

```bash
node .agents/skills/verify-bireel/scripts/bireel-verify.mjs doctor --run $RUN
```

Doctor exits 0 only if every line is `OK`:

- The server pid is alive.
- The port answers as BiReel.
- `/api/settings` reports this run's download dir. This proves the port is _ours_, not the user's instance.
- The Environment Check summary loads.
- `server.log` names this run's data dir.
- `dist` is not stale under the same rule as launch step 1. A stale build means you are testing old code. Run `restart --run $RUN` (keeps the run's `data/` and mock upstreams, rebuilds `dist/`, restarts the server, and reloads the browser) or `cleanup` then `launch --rebuild`.
- The browser pid is alive.
- The CDP page is on the app URL.
- Mock runs only: the server still resolves yt-dlp to the fake, and the mock DeepSeek answers.

## Drive

```bash
B="node .agents/skills/verify-bireel/scripts/bireel-verify.mjs browser --run $RUN"
$B snapshot                                   # ARIA tree to stdout: role "name" value="…" [states]
$B click --role button --name 设置
$B fill  --role textbox --name 默认下载路径 --value 'D:\tmp\x'     # single-quote literal Windows paths (or use /); --value "" clears
$B press --key Enter                          # Enter Tab Escape Space ArrowDown ArrowUp Backspace
$B wait  --role region --name 环境体检 --timeout 10000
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
- Workbench: a visually hidden `heading "工作台"`, `region "解析链接"` with `textbox "YouTube 视频链接"` and `button "解析"`, `region "视频解析预览"` after an inspect, and `region "任务列表"` with one `article "任务 <title>"` per job.
- Settings: a visually hidden `heading "设置"`, then four collapsible sections, each a region: `环境体检`, `下载与数据目录`, `DeepSeek 翻译配置`, and `YouTube Cookie Source`. **A collapsed section's controls are absent from the ARIA tree.** Each section's toggle is a button named `<state> <title> <summary>`, for example `通过 环境体检 yt-dlp … · ffmpeg …`, where `<state>` is `通过`, `需要留意`, `待处理`, `可选` or `检测中`. Expand a section with `$B click --role button --name-contains <title> --within "region:<title>"`. On a fresh page, a section is open only when its state is `需要留意` or `待处理`. In a baseline run that is only `DeepSeek 翻译配置`. Inside the sections: `button "保存设置"` and the toast `listitem "设置已保存"`; textboxes `默认下载路径`, `自定义 yt-dlp 路径（可选）`, `自定义 ffmpeg 路径（可选）`, `DeepSeek API Key`, and, after `高级选项（Base URL 与模型名称）`, `DeepSeek Base URL` and `模型名称`; `button "重新检测"`, `region "yt-dlp"`, `region "ffmpeg"`; and `radiogroup "YouTube Cookie Source 模式"` with radios `不使用`, `扩展同步（推荐）`, and `从 Firefox 读取`, plus `button "检测 Cookies"`.

The feature map in [`features/README.md`](features/README.md) has the full per-feature recipes. Read its index before driving.

In every run, never click `选择文件夹`, `打开所在文件夹`, or `打开扩展文件夹`. They open a native dialog or Explorer on the user's real desktop, not in the sandbox. Pass multi-word names quoted (`--name "检测 Cookies"`).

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
- In a PR's `## Evidence` section (or a PR comment), record text evidence only: the verified flows (label mock-run flows **verified against mock upstreams**), the `browser network` responses, and the manual-only items (companion extension sync, plus a real-network check whenever the change depends on YouTube or DeepSeek behavior). Show local screenshots in chat only.

## Cleanup

```bash
node .agents/skills/verify-bireel/scripts/bireel-verify.mjs cleanup --run $RUN
```

Cleanup closes the browser through CDP `Browser.close`. Then it kills the browser, the server, and in a mock run the mock DeepSeek **by the PIDs recorded at launch**, never by process name. On Windows it uses `taskkill /T /F`; elsewhere it sends SIGTERM to the process group. It copies `server.log`, `state.json`, and in a mock run `fake-yt-dlp.log` and `mock-deepseek.log` into the evidence dir and deletes the scratch dir, including the data, downloads, and profile. Evidence stays at `<os.tmpdir()>/bireel-verify-evidence/<RUN_ID>/`. Pass `--keep-scratch` to keep the data dir for inspection. Run cleanup after every run, including failed ones.

## Helpers

`scripts/bireel-verify.mjs` is the only entry point; `scripts/lib/upstreams.mjs` and `scripts/fakes/` are what `--mock-upstreams` installs, and you never run them directly. Its commands are `launch`, `restart`, `doctor`, `browser <goto|snapshot|text|screenshot|click|fill|press|wait|count|network>`, `cleanup`, and `paths`. Each takes `--run <id>`, or you can set `BIREEL_VERIFY_RUN` in the environment instead.

## Known environment facts

- yt-dlp and ffmpeg are resolved from `PATH` or from custom paths in settings. In a plain run only their `--version` output is used. In a mock run the fake yt-dlp handles every yt-dlp call, while the real ffmpeg is only probed with `--version`, because the fake writes the merged file itself. If either tool is missing, the badge reads `环境待配置`.
- Edge may open an `edge://` sync page target in the background. The helper ignores `edge://` and `chrome://` targets and pins the app page.
- Inside a Windows sandbox where background processes cannot outlive or be reached across separate shell invocations, run `launch`, every `browser` step, and `cleanup` inside a single command or one Node driver script (with `try`/`finally` calling `cleanup`) rather than separate tool calls.
