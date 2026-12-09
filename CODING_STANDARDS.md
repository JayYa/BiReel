# Coding Standards

The judgement calls no check makes. Everything mechanical is a check in `pnpm check` or the pre-commit hook; decisions live in `docs/adr/`. Check every rule below against the diff. A diff that adds or edits a test also follows `TESTING_STANDARDS.md`.

## Checks

- **Fix the code, not the check**: Turn a red check green by changing the code.

## Names

- **Speak the glossary**: Name a domain concept with its `GLOSSARY.md` term, in code, UI copy, and tests alike, and use one term per concept; the entry's `_Avoid_` words stay out. A new domain concept gets its `GLOSSARY.md` entry in the same change.

## Design

- **Fix without trading defects**: A fix leaves no new known defect behind. If the change adds a trap, caveat, or "known follow-up" of its own (an option that silently disables another, a workaround a later change must undo), treat that as evidence against the approach. Restate from first principles what the code must guarantee, then redesign until the new defect is gone. Report any such caveat in the diff or PR description and name what it breaks.
- **Make parameters required by default**: Every new optional parameter or option field is a caller who can silently forget it. Make it required unless omitting it is correct for every caller, and choose correctness over backward compatibility when changing a signature.
- **Collapse single-caller leftovers**: When a deletion or refactor leaves a shared helper file with only one caller, inline it into that caller and remove the file unless it marks an intentional module boundary.

## Types

- **Narrow instead of asserting**: Narrow with a type guard, `in`, or `instanceof`, and validate outside input (`req.body`, `res.json()`, `JSON.parse`, subprocess output) once at the edge where it enters. `as const` and `satisfies` are fine; capture deferred resolvers with `Promise.withResolvers()`. Type-aware lint covers `.ts`/`.tsx` only — `scripts/*.mjs` and `extension/*.js` are not type-checked, so inspect them by hand.

## Async State & Concurrency

- **Preserve live state across async boundaries**: Apply async initialization results (`Promise.all`, initial settings/jobs fetches) only to untouched state slices so live SSE events and user edits win. Guard post-`await` callbacks, global side effects (toasts), and parent state updates against stale request tokens or unmount (React 19 ignores `setState` on an unmounted component, so local `setState` alone does not need a mount guard).
- **Return pre-persist snapshots**: Capture a clone of the mutated record before `await persist()` and return that snapshot.
- **Order post-persist side effects**: Trigger SSE broadcasts, `queueMicrotask` hooks, queue advancement, and temp-file cleanup strictly after `persist()` settles.

## Error Contracts

- **Trace new throws to a handler**: When the diff makes a function throw or reject where it previously returned a value, follow every caller up to the `catch`, route error handler, or job failure path that handles it. Report any path that reaches an HTTP response, `Promise.all`, or the process top level unhandled, naming the caller.
- **Decide on the error code, never the wording**: UI behaviour that depends on an error (showing 前往设置, choosing what to render) reads its `ApiErrorCode` or yt-dlp failure `kind`, never matches the message text, so rewriting a message cannot change what the UI does. Domain modules throw errors carrying a code and no HTTP status (`pnpm lint` enforces `bireel/no-direct-error-status` against writing 4xx/5xx directly in `src/server/`).
- **Mark `void` only on self-handled promises**: Lint makes every promise awaited, handled, or marked `void`. Mark one `void` only when its own chain catches the rejection (`loadInitialData` sets `loadError`) or fire-and-forget is the intent; otherwise `await` it so the failure reaches the caller.
