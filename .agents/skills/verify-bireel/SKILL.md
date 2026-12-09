---
name: verify-bireel
description: Run before marking a PR ready for review, writing PR evidence, or claiming a local feature works whenever src/client or src/server changed. Drives the real BiReel web app in an isolated headless Edge/Chrome over CDP, capturing ARIA snapshots, screenshots, API responses, and on-disk side effects. YouTube and DeepSeek are never contacted; with `launch --mock-upstreams` a fake yt-dlp and a mock DeepSeek let it drive inspect (解析), downloads, jobs, translation, and the cookie check offline.
---

Read and follow [`.claude/skills/verify-bireel/SKILL.md`](../../../.claude/skills/verify-bireel/SKILL.md) and its feature map at [`.claude/skills/verify-bireel/features/README.md`](../../../.claude/skills/verify-bireel/features/README.md).
