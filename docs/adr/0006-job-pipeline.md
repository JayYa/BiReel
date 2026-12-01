---
status: accepted
---

# Job pipeline: serial downloads, separate translation queue

Jobs download one at a time. When a download finishes and the Job needs translation, BiReel hands it to a separate serial translation queue asynchronously. The download queue therefore never waits on DeepSeek.

**Output by Subtitle Track**, inside the Video Folder:

1. No Subtitle Track: the folder holds only the video. Root subtitles left by earlier runs are removed, and the Job completes.
2. Chinese Subtitle: BiReel writes `<Cleaned Title>.srt` next to the video and removes any old `.ass`. Translation is skipped and the Job completes.
3. Any other Subtitle Track: the Source Subtitle goes to `source/<Cleaned Title>.<lang>.srt`. Old root `.srt` and `.ass` files are removed, and the Job is queued for translation. Translation writes the Bilingual Subtitle as `<Cleaned Title>.ass`.

yt-dlp may write `.vtt` or `.srt`, and BiReel prefers `.srt` when both exist. When a re-run produces a different container, the new file wins. Files in the old container are removed, for example an old `.mkv` replaced by an `.mp4`.

**MKV fallback.** yt-dlp or ffmpeg may report that the selected streams cannot be muxed into MP4. BiReel then retries the download once with an `.mkv` container instead of failing.

**Subtitle preprocessing.** Manual subtitles keep their original cues and timings. Auto subtitles are cleaned before translation in four steps:

1. Cues are sorted stably by start time.
2. Rolling duplicates and incremental prefix growth (`"We are"` → `"We are testing"`) are collapsed.
3. Overlapping timestamps are fixed, so every cue has a positive duration.
4. Short adjacent fragments are merged. A merge is skipped at sentence-ending punctuation or a silence gap, or when it would exceed the duration cap.

**Bilingual Subtitle layout.** The `.ass` file shows the Chinese line on top in a larger white font (`ZhMain`). The source line sits below in a smaller pale warm colour (`SourceSub`). Both lines have a black outline.

**Cancel.** Cancelling a Job aborts its active or queued download and translation runs, waits briefly for them, removes yt-dlp `.part` files, and commits `cancelled`. A Stage run commits nothing once aborted. A download can still settle to `queued_translation` just before the abort and hand the Job to the translation queue, so right after the Job Ledger applies `cancelled` BiReel aborts the Job's runs in both queues again. A run that begins between the two aborts cannot commit, because every Stage begin and outcome transition rejects a `cancelled` Job. Only a cancel removes `.part` files. App shutdown also aborts runs but leaves the Video Folder untouched.

**Optimistic client facts.** The browser previews which Job commands are available with the same lifecycle transitions as the server. It knows whether DeepSeek is configured but cannot inspect the server's disk, so it assumes every disk-backed fact holds: the download directory is usable, the Source Subtitle and Video Folder exist, and a download retry stays in the current Video Folder. The server gathers the real facts on submit and rejects the command when an assumption is wrong.

**Video Folder module.** Every read, write and removal inside a Video Folder goes through the **Video Folder module** (`src/server/videoFolder/`). It is the only place that knows the file names inside the folder (`<Cleaned Title>.<ext>`, `.srt`, `.ass`, `source/`), the cleanup rules above, `.part` removal on cancel, and the path-safety checks before a folder is deleted (absolute path, not a drive root, not the download directory, data directory, home or working directory or an ancestor of one, folder name ending in ` [<videoId>]`, a real directory rather than a symlink). It does not know about Jobs, so the orchestrator keeps one check of its own: it refuses to delete a folder that another active Job is using (`409 VIDEO_FOLDER_IN_USE`), and it runs that check before asking the handle to remove the folder, so a folder that is both in use and unsafe now answers 409 rather than 400. Callers open a handle only for a Job with a recorded Video Folder; with none, the orchestrator answers as if the source subtitle were missing or the path were unsafe. Its entry, `src/server/videoFolder/index.ts`, exposes `createVideoFolders`: `locate(downloadDir, video)` returns a Video Folder location, and `at(address)` returns a handle for that location plus the recorded Source Subtitle path (`null` when there is none). The handle offers `receiveDownload`, `cleanupPartials`, `writeBilingual`, `readSourceSubtitle`, `hasSourceSubtitle`, `exists` and `remove({ defaultDownloadDir, videoId })`. Failures surface as one `VideoFolderError` with a kind. `.oxlintrc.json` enforces the boundary: code outside `src/server/videoFolder/` may import only the entry, and the download runner, the translation runner and the orchestrator may not import `node:fs` or `fs`, so they cannot touch the folder except through the handle.

**Job Ledger.** Every change to a Job goes through the **Job Ledger** (`src/server/jobLedger.ts`), which also owns `jobs.json`. It exposes three write entries: `create` takes the result of the create transition, `transition(id, fn)` takes a function from the current Job to a Job lifecycle transition result, and `remove(id)` removes a Job, re-running the delete transition at commit time so a Job retried while the orchestrator was deleting its Video Folder is rejected (the orchestrator answers 409) and stays in the list. Each returns `applied` (with the written Job), `rejected` (with the lifecycle rejection) or `not_found`. The Ledger does not know HTTP; the orchestrator maps a rejection to its HTTP error. For every applied write the Ledger stamps `updatedAt` from the host platform clock, assigns the next revision, persists, and then emits exactly one event: `job_updated` for create and transition, `job_deleted` for remove. A rejected write assigns no revision and emits nothing. The Ledger owns the Job event stream: an SSE connection gets its snapshot from the Ledger, so the snapshot revision and later event revisions come from the same counter. Transitions set `createdAt` and `completedAt` through `now`, never `updatedAt`. A Stage run commits through `transition`; once the run is aborted or the app is shutting down, its transition function returns a `STAGE_STOPPED` rejection, and that check happens at the moment of the commit. Reads (`list`, `getById`, `snapshot`) and `flush` stay public; raw updates, appends and removals that bypass a transition do not exist, and tests build states HTTP cannot produce by seeding `jobs.json` through `createTestApp({ jobs })`. No lint rule guards the Ledger: only the orchestrator and app assembly use it, and it has no raw write entry to misuse.

**Job revision.** Every Job write (create, update, delete, and the interrupted-run recovery at startup) takes the next number from one global, monotonically increasing `revision` counter persisted in `jobs.json`, and the client merges its Job list by that `revision` instead of by arrival order.
