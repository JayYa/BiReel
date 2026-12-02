# HostPlatform seam for OS-dependent reads, child processes and the clock

`src/server/hostPlatform.ts` is the only place the server reads the platform, environment, home or working directory, starts a child process (through its `CommandRunner`), or reads the time and sets timers (through its **Clock**, `src/server/clock.ts`). Tests swap in a fake host and a fake clock instead of mocking modules, so OS-dependent behaviour, retries, backoffs and timestamps are testable on any machine without waiting. `.oxlintrc.json` bans the direct APIs (`process.platform`, `process.env`, `node:os`, `Date.now`, timer globals and the like) elsewhere in `src/server` and `src/shared`.

BiReel treats `win32`, `darwin` and `linux` as first-class (ADR-0001), and any other POSIX system as `linux`. `createTestApp` gives tests a fixed `linux` host but the system clock, because a frozen clock would also freeze the download-progress throttle and the cancel wait that other tests rely on. Socket timeouts (DeepSeek's `http.request` `timeout`) stay on the socket: they measure connection inactivity, not elapsed time. The client is outside the seam.

A user may install `yt-dlp` or `ffmpeg` after opening the terminal that launched BiReel, so a binary missing from `PATH` is looked up in well-known install locations, including WinGet's `Packages` directory on Windows.
