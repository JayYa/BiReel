---
version: 1
slug: 'src-client'
primary_target: 'src/client'
related_targets: ['src/client/App.tsx', 'src/client/components']
---

# BiReel client (工作台 + 设置 + 顶栏)

Mode: Operate. One user (the developer), desktop browser, light and dark follow the system.

Job: paste a YouTube link, pick quality and subtitle track, start, then watch the download and translation stages finish without worrying; open the folder. Usually 1–3 jobs at once, occasionally more; finished jobs get deleted after watching.

Content: only real job data (title, thumbnail, quality, subtitle summary, download percent/size/speed/eta, translation phase and cue counts, error messages, output folder). No invented copy, stats or claims.

Out of scope: bilingual subtitle preview line, history, filters, generic batch actions, two-column layout, new server endpoints. "清除已完成" (≥2 completed, confirm first) is the one list-level action.

## Direction contract

THESIS: 一条链接，一条字幕条。The page is the pipeline itself, top to bottom: link → choice → running jobs. Refuses the landing-page hero, the explanatory paragraph, and the card grid that the prototype and the category default to.

OWN-WORLD: incumbent Subtitle Amber world kept whole: warm-neutral flat page, no cards or shadows, square corners, ui-sdk controls, system sans. Amber only on the single solid primary action, current nav, and focus/selection. Status colors: in progress neutral ink, failure red, done green. Hairline rules separate jobs.

STORY: the user sees at once whether the environment is ready, pastes, sees exactly what will be produced, starts, and trusts the two-stage bar; on failure the reason and the retry button sit under the failed stage.

FIRST VIEWPORT: slim top bar (BiReel mark + 工作台/设置 nav left, environment status right). Directly under it the full-width link bar (input + 解析, solid when nothing is parsed). Below: the choice panel when a video is parsed (thumbnail left, title/meta, two selects, mode line, solid 开始下载), then the job list where each active job shows a two-segment timeline (下载 | 翻译) with live numbers. Completed jobs collapse to one line at the bottom.

FORM: code-led Operate structure chosen in shape with the user; seed: none (pinned) — "整体重做…看完就删…会盯着进度看，因为怕它出错" and the confirmed brief.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
