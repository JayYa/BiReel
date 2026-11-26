---
status: accepted
---

# Full-stack TypeScript over Python backend

BiReel uses TypeScript end-to-end (React + Vite frontend served by a Node.js backend) and invokes `yt-dlp` and `ffmpeg` as child processes, rather than running a Python backend with `yt_dlp` as a library. A single `pnpm` toolchain with shared frontend/backend types keeps local development, startup, and maintenance simpler for a personal tool, while shelling out to the installed `yt-dlp` binary lets the user upgrade it independently when YouTube changes.
