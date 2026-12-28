# Video inspect and download jobs

On `工作台` the user pastes a YouTube link into `region "解析链接"` and chooses `解析`. That immediately creates an async inspection job inside `任务列表` (`等待解析` → `解析中` → `region "视频解析预览"`). The preview shows the title, channel, duration, a `视频清晰度` and a `字幕轨道` choice, plus a status warning when translation requires an API key or when a playlist query was stripped. `开始下载` transitions that job in place to downloading. Each active download job shows a `下载` and a `翻译` stage with live progress, and it can be cancelled, retried, or deleted; completed jobs collapse into a compact row with `打开文件夹` and export/re-translate controls. The video lands in `<download dir>/<title> [<id>]/`. **Mock run only** (`launch --mock-upstreams`); in a plain run none of these controls may be clicked.

## Sub-features

- `jobs-inspect` creates an async inspection job inside `任务列表` (up to 3 concurrent inspections) from a watch, `youtu.be`, or Shorts URL, transitioning from `article "<videoId>"` (`等待解析` / `解析中`) to `region "视频解析预览"`. When the URL includes a playlist parameter, the preview shows `role="status"` `已忽略链接里的播放列表，只解析当前这个视频。`. Pasting a valid YouTube URL on `工作台` when the link box is empty and no dialog/listbox/textbox is focused auto-fills `YouTube 视频链接`.
- `jobs-inspect-cancel` uses `取消` on a `等待解析` or `解析中` `article "<videoId>"` to cancel and remove the inspection job.
- `jobs-motion` moves existing cards as jobs enter, leave, or change height (via mask reveal), skipping animation when a card's position and height are unchanged. Cards, status labels and stages briefly animate when their state changes without restarting an in-flight animation. With reduced motion enabled, only newly arriving cards fade in without sliding and existing cards skip motion.
- `jobs-inspect-error` shows `article "<videoId>"` with `解析失败`, an `alert` explaining the failure, `重试解析`, and `删除`. Submission-level failures show an independent `role="alert"` row below `解析链接` with `重试`, `编辑链接`, and `关闭` (plus `前往设置` when applicable).
- `jobs-repeat-download` reuses an existing inspection job (or retries `inspection_failed`) when the same video URL is submitted again, showing `role="status"` `已在任务中 · <title|videoId>` with a `查看` button that scrolls to and focuses the card; if a non-cancelled download/completed job already exists for that video id, `解析` opens `alertdialog "已有下载任务，是否再次下载"` with `取消` and `再次下载`.
- `jobs-subtitle-mode` indicates subtitle handling in the `字幕轨道` control: non-Chinese tracks add ` · DeepSeek 双语翻译` to the label (`aria-description="使用 DeepSeek 生成双语字幕"`); Chinese tracks show ` · 中文字幕` in the option label; videos without subtitles disable the select with `无可用字幕（仅下载视频）` (vs `不下载字幕（仅下载视频）`). Without a DeepSeek key on a non-Chinese track, the preview shows `role="status"` (`翻译外语字幕需要 DeepSeek API Key。…`) and replaces `开始下载` with `配置翻译`.
- `jobs-download` runs a job through `下载中` to `已完成` (or `已导出` after running on-demand export; see [export](./export.md)). It writes `<title>.mp4` and, for a non-Chinese track, `source/<title>.<lang>.srt`. Completed cards show a visible `打开文件夹` button (non-completed cards use an icon-only `打开文件夹` button).
- `jobs-list-summary` shows the total job count in the `任务` heading row, plus `进行中 N` and `失败 N` jump buttons when active or failed jobs exist.
- `jobs-progress` shows `progressbar "下载进度"` while downloading.
- `jobs-cancel` uses `取消` on a running download/translation job. Both stages show `已停止`, and the job shows `已取消` with `重试下载`. (Cancelling an active export instead returns the job to `已完成`; see [export](./export.md).)
- `jobs-download-failed` shows the stage `失败` with an `alert` (`下载失败：…`) and `重试下载`.
- `jobs-delete` removes an `inspected` preview or `inspection_failed` job immediately when `删除` is clicked; for download/completed/cancelled/failed jobs, `删除` opens `alertdialog "删除任务记录"` with `checkbox "同时删除本地文件夹"` and `确认删除`.
- `jobs-clear-completed` shows `清除已完成（N）` under the list once 2 or more jobs are completed. It asks for confirmation in `alertdialog "清除已完成任务"`, then removes their records and keeps the files.

## How to get to it (user POV)

- Paste a link into `YouTube 视频链接` on `工作台`, then choose `解析` or press Enter.
- Choose `开始下载` in the preview.
- Use the buttons inside a job's `article` in `任务列表`.

## Driving it with bireel-verify

Preconditions:

- Mock run: `launch --run $RUN --mock-upstreams` and `doctor` passes, including the mock-upstreams line.
- Translation needs DeepSeek pointed at the mock first ([translation](./translation.md)). Without it, inspecting a video with a non-Chinese track shows `role="status"` (`翻译外语字幕需要 DeepSeek API Key。…`) inside `region "视频解析预览"` and replaces `开始下载` with `配置翻译` (clicking `配置翻译` opens `设置`).
- `J="article:任务 BiReel 模拟视频 <id>"` scopes download/completed job buttons; inspection-in-progress or failed inspection jobs use `article:<id>`. Video ids are listed in `../SKILL.md` § Mock upstreams.

- **Inspect.** Run `$B fill --role textbox --name "YouTube 视频链接" --value "https://www.youtube.com/watch?v=mockok00001"`, `$B click --role button --name 解析`, then `$B wait --role heading --name "BiReel 模拟视频 mockok00001" --within "region:视频解析预览"`. The preview renders inside `region "任务列表"` and shows `combobox "视频清晰度"` with value `1080p · 60fps · 约 392.9 MB` and `combobox "字幕轨道"` with value `[人工] 英语 (en)`. `fake-yt-dlp.log` gains an `inspect` line.
- **Duplicate inspection notice.** While `mockok00001` is still in `region "视频解析预览"`, submit `https://www.youtube.com/watch?v=mockok00001` again. `region "解析链接"` shows `role="status"` `已在任务中 · BiReel 模拟视频 mockok00001` with `button "查看"`. Clicking `查看` scrolls to and focuses the preview card and dismisses the notice.
- **Inspect cancel.** Submit `https://www.youtube.com/watch?v=mockinsp001` and run `$B wait --name 解析中 --within "article:mockinsp001"`. Click `$B click --role button --name 取消 --within "article:mockinsp001"`, then `$B wait --gone --role article --name mockinsp001`.
- **Inspect error.** Submit `https://youtu.be/mockpriv001`, then run `$B wait --name 解析失败 --within "article:mockpriv001"`. Its `alert` reads `无法访问该视频（可能为私享视频、会员专享、已删除或受地区限制）。` with `重试解析` and `删除`. The `任务` header shows `失败 1`. Clicking `重试解析` reruns inspection in place; clicking `删除` removes `article "mockpriv001"` immediately without a confirmation dialog.
- **Repeat download.** With a completed or active job for `mockok00001` already in `任务列表`, submit `https://www.youtube.com/watch?v=mockok00001` again. Run `$B wait --role alertdialog --name "已有下载任务，是否再次下载"`, then click `再次下载` (or `取消` to abort). A new `region "视频解析预览"` appears; clicking `删除` inside it removes the preview immediately without a confirmation dialog.
- **Chinese & no-subtitle tracks.** Inspect `mockzhsub01`: `combobox "字幕轨道"` selects `[人工] 中文 (zh-Hans) · 中文字幕` and shows `开始下载` even without a DeepSeek key. Inspect `mocknosub01`: `combobox "字幕轨道"` is disabled with `无可用字幕（仅下载视频）`.
- **Download.** Run `$B network --clear`, `$B click --role button --name 开始下载 --within "region:视频解析预览"`, then `$B wait --name 已完成 --within "$J" --timeout 30000`. The finished compact card shows `双语字幕` (when translation is configured) and `button "打开文件夹"`. On disk, `<download dir>/BiReel 模拟视频 mockok00001 [mockok00001]/` holds the `.mp4`, the `.ass`, and `source/…en.srt`. The `download` log line has `"snapshot": "…/inspection-snapshots/<id>.info.json"` (the `--load-info-json` file), which proves the download reused the inspect snapshot.
- **List reordering.** With `mockok00001` completed, repeat **Inspect cancel** above. After the wait for `解析中`, run `$B screenshot --out video-jobs/stack.png`. The inspection appears above the completed card, with both rows readable. After the wait for removal, run `$B screenshot --out video-jobs/restored.png`. The completed card returns to its original position. To check the transitions themselves, watch the same steps with `--headed`. Static screenshots only show the layout.
- **Progress and cancel.** Inspect and download `mockslow001`. A few seconds later the snapshot shows `progressbar "下载进度" value="…"` inside the job. Run `$B click --role button --name 取消 --within "$J"`. The job shows `已取消`, both stages show `已停止`, and `重试下载` appears. No `yt-dlp.exe` process is left (`tasklist /FI "IMAGENAME eq yt-dlp.exe"`).
- **Download failed.** Inspect and download `mockbot0001`. Run `$B wait --name 下载失败 --within "$J"`. The job's `alert` reads `下载失败：YouTube 触发了登录或人机验证，无法下载。请前往「设置」页将「YouTube 登录来源（Cookie）」设为「扩展同步」并完成同步后重试。` and offers `重试下载`.
- **Retry.** Clicking `重试下载` reruns the download stage. The fake reads its script on every call, so a fixed fake takes effect without a relaunch.
- **Delete.** Run `$B click --role button --name 删除 --within "$J"`. `alertdialog "删除任务记录"` shows the folder path, `checkbox "同时删除本地文件夹"`, `取消`, and `确认删除`. Check the box, then run `$B click --role button --name 确认删除`. `$B count --role article --name "任务 BiReel 模拟视频 <id>"` prints `0`, and the folder is gone from the download dir.
- **Clear completed.** With 2 completed jobs (for example `mockok00001` and `mockzhsub01`), run `$B click --role button --name-contains 清除已完成`. `alertdialog "清除已完成任务"` reads `从列表中移除 2 个已完成的任务。本地的视频和字幕文件会保留。` with `取消` and `清除 2 个`. Run `$B click --role button --name "清除 2 个"`. Both articles are gone, and their folders remain in the download dir.

## Gotchas

- Never click `打开文件夹`. It opens Explorer on the user's desktop.
- The fake ignores the requested quality, so the placeholder file says nothing about quality. The job's `1080p` label is the evidence for the chosen quality.
- `删除` without the checkbox keeps the folder. Use the checkbox when you need a clean download dir for the next step.
- `解析` stays disabled until the initial job list has loaded. While a submission request is in flight, `解析` carries `data-creating` and the `正在创建任务… <url>` `role="status"` notice is visually hidden (screen-reader only).
- While an in-app tool update is running, creating, starting, or retrying a job is rejected with `TOOL_UPDATE_IN_PROGRESS` (`工具正在更新中，请等待更新完成后再启动任务。`).
- Inspection-status jobs (`queued_inspection`, `inspecting`, `inspected`, `inspection_failed`) sort first (newest-first), ahead of the attention-priority groups (`failed`, `active`, `waiting`, `cancelled`, then `completed`, newest-first within each group). Multiple `region "视频解析预览"` cards can coexist in `任务列表`; start or delete one before inspecting another if you scope by `--within "region:视频解析预览"`. Scope download jobs by `article` name, not by `--nth`.
