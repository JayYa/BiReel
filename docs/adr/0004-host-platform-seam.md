---
status: accepted
---

# HostPlatform seam for OS-dependent reads, child processes and the clock

`src/server/hostPlatform.ts` is the only place the server reads the platform, environment, home directory and working directory. Every child process BiReel starts goes through its `CommandRunner`: binary probes, executable lookup, the folder picker, opening folders and browsers, downloads, and process-tree termination. Tests record those commands instead of running them. `.oxlintrc.json` bans `process.platform`, `process.env`, `process.cwd` and `node:os` everywhere else in `src/server` and `src/shared`.

The seam also carries the server's **Clock** (`src/server/clock.ts`): every read of the current time (`now()`, `isoNow`) and every timer (`setTimeout`, `setInterval`, `sleep`) goes through `HostPlatform.clock`, so tests can drive retries, backoffs, heartbeats and timestamps with `createFakeClock()` from `tests/helpers/fakeClock.ts` instead of waiting. A test pins the clock with `createTestApp({ hostPlatform: createHostPlatform({ platform: 'linux', clock }) })`; `createTestApp` otherwise runs on the system clock, because a frozen clock would also freeze the download-progress throttle and the cancel wait that other tests rely on. `.oxlintrc.json` bans `Date.now`, an argument-less `new Date()`, the timer globals and `node:timers` in `src/server` and `src/shared` outside `clock.ts`. Socket timeouts (`http.request`'s `timeout` for DeepSeek) stay on the socket: they measure inactivity on the connection, not elapsed time, so they are I/O, not clock reads. The client is outside the seam.

BiReel treats `win32`, `darwin` and `linux` as first-class (ADR-0001). Any other POSIX system is treated as `linux`.

`createTestApp` gives tests a fixed `linux` host on every machine, so OS-dependent output is the same everywhere. A test whose assertions depend on the OS pins its own host with `createFakeHostPlatform(<os>)`.

Platform behaviour decided behind the seam:

- **yt-dlp's JS runtime**: YouTube makes yt-dlp solve a JS challenge before it lists formats, and yt-dlp enables only deno by default. BiReel runs on Node, so `HostPlatform.nodeExecutable` (`process.execPath`) is always a working runtime: every inspect, download and cookie test passes `--js-runtimes node:<nodeExecutable>`. The solver script ships separately as `yt-dlp-ejs`. BiReel never passes `--remote-components`, so it never fetches solver code on the user's behalf. When yt-dlp reports a failed challenge, BiReel tells the user to run `pip install -U "yt-dlp[default]"`, which installs `yt-dlp-ejs`.
- **Binary lookup**: a user may install `yt-dlp` or `ffmpeg` after opening the terminal that launched BiReel, so the binary may be missing from `PATH`. BiReel then checks well-known install locations in order of preference, including WinGet's `Packages` directory on Windows.
- **Health checks never fail the report**: `checkYtDlp` and `checkFfmpeg` never reject. A lookup or probe failure resolves to `available: false` with an `error`. As a second layer, `/api/health` turns a check that rejects anyway into an unavailable entry and still returns 200. A rejected binary check reports its message as `error`. A rejected folder-picker check reports `{ available: false, tool: null }` and logs a warning, because `FolderPickerHealth` has no error field. One failing check never hides the others' results.
- **Install guidance**: each platform gets a copyable install command, unless no single command fits every host. `ffmpeg` on Linux gets none, because package managers differ per distro. Its hint shows an illustrative example instead.
- **Default directories** on Linux follow the XDG specs. The config directory is `$XDG_CONFIG_HOME`, or `~/.config` when that is unset or not absolute. The download directory is `XDG_DOWNLOAD_DIR` from `user-dirs.dirs`, a quoted value that is either `$HOME/...` or an absolute path. BiReel ignores it when it is missing or malformed.
- **Native folder picker**: on macOS the initial directory reaches `osascript` as argv, so it never needs AppleScript string escaping. `osascript` exits 1 for every script error, so only error `-128` counts as a cancel. On Linux BiReel tries `zenity`, then `kdialog`. Exit 1 with empty stderr is a cancel, and any stderr text means the dialog failed. With neither tool installed the picker is unavailable and the user types the path.
