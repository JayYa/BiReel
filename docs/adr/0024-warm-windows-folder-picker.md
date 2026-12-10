# Warm Windows STA helper for native Download Root folder picking

On Windows, cold-spawning `powershell.exe -NoProfile -STA` and compiling DPI-awareness P/Invoke via `Add-Type -MemberDefinition` (`csc.exe`) on every click took ~1s warm (and longer cold or under Windows Defender) before the native **Download Root** folder dialog even appeared. To reach ~100–200ms perceived open time while keeping the native OS dialog (ADR-0001) and zero native dependencies (ADR-0003), Windows folder picking now uses an on-demand warm `powershell.exe -NoProfile -STA` helper communicating over stdin/stdout line IPC. The Settings page triggers an asynchronous, fire-and-forget warmup request on mount so even the first click is warm while users who stay on the Workbench incur no background process overhead.

Inside the helper, Windows prefers the modern Explorer-style COM `IFileOpenDialog` (`FOS_PICKFOLDERS`) and falls back to `FolderBrowserDialog` if COM initialization fails. The helper resolves localized dialog labels (`SetTitle`, `SetOkButtonLabel`, `SetFileNameLabel`) from the user's preferred Windows language list (`User Profile\Languages`, falling back to `CurrentCulture` and `CurrentUICulture`), loads the shared BiReel `favicon.ico` onto the owner `Form` and dialog window (`WM_SETICON`), and promotes the active popup to the foreground so the browser does not obscure it. The helper exits automatically after 5 minutes of idle time, exits on stdin EOF to prevent orphan processes, and is disposed in `app.stop()`. If the helper crashes mid-request, the server transparently restarts it and retries once; if a dialog is already open when another pick request arrives, the server rejects the concurrent request with HTTP `409` instead of hanging silently. macOS (`osascript`) and Linux (`zenity`/`kdialog`) remain unchanged.

## Considered Options

- **Per-click script optimization only**: Removing or caching `Add-Type` still pays ~430–700ms per click for PowerShell + WinForms cold startup, missing the ~100–200ms target.
- **Cached locally compiled `.exe` via `csc.exe`**: Avoids a long-lived helper process, but generating and running an unsigned local executable risks Windows Defender real-time scan stalls and false positives.
- **In-app web directory browser modal**: Opens instantaneously across all platforms, but departs from ADR-0001 and loses native OS affordances such as Quick Access and pinned folders.

## Consequences

- `DesktopShell` gains warmup and lifecycle disposal (`app.stop()`), while all child process spawning remains behind `HostPlatform` (ADR-0004).
- An idle Windows PowerShell STA process uses ~30–50 MB of memory while warm, bounded by the 5-minute idle timeout.
