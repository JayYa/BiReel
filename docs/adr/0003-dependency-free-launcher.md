---
status: accepted
---

# Dependency-free launcher

Users start BiReel through a per-OS shell (`BiReel.cmd`, `BiReel.command`, `BiReel.sh`). The shell only checks that `node` and `pnpm` exist, then hands off to `scripts/launch.mjs`. The launcher installs dependencies on first run and rebuilds when the build is missing, stale, or `--rebuild` is passed. It then starts the server in its own process, so stopping the launcher stops the server.

`scripts/launch.mjs` and `scripts/build-staleness.mjs` are plain JavaScript on purpose. They run before `tsx` and TypeScript are installed, so they must work with a bare `node`. For the same reason the launcher reads `process` directly instead of going through the `HostPlatform` seam (ADR-0004). Types for code that imports `build-staleness.mjs` live in `build-staleness.d.mts`.

The build is stale in three cases: a rebuild is forced, an artifact (`dist/server/index.js`, `dist/client/index.html`) is missing, or any build input is newer than the oldest artifact. The inputs are `src`, `index.html`, `package.json` and `vite.config.ts`, and directories are walked recursively.

Platform details the launcher depends on:

- `pnpm` is a `.cmd` shim on Windows, and Node only spawns those through a shell.
- Finder starts `BiReel.command` in a login shell that lacks the user's interactive `PATH` additions. The script therefore adds the usual Homebrew locations before it looks for `node` and `pnpm`. On failure it waits for a key press so the Terminal window's message stays readable.
- `.cmd` and `.bat` files are checked out with CRLF line endings (`.gitattributes`), because `cmd.exe` does not run LF batch files reliably. Everything else is normalised to LF, so every platform and CI runner checks out identical files.

CI smoke-checks the launcher on every OS with `scripts/smoke-launcher.mjs`. The script runs the OS's shell file directly, which exercises its shebang and its git-recorded executable bit. It runs against the fresh build, waits for the server URL, checks `/api/health`, then stops the whole process tree. On POSIX the shell gets its own process group, so the server it starts is stopped too. The smoke check uses a throwaway data directory and a random port, and it never opens a browser.
