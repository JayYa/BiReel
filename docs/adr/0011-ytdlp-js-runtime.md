# yt-dlp solves YouTube's JS challenge with BiReel's own Node

YouTube makes yt-dlp solve a JS challenge before it lists formats, and yt-dlp enables only deno by default. BiReel runs on Node, so `process.execPath` is always a working runtime: every inspect, download and cookie test passes `--js-runtimes node:<nodeExecutable>`. BiReel never passes `--remote-components`, so it never fetches solver code on the user's behalf; the solver ships separately as `yt-dlp-ejs`, and a failed challenge tells the user to run `pip install -U "yt-dlp[default]"`.
