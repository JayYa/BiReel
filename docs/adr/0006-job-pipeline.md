# Job pipeline: serial downloads, separate translation queue

Jobs download one at a time. When a download finishes and the Job needs translation, BiReel hands it to a separate serial translation queue, so the download queue never waits on DeepSeek.

Two queues let a cancel race the hand-off: a download can settle to `queued_translation` just as a cancel aborts it. The pipeline (`src/server/jobs/stage/jobPipeline.ts`) therefore holds the hand-off while a cancel is under way and releases it only if the cancel is rejected, and each **Stage**'s begin rejects a Job that is no longer queued, so nothing starts after a cancel commits and no second abort is needed. Only a cancel removes yt-dlp `.part` files; app shutdown also aborts runs but leaves the **Video Folder** untouched.
