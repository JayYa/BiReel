# App shell and Environment Check badge

Every page shares a top bar with the BiReel logo and name, a `主导航` navigation that switches between `工作台` and `设置`, and an environment badge. The badge is the Environment Check result and is a button in all four states: `环境就绪` (yt-dlp, ffmpeg and DeepSeek ready), `翻译未配置` (tools found, DeepSeek not configured), `工具可更新` (an Outdated Tool: a yt-dlp behind its latest release, or an ffmpeg below the minimum version 5.0; this wins over `翻译未配置` and only warns), and `环境待配置` (a tool is missing; this wins over everything). When `ffmpeg` is available but lacks the `ass` (`libass`) filter, the badge reads `缺少 libass` (when `ready`) or `<label> · 缺少 libass`. Clicking it opens settings. Hovering or focusing it opens a card, `region "环境检查详情"`, listing 检测项 and 当前配置. If loading settings or jobs fails, an alert with `重试` appears above the page; if the Environment Check fails, a separate alert (`环境体检失败：…`) with `重试体检` appears.

## Sub-features

- `shell-nav` switches between `工作台` and `设置`. The active button carries `aria-current="page"`.
- `shell-badge-ready` shows the `环境就绪` button when both tools are available and DeepSeek is configured. In a plain run it is unreachable without a real key; in a mock run it appears after saving the mock DeepSeek key ([translation](./translation.md)).
- `shell-badge-translation` shows the `翻译未配置` button when both tools are available and no DeepSeek key is saved and neither tool is outdated. This is the usual baseline state of a verify run.
- `shell-badge-outdated` shows a `工具可更新` button when a tool is usable but outdated. Choosing it opens settings. It is the baseline instead of `翻译未配置` whenever the machine's yt-dlp is behind the latest GitHub release (or, with GitHub unreachable, dated more than 60 days ago) or its ffmpeg is older than 5.0. Otherwise it cannot be reached here and is manual-only.
- `shell-badge-missing` shows a `环境待配置` button when a tool is missing. Choosing it opens settings.
- `shell-badge-card` opens `region "环境检查详情"` on hover or keyboard focus. It lists yt-dlp, ffmpeg, optional `libass` (`✗` `仅影响字幕烧录`, shown only when `ffmpeg` is available without `libass`), and DeepSeek (✓/✗, or `!` named `可更新` for an Outdated Tool together with `最新版本 <tag>`, `无法获取最新版本，按发布日期估算` or `最低版本 5.0`, plus version, path or model), the default download path and the Cookie Source.
- `shell-load-error` shows an alert with `重试` when settings or jobs loading fails, and a separate alert (`环境体检失败：…`) with `重试体检` when the Environment Check fails.

## How to get to it (user POV)

- Open the app URL. The workbench is the default page.
- Choose `工作台` or `设置` in the top bar.
- Choose the Environment Check badge in any state.

## Driving it with bireel-verify

Preconditions:

- Baseline run is launched and `doctor` passes.
- For `shell-badge-missing`, a missing tool is needed. Create it through settings as described in [environment-check](./environment-check.md), not by editing `PATH`.

- **Initial page.** Run `$B goto` and then `$B wait --role navigation --name 主导航`. The snapshot shows the `banner` with `BiReel`, buttons `工作台` and `设置`, the visually hidden `heading "工作台"`, and `region "解析链接"` holding `textbox "YouTube 视频链接"`.
- **Badge baseline.** Run `$B wait --role button --name 翻译未配置`. `$B count --role button --name 环境待配置` prints `0`. If the local yt-dlp or ffmpeg is outdated, the baseline is `工具可更新` instead: wait for that button and record which tool the card flags. That is the expected state, not a failure.
- **Card.** Run `$B click --role button --name 设置`, `$B click --role button --name 工作台`, then `$B press --key Tab` twice to focus the badge. Run `$B wait --name-contains 仅影响非中文字幕翻译`, then capture `$B snapshot --out shell/card.aria.txt`. `region "环境检查详情"` lists yt-dlp and ffmpeg with ✓, DeepSeek with ✗, `默认下载路径` with the run's download dir, and `Cookie Source` `未使用`. Pressing Enter on the focused badge opens settings.
- **To settings.** Run `$B click --role button --name 设置` and then `$B wait --role region --name 环境体检`. The hidden heading is now `设置`, and the four settings sections appear.
- **Back.** Run `$B click --role button --name 工作台` and then `$B wait --role region --name 任务列表`. `$B count --role heading --name 设置` prints `0`, which proves the settings page is gone. In a plain run, do not use the link field or `解析`; inspect needs a mock run.
- **Active tab.** Run `$B text --out shell/active.txt`, and capture `$B screenshot --out shell/active.png`. The ARIA snapshot does not print `aria-current`, so prove the active tab with the screenshot, where the active button is highlighted.
- **Badge missing.** After a bad custom yt-dlp path is saved, run `$B wait --role button --name 环境待配置`, then `$B click --role button --name 环境待配置`. The settings page opens with `环境体检` already expanded (its toggle reads `待处理 环境体检 缺少 yt-dlp`), and `region "yt-dlp"` shows `未检测到`.

## Gotchas

- The badge is a button in every ready/warning/missing state. `体检中…` and `体检失败` (when Environment Check fails with no prior result) are plain text and open no card.
- The card opens after a short hover delay. Use `wait`, not an immediate `snapshot`.
- While the Environment Check is loading, the badge reads `体检中…`. Wait for the final state.
- No safe user path triggers `shell-load-error` against a live server. Stopping the server mid-run triggers it, but that also breaks `doctor`. Report this sub-feature as not exercised unless the task is specifically about it.
- The window title is `BiReel — YouTube 双语字幕视频下载工具`. It appears as the `RootWebArea` name in snapshots and identifies the app in evidence.
