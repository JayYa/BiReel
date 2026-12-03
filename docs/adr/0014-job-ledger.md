# Job Ledger is the only writer of Jobs

Every change to a Job goes through the **Job Ledger** (`src/server/jobLedger.ts`), which owns `jobs.json` and the Job event stream. Its only write entries (`create`, `transition`, `remove`) take a Job lifecycle transition rather than a raw update, so no write can bypass the lifecycle rules; tests build states HTTP cannot produce by seeding `jobs.json` through `createTestApp({ jobs })`. Each applied write stamps `updatedAt`, takes the next number from one global `revision` counter persisted in `jobs.json`, and emits exactly one event. The SSE snapshot reads the same counter, so the client merges Jobs by `revision` instead of by arrival order.

Checks run against the Job at the moment of the commit, so a Job retried while its Video Folder was being deleted is rejected with `JOB_CHANGED` and stays. No lint rule guards the Ledger: only the orchestrator and app assembly use it, and it has no raw write entry to misuse.
