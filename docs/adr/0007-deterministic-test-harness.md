---
status: accepted
---

# Deterministic test harness

Test servers listen on an OS-assigned `127.0.0.1` port. Node's `fetch` refuses ports on the WHATWG Fetch "bad port" list with "fetch failed: bad port", and `listen(0)` can land on one of them, as seen on Windows. The helpers in `tests/helpers/ports.ts` therefore listen again until they get a port that `fetch` accepts. Some APIs take a fixed port number. For those, `freeFetchSafePort()` picks a safe port and releases it before returning.

`tests/setup.ts` raises Testing Library's `asyncUtilTimeout` from 1000 ms to 5000 ms. CI runners under parallel Vitest workers routinely exceed the default. Routine `waitFor` calls use this central timeout, and only long-running operations pass their own `timeout`.

ADR-0004 covers how tests pin the host platform.
