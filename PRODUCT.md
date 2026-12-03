# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person: the developer, using BiReel on their own desktop. They watch foreign-language YouTube videos offline and need them to arrive ready to play with Chinese alongside the original language. No other audiences are planned.

## Product Purpose

BiReel downloads a single YouTube video in a chosen quality and, in the same job, produces a bilingual subtitle (original line plus Simplified Chinese translation) that a local player loads by default. Success is pasting a link and getting a video folder that plays offline with bilingual subtitles, with no manual subtitle work.

## Positioning

One step from a YouTube link to a playable video with bilingual subtitles: download and translation are one job, run entirely on the user's own machine, reusing the YouTube login already in their everyday browser.

## Operating Context

- Runs as a local web server opened in a desktop browser on Windows, macOS or Linux (ADR-0001); not a hosted service.
- Flow: paste a video link, inspect it, pick a video quality and subtitle track, start a job, watch its download and translation stages, open the finished video folder.
- Translation uses the user's own DeepSeek API key; Chinese subtitle tracks skip translation.
- YouTube login comes from the Companion Extension (synced cookies) or a local Firefox profile, configured on the settings page.

## Capabilities and Constraints

- Single videos only; no playlists or channels.
- Jobs persist and their download and translation stages retry independently.
- UI language is Chinese (`zh-CN`); domain terms are defined in `GLOSSARY.md`.
- Every control is a `@ui-sdk/react` component; color comes from overriding ui-sdk's `--ui-*` tokens in one theme file, and styling targets ui-sdk's `data-slot`, `data-variant` and state attributes rather than changing components (ADR-0019).

## Brand Commitments

- The name **BiReel** stays.

## Evidence on Hand

None. It is a personal tool with no users, testimonials or metrics beyond its author; future work must not invent any.

## Product Principles

1. Ready to watch: the output is a video that plays offline with bilingual subtitles, not raw files to assemble.
2. Local and private: everything runs on the user's machine with their own credentials.
3. One link, one job: the happy path is paste, pick, start; settings stay out of the way once configured.
4. Clear progress and recovery: each stage's state and failures are visible and retryable without starting over.
