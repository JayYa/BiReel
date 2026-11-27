# Coding Standards

Review rules for judgement calls that `oxlint` and `tsc` cannot enforce automatically.

## Async State & Concurrency

- **Guard initial loads against clobbering live state**: When an async initialization fetch (`Promise.all`, initial settings/jobs load) resolves, apply its result only if no newer live mutation (SSE event or user action) has already updated that slice, and guard state setters after `await` against unmounted components.
- **Return immutable snapshots from persisted mutations**: When a store updates an in-memory record and `await`s disk persistence, capture and return a clone of the record written by that call rather than re-reading the shared slot after `await` (where a concurrent write may have replaced it).
- **Keep persistence and side-effect ordering explicit**: Any post-persist side effect (SSE broadcast, `queueMicrotask` hook, queue advancement, temp-file cleanup) runs after `persist()` completes; callers relying on that side effect must synchronize on it rather than assuming in-memory visibility implies completion.

## Integration & UI Tests

- **Test user-observable behavior over internal hooks**: Cover lifecycle flows through public HTTP/SSE/UI surfaces. Remove tests that only exercise internal orchestrator hooks once the corresponding user-facing flow is covered.
- **Synchronize on the exact readiness condition before acting**:
  - In UI tests, wait for initial `App` hydration to settle before mutating state, and assert `toBeEnabled()` on action buttons before clicking them (SSE text can render before in-flight `busy` flags clear).
  - In server integration tests, wait for the observable side effect (SSE event, disk artifact, callback invocation) or coordinate intermediate states with an explicit Deferred gate rather than fixed `setTimeout` sleeps or polling `GET /api/jobs` alone.
- **Use the central Testing Library timeout**: Rely on `asyncUtilTimeout` configured in `tests/setup.ts` instead of repeating `{ timeout: 5000 }` on routine `waitFor` calls; pass an explicit timeout only for genuinely long-running operations (e.g., subprocess termination).
