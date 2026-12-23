# On-demand Export Stage for Upload-Ready Video and Hardsubs

Exporting an **Exported Video** is modeled as an optional, user-triggered fourth **Stage** (`queued_export` / `exporting` / `export_failed`) on an existing `completed` **Job**, running in its own serial queue so CPU-heavy encoding never blocks download or translation. Because the downloaded video and soft subtitles are already intact when export starts, cancelling an in-flight export removes only the temporary output file and restores the **Job** to `completed` rather than `cancelled`; re-running download or translation clears `output.exportVideoPath` and deletes any stale `<baseFileName>.export.mp4`.

The **Exported Video** coexists in the **Video Folder** root as `<baseFileName>.export.mp4` using a distinct stem from `<baseFileName>` so local media players do not auto-load `<baseFileName>.ass` or `.srt` on top of burned-in subtitles. When burning a **Chinese Subtitle** (`.srt`), BiReel generates a throwaway single-language ASS via the existing **Bilingual Subtitle** renderer (embedded font, `Subtitle Backplate`, orientation canvas) and deletes it afterward so the original `.srt` remains untouched. Encoding uses a single built-in upload preset (MP4 `+faststart`, H.264 High, `yuv420p`, BT.709 SDR, 2-second GOP, software `libx264` CRF 18 `medium`, audio stream-copied when already AAC or transcoded to AAC-LC 48 kHz 320 kbps) with no UI encoding knobs; when a **Job** has no subtitle, compatible H.264 `yuv420p` video streams are copied losslessly instead of re-encoded.

## Considered Options

- **Automatic export during download**: Rejected because most downloads are for local soft-sub playback; re-encoding every video by default would make downloads slow and CPU-bound.
- **Hardware encoders (NVENC / QSV / AMF / VideoToolbox) by default**: Rejected for v1 due to driver-dependent rate-control and filter-graph compatibility differences; software `libx264` gives predictable quality and simpler verification.
- **Replacing the original video in place**: Rejected because keeping the clean source video and soft subtitles lets the user watch locally, re-translate, or re-export without re-downloading.
- **Burning `.srt` directly with ffmpeg's default subtitle style**: Rejected because system fonts and default margins vary across machines and would not match BiReel's **Bilingual Subtitle** appearance.
