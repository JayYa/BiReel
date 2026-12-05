# Bilingual Subtitles embed subsets of bundled OFL fonts

The **Bilingual Subtitle** names its fonts in the ASS styles, so its look used to depend on whatever fonts the player's machine had: a missing font fell back to the system default, changing glyph widths, line breaks and weight. BiReel now bundles Source Han Sans CN Medium (Chinese line) and Source Sans 3 Medium (source line) in `assets/fonts/`, both under the SIL Open Font License 1.1 (license texts sit next to the fonts). When rendering, the subtitles module subsets each font to the characters the subtitle uses (`subset-font`) and embeds them in the ASS `[Fonts]` section. libass, which mpv, VLC and ffmpeg use, loads them without any font being installed.

The subtitles module still does not touch `fs` (ADR-0016). `src/server/subtitleFontFiles.ts` reads the font files once, on the first translation, and the translation stage passes the bytes into `buildBilingualSubtitle`. A missing font file fails the translation with the file path, not a silently different look.

Subsets keep the file small: a few KB for a short clip and a few hundred KB for a long video, against 8 MB for the full Chinese font. Source-language characters that Source Sans 3 lacks, such as Japanese or Korean, still fall back to the player's system fonts.
