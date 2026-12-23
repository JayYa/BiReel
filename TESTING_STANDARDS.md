# Testing Standards

The judgement calls no check makes, for tests. `CODING_STANDARDS.md` applies to test code too; these rules add what is specific to tests. Check every rule below against each test the diff adds or edits.

## Names

- **Name tests as behaviour**: A test name states what a caller sees ("a Chinese Subtitle skips translation"), not the function it calls.

## Types

- **Narrow with the test helpers**: "Narrow instead of asserting" holds in tests. Narrow with `tests/helpers/narrow.ts` (`readJson(res, isJob)`, `parseJson`, `expectShape`, `required`, `instanceOf`, `rejection`) and the guards in `src/shared/payloadGuards.ts`.

## Integration & UI Tests

- **Cover public surfaces**: Exercise lifecycle flows through HTTP, SSE, and UI boundaries; delete hook-only tests once the user-facing flow covers the same behavior.
- **Fake only system boundaries**: Fake yt-dlp through `createTestApp({ fakeYtDlp: createFakeYtDlp(...) })` at the `CommandRunner` seam (ADR-0007), other host calls through `createFakeHostPlatform` or `createTestApp` options (`desktopShell`, `binaries`, `fetchLatestYtDlpRelease`), outside services through local stub servers (the subtitles module tests and direct `Jobs` module interface tests fake DeepSeek at its port instead, ADR-0016), client HTTP calls in unit tests for deep client modules (e.g. `SettingsDraft`, `VideoPreviewCard`) through `createAppStore` + `fakeAppStoreApi` (`tests/helpers/appStoreHarness.ts`), and `console` or `fs` failures through spies; run every module under `src/` for real. When a module is hard to test without faking one of its internal collaborators, change its interface.
- **Every test can go red**: A test fails for a plausible bug a user or caller would see. Name that bug before writing the test; when none exists, the test does not earn its place.
- **Synchronize UI readiness**: Wait for initial `App` hydration to settle before mutating state, and use `clickWhenEnabled` (`tests/helpers/uiActions.ts`) or assert `toBeEnabled()` on Job Command buttons before clicking (SSE text can render while `busy` flags are still clearing).
- **Synchronize server side effects**: Wait for the observable post-persist side effect (SSE event, disk artifact, callback) or coordinate intermediate states with an explicit `Deferred` gate.
- **Pin the host platform**: A test whose assertions depend on the OS (install guidance, path examples, picker commands) passes `createFakeHostPlatform(<os>)` explicitly; `createTestApp` otherwise runs as `linux` on every machine.
- **Wait on state, not time**: A test waits for what a caller observes (an element, an SSE event, a file, a response). One that passes only with a longer timeout or a retry has a synchronization bug; fix that. Routine `waitFor` calls rely on `asyncUtilTimeout` in `tests/setup.ts`; pass an explicit `timeout` only for a long-running operation (e.g., subprocess termination).
