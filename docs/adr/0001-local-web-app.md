---
status: accepted
---

# Local web app over native desktop shell

BiReel runs as a local web server with a browser UI rather than an Electron or Tauri desktop client. This avoids native packaging complexity, desktop shell bloat, and Rust toolchain setup while keeping iteration and local launching lightweight.

A Node server plus a browser UI is naturally cross-platform, so BiReel treats Windows, macOS, and Linux desktops equally. The cost is limited to a few system capabilities that must be adapted per platform: native folder picking, opening a folder in the file manager, and terminating process trees.
