# Outdated Tool: yt-dlp asks GitHub for its latest release, ffmpeg only has a minimum

yt-dlp tracks YouTube changes, so a few weeks without updating can already break inspection. The **Environment Check** therefore compares the local yt-dlp against the latest release of GitHub `yt-dlp/yt-dlp`, fetched through the **HostAdapter** (`fetchLatestYtDlpRelease`) without proxy support. yt-dlp versions are release dates (`YYYY.MM.DD`, nightly adds a suffix), so only the date part is compared and a nightly newer than the latest stable is not outdated. A successful answer is cached for 6 hours on the **HostPlatform** Clock, which keeps routine checks fast and well below GitHub's unauthenticated limit of 60 requests per hour; the 「重新检测」 button sends `GET /api/health?refresh=1` to skip the cache. GitHub is often unreachable from mainland China, so a failed query must never fail the check: it falls back to estimating from the local release date, labelled as an estimate.

ffmpeg changes slowly and distributions pin old major versions on purpose, so BiReel only checks it against a fixed minimum (5.0) and never goes online for it. Comparing against the latest ffmpeg would nag users whose builds are perfectly fine.

BiReel only shows a copyable upgrade command for the user's platform and never runs it: it cannot tell how a tool was installed (winget, brew, pipx, pip, standalone exe), and running the wrong package manager is worse than asking the user. An Outdated Tool is a warning and never blocks a **Job Command**.

Asking GitHub for release metadata does not contradict ADR-0011. That ADR keeps BiReel from downloading and running code on the user's behalf; reading one version string is a read-only metadata lookup, and the user still decides whether and how to upgrade.
