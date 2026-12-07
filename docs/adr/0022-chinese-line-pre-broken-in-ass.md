# The Bilingual Subtitle breaks its Chinese line itself

libass, which mpv, VLC and ffmpeg use, wraps a line only at spaces unless it was built with libunibreak, and most builds aren't. A Chinese translation has no spaces, so a long one stayed on one line and ran off both edges of the video, which is worst on the narrow portrait canvas. Space-separated source lines wrap on their own in libass, so BiReel only pre-breaks the Chinese line.

So the subtitles module breaks the Chinese line into `\N`-separated lines before rendering the ASS. It estimates each line's width in ems (CJK glyphs one em, Latin glyphs 0.6 em) against the style's canvas width minus its side margins. It uses the fewest lines that fit and balances their widths. It prefers to break after punctuation or at a space, never splits a Latin word, never starts a line with closing punctuation or ends one with opening punctuation, and keeps a 《book title》 whole.

The width is an estimate, not a measurement with the font: a line full of wide Latin capitals can still come out slightly wider than planned.
