# Video inspect and download jobs

On `工作台` the user pastes a YouTube link and chooses `解析`. A preview shows the title, channel, duration, video id, a `视频清晰度` and a `字幕轨道` choice, and a note on how subtitles will be handled. `开始下载` adds a job to `任务列表`. Each job shows a `下载` and a `翻译` stage with live progress, and it can be cancelled, retried, or deleted. The video lands in `<download dir>/<title> [<id>]/`. **Mock run only** (`launch --mock-upstreams`); in a plain run none of these controls may be clicked.

## Sub-features

- `jobs-inspect` fills `region "视频解析预览"` from a link (watch, `youtu.be`, or Shorts URL).
- `jobs-inspect-error` shows the inspect failure for an unavailable video.
- `jobs-subtitle-mode` explains the plan in `status "字幕处理模式提示"`: translate a non-Chinese track to bilingual `.ass`, keep a Chinese track as `.srt` and skip translation, or download video only. Without a DeepSeek key it adds a `前往设置` button.
- `jobs-download` runs a job through `下载中` to `已完成`. It writes `<title>.mp4` and, for a non-Chinese track, `source/<title>.<lang>.srt`.
- `jobs-progress` shows `progressbar "下载进度"` while downloading.
- `jobs-cancel` uses `取消` on a running job. Both stages show `已停止`, and the job shows `已取消` with `重试下载`.
- `jobs-download-failed` shows the stage `失败` with an `alert` (`下载失败：…`) and `重试下载`.
- `jobs-delete` uses `删除` to open `alertdialog "删除任务记录"`. The checkbox `同时删除本地文件夹` also removes the folder. Confirm with `确认删除`.
- `jobs-clear-completed` shows `清除已完成（N）` under the list once 2 or more jobs are completed. It asks for confirmation in `alertdialog "清除已完成任务"`, then removes their records and keeps the files.

## How to get to it (user POV)

- Paste a link into `YouTube 视频链接` on `工作台`, then choose `解析` or press Enter.
- Choose `开始下载` in the preview.
- Use the buttons inside a job's `article` in `任务列表`.

## Driving it with bireel-verify

Preconditions:

- Mock run: `launch --run $RUN --mock-upstreams` and `doctor` passes, including the mock-upstreams line.
- Translation needs DeepSeek pointed at the mock first ([translation](./translation.md)). Without it, clicking `开始下载` with a non-Chinese track does not create a job; instead the preview shows an `alert` (`尚未配置 DeepSeek API Key，无法翻译非中文字幕…`) with `前往设置`.
- `J="article:任务 BiReel 模拟视频 <id>"` scopes job buttons. Video ids are listed in `../SKILL.md` § Mock upstreams.

- **Inspect.** Run `$B fill --role textbox --name "YouTube 视频链接" --value "https://www.youtube.com/watch?v=mockok00001"`, `$B click --role button --name 解析`, then `$B wait --role heading --name "BiReel 模拟视频 mockok00001" --within "region:视频解析预览"`. The preview shows `combobox "视频清晰度"` with value `1080p · 60fps · 约 392.9 MB` and `combobox "字幕轨道"` with value `[人工] 英语 (en)`. `fake-yt-dlp.log` gains an `inspect` line.
- **Inspect error.** Use `https://youtu.be/mockpriv001`. `$B text` contains `无法访问该视频（可能为私享视频、会员专享、已删除或受地区限制）。`
- **Chinese track.** Inspect `mockzhsub01`. `status "字幕处理模式提示"` reads `中文字幕：直接下载原始 .srt，跳过翻译。` (`.srt` is in a `<code>` element, so wait on `--name-contains "中文字幕：直接下载原始"`).
- **Download.** Run `$B network --clear`, `$B click --role button --name 开始下载`, then `$B wait --name 已完成 --within "$J" --timeout 30000`. The finished job shows `双语字幕 6 / 6 条` when translation is configured. On disk, `<download dir>/BiReel 模拟视频 mockok00001 [mockok00001]/` holds the `.mp4`, the `.ass`, and `source/…en.srt`. The `download` log line has `"snapshot": "…/inspection-snapshots/<id>.info.json"` (the `--load-info-json` file), which proves the download reused the inspect snapshot.
- **Progress and cancel.** Inspect and download `mockslow001`. A few seconds later the snapshot shows `progressbar "下载进度" value="…"` inside the job. Run `$B click --role button --name 取消 --within "$J"`. The job shows `已取消`, both stages show `已停止`, and `重试下载` appears. No `yt-dlp.exe` process is left (`tasklist /FI "IMAGENAME eq yt-dlp.exe"`).
- **Download failed.** Inspect and download `mockbot0001`. Run `$B wait --name 下载失败 --within "$J"`. The job's `alert` reads `下载失败：YouTube 触发了登录或人机验证，无法下载。请前往「设置」页将 Cookie Source 设为「扩展同步」并完成同步后重试。` and offers `重试下载`.
- **Retry.** Clicking `重试下载` reruns the download stage. The fake reads its script on every call, so a fixed fake takes effect without a relaunch.
- **Delete.** Run `$B click --role button --name 删除 --within "$J"`. `alertdialog "删除任务记录"` shows the folder path, `checkbox "同时删除本地文件夹"`, `取消`, and `确认删除`. Check the box, then run `$B click --role button --name 确认删除`. `$B count --role article --name "任务 BiReel 模拟视频 <id>"` prints `0`, and the folder is gone from the download dir.
- **Clear completed.** With 2 completed jobs (for example `mockok00001` and `mockzhsub01`), run `$B click --role button --name-contains 清除已完成`. `alertdialog "清除已完成任务"` reads `从列表中移除 2 个已完成的任务。本地的视频和字幕文件会保留。` with `取消` and `清除 2 个`. Run `$B click --role button --name "清除 2 个"`. Both articles are gone, and their folders remain in the download dir.

## Gotchas

- Never click `打开所在文件夹`. It opens Explorer on the user's desktop.
- The fake ignores the requested quality, so the placeholder file says nothing about quality. The job's `1080p` label is the evidence for the chosen quality.
- `删除` without the checkbox keeps the folder. Use the checkbox when you need a clean download dir for the next step.
- The job list sorts jobs by attention priority (failed, active, waiting, cancelled, then completed) and keeps newest-first order only within each group; ids are fixed, and inspecting the same id again reuses its folder name. Scope by `article` name, not by `--nth`.
