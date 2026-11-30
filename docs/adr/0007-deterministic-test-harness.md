---
status: accepted
---

# Deterministic test harness

Test servers listen on an OS-assigned `127.0.0.1` port. Node's `fetch` refuses ports on the WHATWG Fetch "bad port" list with "fetch failed: bad port", and `listen(0)` can land on one of them, as seen on Windows. The helpers in `tests/helpers/ports.ts` therefore listen again until they get a port that `fetch` accepts. Some APIs take a fixed port number. For those, `freeFetchSafePort()` picks a safe port and releases it before returning.

`tests/setup.ts` raises Testing Library's `asyncUtilTimeout` from 1000 ms to 5000 ms. CI runners under parallel Vitest workers routinely exceed the default. Routine `waitFor` calls use this central timeout, and only long-running operations pass their own `timeout`. The client project sets `testTimeout` to 15000 ms, well above `asyncUtilTimeout`, so under load a slow `waitFor` fails with its own diagnostic instead of the whole test hitting Vitest's 5000 ms default first.

jsdom has no `EventSource`, so `tests/setup.ts` installs the `eventsource` package's implementation as the global `EventSource` in the `client` project only. Client tests then receive SSE from the real test server through the same `EventSource` code path that browsers run, and the client needs no test-only transport. Undici's `EventSource` is not used because it extends Node's `EventTarget` but dispatches jsdom's `Event`, which Node rejects.

Integration tests fake yt-dlp at the `CommandRunner` seam, never the server's internal modules. `createFakeYtDlp()` from `tests/helpers/fakeYtDlp.ts` wraps the host's `CommandRunner`, recognises yt-dlp invocations, parses their argv into a `YtDlpCall`, and answers with scripted stdout, stderr, output files and exit codes. The real yt-dlp module, settings store and routes therefore run unchanged in tests, so a test exercises argv construction and failure classification through the same path as production. A test passes it to `createTestApp({ fakeYtDlp })`. `tests/helpers/ytDlpModule.ts` drives the module on its own. `.oxlintrc.json` bans `vi.mock` and `vi.doMock` in tests and points to the fake yt-dlp and the fake host platform instead.

ADR-0004 covers how tests pin the host platform.
