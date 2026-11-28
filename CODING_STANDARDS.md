# Coding Standards

Check every rule below against the diff.

## Design

- **Fix without trading defects**: A fix leaves no new known defect behind. If the change adds a trap, caveat, or "known follow-up" of its own (an option that silently disables another, a workaround a later change must undo), treat that as evidence against the approach. Restate from first principles what the code must guarantee, then redesign until the new defect is gone. Report any such caveat in the diff or PR description and name what it breaks.

## Async State & Concurrency

- **Preserve live state during initial loads**: Apply async initialization results (`Promise.all`, initial settings/jobs fetches) only to untouched state slices so live SSE events and user edits win. Gate post-`await` state setters on mount status.
- **Return pre-persist snapshots**: Capture a clone of the mutated record before `await persist()` and return that snapshot.
- **Order post-persist side effects**: Trigger SSE broadcasts, `queueMicrotask` hooks, queue advancement, and temp-file cleanup strictly after `persist()` settles.

## Error Contracts

- **Trace new throws to a handler**: When the diff makes a function throw or reject where it previously returned a value, follow every caller up to the `catch`, route error handler, or job failure path that handles it. Report any path that reaches an HTTP response, `Promise.all`, or the process top level unhandled, naming the caller.

## Integration & UI Tests

- **Cover public surfaces**: Exercise lifecycle flows through HTTP, SSE, and UI boundaries; delete hook-only tests once the user-facing flow covers the same behavior.
- **Synchronize UI readiness**: Wait for initial `App` hydration to settle before mutating state, and assert `toBeEnabled()` on action buttons before clicking (SSE text can render while `busy` flags are still clearing).
- **Synchronize server side effects**: Wait for the observable post-persist side effect (SSE event, disk artifact, callback) or coordinate intermediate states with an explicit `Deferred` gate.
- **Pin the host platform**: A test whose assertions depend on the OS (install guidance, path examples, picker commands) passes `createFakeHostPlatform(<os>)` explicitly; `createTestApp` otherwise runs as `linux` on every machine.
- **Use central wait timeouts**: Rely on `asyncUtilTimeout` in `tests/setup.ts` for routine `waitFor` calls; pass an explicit `timeout` only for long-running operations (e.g., subprocess termination).
