# Stage modules own their runs, and begin fails instead of rejecting

Each **Stage** (download, translation) is a module under `src/server/jobs/stage/` that owns its serial queue, aborting a run, the commit guard that drops a run's writes once it is aborted or the app is shutting down, and cancel cleanup, including a cancel that arrives while the **Job** is still queued. Both Stages share one skeleton behind `src/server/jobs/stage/index.ts`, which lint enforces as the sole entry point for the rest of the Jobs module; code outside `src/server/jobs/` reaches Stages only through `src/server/jobs/index.ts`.

When a Stage's preconditions do not hold at begin (no usable download directory, no DeepSeek key, the source subtitle gone), the begin transition moves the Job to `download_failed` or `translation_failed` with the reason instead of rejecting. A failure at start must show on the Job so the user knows what to fix and can retry; a rejection would leave the Job stuck in its queued status.

## Considered Options

- **Callers sequence the steps.** Before the Stage modules, callers had to remember the order of queueing, aborting, guarding commits and cleaning up, and the Job lifecycle carried special cases for them. We dropped it so each Stage keeps that order in one place.
