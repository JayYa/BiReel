import subsetFont from 'subset-font';

export interface SubtitleFontFiles {
  chinese: Buffer;
  source: Buffer;
}

export interface SubtitleRenderedTexts {
  chinese: string;
  source: string;
}

export interface AssEmbeddedFont {
  fileName: string;
  data: Uint8Array;
}

const UUENCODE_LINE_LENGTH = 80;

const SUBSET_FONT_OPTIONS = {
  targetFormat: 'sfnt',
  keepFeatures: [],
  noHinting: true,
  noLayoutClosure: true,
  dropTables: ['GSUB', 'GPOS', 'GDEF', 'BASE', 'VORG', 'vmtx', 'vhea'],
} as const;

export async function subsetSubtitleFonts(
  fonts: SubtitleFontFiles,
  rendered: SubtitleRenderedTexts,
): Promise<AssEmbeddedFont[]> {
  const tasks: Array<Promise<AssEmbeddedFont>> = [];
  if (rendered.chinese.length > 0) {
    tasks.push(
      subsetFont(fonts.chinese, rendered.chinese, SUBSET_FONT_OPTIONS).then((data) => ({
        fileName: 'SourceHanSansCN-Medium_0.otf',
        data,
      })),
    );
  }
  if (rendered.source.length > 0) {
    tasks.push(
      subsetFont(fonts.source, rendered.source, SUBSET_FONT_OPTIONS).then((data) => ({
        fileName: 'SourceSans3-Medium_0.otf',
        data,
      })),
    );
  }
  return Promise.all(tasks);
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
