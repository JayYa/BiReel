# Three-stage Job pipeline: concurrent inspection, serial download and translation

A **Job** now starts at inspection and moves through three independent **Stages**: a bounded-concurrency inspection queue (up to 3 concurrent `yt-dlp` inspections), a human-gated `inspected` state where the user picks **Video Quality** and **Subtitle Track**, and then separate serial download and translation queues so downloads never wait on inspection or DeepSeek. Persisting inspection inside the **Job Ledger** lets multiple links inspect asynchronously, survive server restarts (`queued_inspection`/`inspecting` recover to `inspection_failed`; `inspected` stays ready to start), and render in one unified list, newest Job first by initial creation time. Stage changes, retries and reuse keep each Job in place.

Cancelling an active inspection aborts its `yt-dlp` process and removes the **Job** directly since no files have been written. Between download and translation, the pipeline (`src/server/jobs/stage/jobPipeline.ts`) still holds the hand-off while a cancel is under way and releases it only if the cancel is rejected, and each **Stage**'s begin rejects a **Job** that is no longer queued; only a download cancel removes `yt-dlp` `.part` files, while app shutdown aborts runs and leaves **Video Folders** untouched.

## Considered Options

- **Synchronous client-side inspection + two-stage Job pipeline (previous ADR-0006)**: Blocked the user to one inspection at a time and lost unsubmitted inspection results on reload; dropped in favor of persisted async inspection.
- **Client-only async inspection list (unpersisted)**: Avoided extending the **Job Ledger**, but lost in-flight and inspected items on refresh and split the UI into two separate lists with duplicated retry/cancel state.
