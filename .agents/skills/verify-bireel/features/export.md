# On-demand video export

Completed download jobs can be exported on demand into a standalone `<title>.export.mp4` inside the video folder. Jobs with a subtitle track (bilingual `.ass` or Chinese `.srt`) offer `烧录硬字幕` (burning hard subtitles with `ffmpeg`'s `libass` filter); jobs downloaded without subtitles offer `导出视频`. While running, the card expands to show a third `导出` stage (stage label `排队中` while card status is `等待导出`, then `导出中` with `progressbar "导出进度"`). Once finished, the compact completed card displays `已导出` instead of `已完成` and switches the button to `重新烧录` or `重新导出`. **Mock run only** (`launch --mock-upstreams`); requires `ffmpeg` (and `libass` for subtitle burning).

## Sub-features

- `export-burn` runs `烧录硬字幕` on a completed job with a subtitle track (`mockok00001` or `mockzhsub01`), writing `<title>.export.mp4`, switching the status label to `已导出`, and changing the button to `重新烧录`.
- `export-no-sub` runs `导出视频` on a completed job without subtitles (`mocknosub01`), writing `<title>.export.mp4`, switching the status label to `已导出`, and changing the button to `重新导出`.
- `export-progress-cancel` shows `导出中` and `progressbar "导出进度"` while exporting (`mockexpslow`), and `取消` stops `ffmpeg` and returns the job to `已完成` (not `已取消`) without leaving `<title>.export.mp4` (once `ffmpeg` finishes and enters final rename/publication, cancel waits for publication to finish instead of aborting).
- `export-failed` shows `导出失败`, an `导出` stage marked `失败`, an `alert` explaining the ffmpeg error (or missing source/subtitle/ffmpeg/`libass` re-checked when dequeued), `重试烧录` (or `重试导出`), and `打开文件夹` when export fails (`mockbadmp41`).
- `export-invalidation` clears `exportVideoPath` and deletes stale `<title>.export.mp4` when `仅重试翻译` runs on an already-exported job, returning it to `已完成` with `烧录硬字幕`.

## How to get to it (user POV)

- Complete a download job on `工作台`, then choose `烧录硬字幕` (with subtitle) or `导出视频` (without subtitle) on its card.
- After export completes, choose `重新烧录` or `重新导出` to run again.
- On `导出失败`, choose `重试烧录` or `重试导出`.

## Driving it with bireel-verify

Preconditions:

- Mock run: `launch --run $RUN --mock-upstreams` and `doctor` passes.
- For `export-burn` and `export-progress-cancel`, `ffmpeg` must support `libass` (`ffmpeg.assFilter === true` in `/api/environment-check`). If `libass` is missing, report subtitle burning as `verified-unreachable` (missing `libass`) and drive `export-no-sub` instead.
- For `mockok00001`, `mockexpslow`, and `mockbadmp41`, point DeepSeek at the mock first ([translation](./translation.md)).
- `J="article:任务 BiReel 模拟视频 <id>"`.

- **Burn hard subtitles.** With `mockok00001` completed, run `$B network --clear`, `$B click --role button --name 烧录硬字幕 --within "$J"`, then `$B wait --name 已导出 --within "$J" --timeout 30000`. Capture `$B snapshot --out export/01-exported.aria.txt` and `$B screenshot --out export/01-exported.png`. The card shows `已导出` and `button "重新烧录"`. `network --url export` shows `POST /api/jobs/<id>/export` with status `200`. On disk, `<download dir>/BiReel 模拟视频 mockok00001 [mockok00001]/BiReel 模拟视频 mockok00001.export.mp4` exists.
- **No-subtitle export.** Inspect and download `mocknosub01`. Once `已完成`, run `$B click --role button --name 导出视频 --within "article:任务 BiReel 模拟视频 mocknosub01"`, then `$B wait --name 已导出 --within "article:任务 BiReel 模拟视频 mocknosub01" --timeout 30000`. The button changes to `重新导出` and `<title>.export.mp4` exists on disk.
- **Progress and cancel.** Inspect and download `mockexpslow` (a 15 s 720p fake video). Once `已完成`, run `$B click --role button --name 烧录硬字幕 --within "article:任务 BiReel 模拟视频 mockexpslow"`, then `$B wait --role progressbar --name 导出进度 --within "article:任务 BiReel 模拟视频 mockexpslow" --timeout 15000`. Capture `$B snapshot --out export/02-exporting.aria.txt`, then run `$B click --role button --name 取消 --within "article:任务 BiReel 模拟视频 mockexpslow"` and `$B wait --name 已完成 --within "article:任务 BiReel 模拟视频 mockexpslow" --timeout 15000`. The job returns to `已完成` (not `已取消`), and no `.export.mp4` remains on disk.
- **Export failed.** Inspect and download `mockbadmp41` (writes an unreadable placeholder `.mp4`). Once `已完成`, run `$B click --role button --name 烧录硬字幕 --within "article:任务 BiReel 模拟视频 mockbadmp41"`, then `$B wait --name 导出失败 --within "article:任务 BiReel 模拟视频 mockbadmp41" --timeout 15000`. Capture `$B snapshot --out export/03-failed.aria.txt`. The card shows the `导出` stage as `失败`, an `alert` (`导出失败：…`), `button "重试烧录"`, and `button "打开文件夹"`.
- **Invalidation on re-translate.** On the exported `mockok00001` card, run `$B click --role button --name 仅重试翻译 --within "$J"`, then `$B wait --name 已完成 --within "$J" --timeout 30000`. The status returns to `已完成` with `button "烧录硬字幕"`, and `<title>.export.mp4` is removed from disk.

## Gotchas

- Never click `打开文件夹`. It opens Explorer on the user's desktop.
- Cancelling an export returns the job to `已完成` rather than `已取消`, preserving the downloaded video and subtitles.
- Export invokes the real local `ffmpeg` binary on the tiny MP4 generated by the fake yt-dlp. If `ffmpeg` is missing on the host, the fake falls back to a text placeholder and export will fail.
- Starting an export while an in-app tool update is running is rejected with `TOOL_UPDATE_IN_PROGRESS` (`工具正在更新中，请等待更新完成后再启动任务。`).
