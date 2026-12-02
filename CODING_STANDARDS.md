# Coding Standards

The judgement calls no check makes. Everything mechanical is a check in `pnpm check` or the pre-commit hook; decisions live in `docs/adr/`. Check every rule below against the diff.

## Checks

- **Fix the code, not the check**: Turn a red check green by changing the code. A lint rule, a `tsconfig.json` flag, the file size limit, or a test changes only in its own commit, and that commit's message says why.

## Names

- **Speak the glossary**: Name a domain concept with its `GLOSSARY.md` term, in code, UI copy, and tests alike, and use one term per concept; the entry's `_Avoid_` words stay out. A new domain concept gets its `GLOSSARY.md` entry in the same change.
- **Name tests as behaviour**: A test name states what a caller sees ("a Chinese Subtitle skips translation"), not the function it calls.

## Design

- **Fix without trading defects**: A fix leaves no new known defect behind. If the change adds a trap, caveat, or "known follow-up" of its own (an option that silently disables another, a workaround a later change must undo), treat that as evidence against the approach. Restate from first principles what the code must guarantee, then redesign until the new defect is gone. Report any such caveat in the diff or PR description and name what it breaks.
- **Make parameters required by default**: Every new optional parameter or option field is a caller who can silently forget it. Make it required unless omitting it is correct for every caller, and choose correctness over backward compatibility when changing a signature.

## Types

- **Narrow instead of asserting**: An `as` or `!` assertion is a hidden `any`. Narrow with a type guard, `in`, or `instanceof`, and validate outside input (`req.body`, `JSON.parse`, subprocess output) once, at the edge where it enters. `as const` and `satisfies` are fine. `pnpm lint` rejects both (`typescript/consistent-type-assertions`, `typescript/no-non-null-assertion`). The `any` that `res.json()`, `JSON.parse`, and `Reflect.apply` return is the same hole: annotating it (`const x: T = JSON.parse(text)`) asserts without saying so. Narrow it too; `pnpm lint` rejects any `any` that flows into a typed value, a property access, a call, an argument, or a return (`typescript/no-unsafe-*`). These rules cover `.ts`/`.tsx` only: `scripts/*.mjs` and `extension/*.js` are not type-checked yet, so lint cannot see their `any`. In tests, narrow with `tests/helpers/narrow.ts` (`readJson(res, isJob)`, `parseJson`, `expectShape`, `required`, `instanceOf`, `rejection`) and the guards in `src/shared/payloadGuards.ts`.

## Async State & Concurrency

- **Preserve live state during initial loads**: Apply async initialization results (`Promise.all`, initial settings/jobs fetches) only to untouched state slices so live SSE events and user edits win. Gate post-`await` state setters on mount status.
- **Return pre-persist snapshots**: Capture a clone of the mutated record before `await persist()` and return that snapshot.
- **Order post-persist side effects**: Trigger SSE broadcasts, `queueMicrotask` hooks, queue advancement, and temp-file cleanup strictly after `persist()` settles.

## Error Contracts

- **Trace new throws to a handler**: When the diff makes a function throw or reject where it previously returned a value, follow every caller up to the `catch`, route error handler, or job failure path that handles it. Report any path that reaches an HTTP response, `Promise.all`, or the process top level unhandled, naming the caller.
- **Mark `void` only on self-handled promises**: Lint makes every promise awaited, handled, or marked `void`. Mark one `void` only when its own chain catches the rejection (`loadInitialData` sets `loadError`) or fire-and-forget is the intent; otherwise `await` it so the failure reaches the caller.

## Integration & UI Tests

- **Cover public surfaces**: Exercise lifecycle flows through HTTP, SSE, and UI boundaries; delete hook-only tests once the user-facing flow covers the same behavior.
- **Fake only system boundaries**: Fake yt-dlp through `createTestApp({ fakeYtDlp: createFakeYtDlp(...) })` at the `CommandRunner` seam (ADR-0007), other host calls through `createFakeHostPlatform` or `createTestApp` `hostOverrides`, outside services through local stub servers (the subtitles module tests fake DeepSeek at its port instead, ADR-0016), and `console` or `fs` failures through spies; run every module under `src/` for real. When a module is hard to test without faking one of its internal collaborators, change its interface.
- **Every test can go red**: A test fails for a plausible bug a user or caller would see. Name that bug before writing the test; when none exists, the test does not earn its place.
- **Synchronize UI readiness**: Wait for initial `App` hydration to settle before mutating state, and assert `toBeEnabled()` on action buttons before clicking (SSE text can render while `busy` flags are still clearing).
- **Synchronize server side effects**: Wait for the observable post-persist side effect (SSE event, disk artifact, callback) or coordinate intermediate states with an explicit `Deferred` gate.
- **Pin the host platform**: A test whose assertions depend on the OS (install guidance, path examples, picker commands) passes `createFakeHostPlatform(<os>)` explicitly; `createTestApp` otherwise runs as `linux` on every machine.
- **Wait on state, not time**: A test waits for what a caller observes (an element, an SSE event, a file, a response). One that passes only with a longer timeout or a retry has a synchronization bug; fix that. Routine `waitFor` calls rely on `asyncUtilTimeout` in `tests/setup.ts`; pass an explicit `timeout` only for a long-running operation (e.g., subprocess termination).
