# BiReel verification map

This directory is the maintained source for verifying the user-facing behavior of BiReel. Read the index before you drive the app, then use the matching feature file as the recipe.

Source reviewed at: 9ea554a337ff5ea691475296c31e4677310aaf77

## Baseline preconditions

- Launch with `node .agents/skills/verify-bireel/scripts/bireel-verify.mjs launch --run $RUN` using a fresh `RUN_ID`. Add `--mock-upstreams` for the features marked **mock run** below.
- The run has its own data dir and download dir under `<os.tmpdir()>/bireel-verify/$RUN/`. `settings.json` is seeded only with `defaultDownloadDir`, which points at that download dir. There is no DeepSeek key, the cookie source is `不使用`, there are no custom tool paths, and there are no jobs.
- `doctor --run $RUN` exits 0.
- Never drive an instance that this verification run did not start.

## Scope

The app must never reach the real YouTube or DeepSeek. Features that would are driven only in a mock run, against the fake yt-dlp and the mock DeepSeek. Report them as verified against mock upstreams. The companion extension sync stays **manual-only**. See the Scope table in `../SKILL.md`.

## Driving conventions

- Set `B="node .agents/skills/verify-bireel/scripts/bireel-verify.mjs browser --run $RUN"` and run commands from the repo root.
- Start every recipe from the baseline state unless its preconditions say otherwise. Run `$B goto` to reset the page.
- Use ARIA roles and exact accessible names with `--role`, `--name`, and `--within role:name`. Names are Chinese and must match exactly, including full-width punctuation such as `（` and `）`.
- Use `wait` with a timeout instead of `sleep`.
- Leaving `设置` discards its unsaved form input, because the settings page remounts on return. `工作台` stays mounted but hidden while `设置` is open, so its link field and other state survive the round trip. Its handles are absent from snapshots until you switch back.
- Read stored state from the run's data dir (`paths --run $RUN`) or with a read-only `GET /api/settings` or `GET /api/environment-check`. Never cause a change through the API.
- Settings sections are collapsible, and a collapsed section's controls are absent from snapshots. Expand one with `$B click --role button --name-contains <title> --within "region:<title>"`. On a fresh page, only sections that need attention are open.

## Evidence and skip reporting

- Capture the user action and the resulting state. Take `$B snapshot --out <feature>/<step>.aria.txt` before and after, plus `$B screenshot --out <feature>/<step>.png` for the key state.
- Mutation evidence includes a second view: the JSON file on disk, or the same value after a reload with `$B goto`.
- Record the feature ID and entry point in each artifact's file name.
- Report an unreachable path with the attempted command and the unmet precondition.
- Report a manual-only path as manual-only. Do not report it as verified or skipped.
- Label mock-run evidence as "against mock upstreams" and attach `fake-yt-dlp.log` / `mock-deepseek.log` from the evidence dir.
- Do not report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with bireel-verify` starts with `Preconditions:` and uses labeled bullets. Each bullet pairs a user action with an exact command and an observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable evidence.

## Features

- [App shell and Environment Check badge](./app-shell.md) covers the main navigation, the environment badge, and the load-error retry.
- [Settings](./settings.md) covers editing, saving, and persisting the download path and cookie source mode, and the required-field check. This feature was proven end to end when the map was written.
- [Environment check](./environment-check.md) covers yt-dlp and ffmpeg detection, detected install sources, custom binary paths, re-checking, missing-tool warnings, outdated guidance, and in-app tool updates (`立即更新`).
- [Video inspect and download jobs](./video-jobs.md) (**mock run**) covers `解析`, the preview, `开始下载`, progress, list reordering, cancel, download failures, retry, and delete.
- [On-demand video export](./export.md) (**mock run**) covers `烧录硬字幕`, `导出视频`, export progress, cancel, export failure, retry, and invalidation on re-translate.
- [DeepSeek configuration and translation](./translation.md) (**mock run**) covers the key, Base URL, `测试连通性`, the `翻译` stage, its failure, and `仅重试翻译`.
- [YouTube cookie check](./cookie-check.md) (**mock run**) covers `检测 Cookies`.
