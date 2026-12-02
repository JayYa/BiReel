# Deterministic test harness

Integration tests fake yt-dlp at the `CommandRunner` seam (ADR-0004), never the server's internal modules. `createFakeYtDlp()` from `tests/helpers/fakeYtDlp.ts` recognises yt-dlp invocations, parses their argv, and answers with scripted output, files and exit codes, so the real yt-dlp module (ADR-0010), settings store and routes run unchanged and a test exercises argv construction and failure classification through the same path as production. `.oxlintrc.json` bans `vi.mock` and `vi.doMock` in tests and points to the fake yt-dlp and the fake host platform instead.

Test servers listen on an OS-assigned `127.0.0.1` port, but `listen(0)` can land on a port from the WHATWG Fetch "bad port" list (seen on Windows), which Node's `fetch` refuses. The helpers in `tests/helpers/ports.ts` therefore listen again until `fetch` accepts the port.

jsdom has no `EventSource`, so `tests/setup.ts` installs the `eventsource` package's implementation in the `client` project, and client tests receive SSE from the real test server through the same code path browsers run. Undici's `EventSource` is not used because it extends Node's `EventTarget` but dispatches jsdom's `Event`, which Node rejects.
