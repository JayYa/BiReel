# Job pipeline: serial downloads, separate translation queue

Jobs download one at a time. When a download finishes and the Job needs translation, BiReel hands it to a separate serial translation queue, so the download queue never waits on DeepSeek.

**Cancel across two queues.** A download can settle to `queued_translation` just before a cancel aborts it and hand the Job to the translation queue. So right after the Job Ledger (ADR-0014) applies `cancelled`, BiReel aborts the Job's runs in both queues again, and every Stage transition rejects a `cancelled` Job, so a run that begins between the two aborts cannot commit. Only a cancel removes yt-dlp `.part` files; app shutdown also aborts runs but leaves the Video Folder untouched.

**Optimistic client facts.** The browser previews which Job commands are available with the same lifecycle transitions as the server, but it cannot inspect the server's disk. It assumes every disk-backed fact holds: the download directory is usable, the Source Subtitle and Video Folder exist, and a download retry stays in the current Video Folder. The server gathers the real facts on submit and rejects the command when an assumption is wrong.
