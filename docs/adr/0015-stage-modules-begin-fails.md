# Stage modules own their runs, and begin fails instead of rejecting

Each **Stage** (inspection, download, translation, export) runs on a shared stage skeleton (`src/server/jobs/stage.ts`, private to the Jobs module) that owns its queue, aborting a run, the commit guard that drops a run's writes once it is aborted or the app is shutting down, and cancel cleanup, including a cancel that arrives while the **Job** is still queued. All four Stages are wired inside `src/server/jobs/index.ts`, which lint enforces as the sole entry point for production code outside `src/server/jobs/`. Focused encoder tests exercise the private ffmpeg adapter directly to verify argument escaping and reject unsafe ASS paths that the Video Folder already blocks upstream.

When a Stage's preconditions do not hold at begin (no usable **Download Root**, no DeepSeek key, a missing subtitle, unavailable ffmpeg or missing ASS filter), the begin transition moves the Job to `download_failed`, `translation_failed` or `export_failed` with the reason instead of rejecting. A failure at start must show on the Job so the user knows what to fix and can retry; a rejection would leave the Job stuck in its queued status.

## Considered Options

- **Callers sequence the steps.** Before the Stage modules, callers had to remember the order of queueing, aborting, guarding commits and cleaning up, and the Job lifecycle carried special cases for them. We dropped it so each Stage keeps that order in one place.
