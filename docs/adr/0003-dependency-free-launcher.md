# Dependency-free launcher

Users start BiReel through a per-OS shell file (`BiReel.cmd`, `BiReel.command`, `BiReel.sh`) that only checks for `node` and `pnpm` and hands off to `scripts/launch.mjs`, which installs dependencies on first run and rebuilds a stale build. The launcher scripts are plain JavaScript and read `process` directly instead of going through the `HostPlatform` seam (ADR-0004), because they run before `tsx` and TypeScript are installed and must work with a bare `node`.

Platform constraints the launcher works around:

- `pnpm` is a `.cmd` shim on Windows, and Node only spawns those through a shell.
- Finder starts `BiReel.command` in a login shell that lacks the user's interactive `PATH` additions, so the script adds the usual Homebrew locations itself, and waits for a key press on failure so the Terminal message stays readable.
- `cmd.exe` does not run LF batch files reliably, so `.gitattributes` checks out `.cmd` and `.bat` files with CRLF and normalises everything else to LF.
