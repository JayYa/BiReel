import subsetFont from 'subset-font';
import type { BilingualCue } from './pipeline.js';

export interface SubtitleFontFiles {
  chinese: Buffer;
  source: Buffer;
}

export interface AssEmbeddedFont {
  fileName: string;
  data: Uint8Array;
}

const ASS_ESCAPE_GLYPHS = '｛｝⁠ ';
const UUENCODE_LINE_LENGTH = 80;

export async function subsetSubtitleFonts(
  fonts: SubtitleFontFiles,
  cues: readonly BilingualCue[],
): Promise<AssEmbeddedFont[]> {
  const chineseText = cues.map((cue) => cue.translation).join('') + ASS_ESCAPE_GLYPHS;
  const sourceText = cues.map((cue) => cue.text).join('') + ASS_ESCAPE_GLYPHS;
  const [chinese, source] = await Promise.all([
    subsetFont(fonts.chinese, chineseText, { targetFormat: 'sfnt' }),
    subsetFont(fonts.source, sourceText, { targetFormat: 'sfnt' }),
  ]);
  return [
    { fileName: 'SourceHanSansCN-Medium_0.otf', data: chinese },
    { fileName: 'SourceSans3-Medium_0.otf', data: source },
  ];
}

function uuencodeAssFont(data: Uint8Array): string[] {
  let encoded = '';
  for (let offset = 0; offset < data.length; offset += 3) {
    const chunk = data.subarray(offset, offset + 3);
    const b0 = chunk[0] ?? 0;
    const b1 = chunk[1] ?? 0;
    const b2 = chunk[2] ?? 0;
    const sextets = [b0 >> 2, ((b0 & 3) << 4) | (b1 >> 4), ((b1 & 15) << 2) | (b2 >> 6), b2 & 63];
    for (const sextet of sextets.slice(0, chunk.length + 1)) {
      encoded += String.fromCharCode(sextet + 33);
    }
  }
  const lines: string[] = [];
  for (let offset = 0; offset < encoded.length; offset += UUENCODE_LINE_LENGTH) {
    lines.push(encoded.slice(offset, offset + UUENCODE_LINE_LENGTH));
  }
  return lines;
}

export function formatAssFontsSection(fonts: readonly AssEmbeddedFont[]): string[] {
  if (fonts.length === 0) {
    return [];
  }
  return ['[Fonts]', ...fonts.flatMap((font) => [`fontname: ${font.fileName}`, ...uuencodeAssFont(font.data)]), ''];
}
