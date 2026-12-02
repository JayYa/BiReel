# Downloads reuse the Inspection Snapshot

Inspecting a Source Video and then downloading it would run yt-dlp's full extraction twice (webpage, player API, player JS, JS challenge: about 5–10 seconds each, not cached by yt-dlp). So every successful inspection stores yt-dlp's raw output as the video's **Inspection Snapshot**, and a Job's first download passes it with `--load-info-json` instead of the URL when it is under an hour old and was taken under the current Cookie Source mode.

The stream URLs inside a snapshot expire and may be bound to the IP that inspected them, so a download run uses the snapshot at most once: any failure other than a cancel falls back once to a full extraction from the URL, and a manual retry always extracts from the URL. The one-hour window is deliberately shorter than YouTube's URL expiry, trading some reuse for not depending on the URL format.
