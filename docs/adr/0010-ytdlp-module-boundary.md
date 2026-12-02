# yt-dlp module owns every yt-dlp invocation

Every yt-dlp call goes through the **yt-dlp module** (`src/server/ytDlp/`), the only place that knows yt-dlp's argv and its stderr format. Callers get one classified `YtDlpFailure` and never see raw yt-dlp output, so a change in yt-dlp's flags or error text is absorbed in one module. `.oxlintrc.json` enforces the boundary: outside the module only its entry may be imported, and `bireel/no-ytdlp-flags-outside-module` rejects yt-dlp flag literals elsewhere in `src/server`. The binary probe (`--version` in `checkYtDlp`) stays in the host adapter.
