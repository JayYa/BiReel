import { Blob, Face, Font } from 'harfbuzzjs';

const WIN_ASCENT_OFFSET = 74;
const WIN_DESCENT_OFFSET = 76;
const FALLBACK_ADVANCE = 1.1;
const cached = new WeakMap<Buffer, (text: string) => number>();

export function createSubtitleTextMeasurer(data: Buffer) {
  const existing = cached.get(data);
  if (existing) return existing;
  const face = new Face(new Blob(data));
  const font = new Font(face);
  const table = face.referenceTable('OS/2');
  if (!table || table.byteLength < WIN_DESCENT_OFFSET + 2) throw new Error('字幕字体度量数据无效：OS/2 表缺失或不完整');
  const metrics = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const winAscent = metrics.getUint16(WIN_ASCENT_OFFSET);
  const winDescent = metrics.getUint16(WIN_DESCENT_OFFSET);
  const height = winAscent + winDescent;
  if (height === 0) throw new Error('字幕字体度量数据无效：字体高度为零');
  const measure = (text: string) => {
    let width = 0;
    for (const char of text) {
      if (char === '\u2060') continue;
      const glyph = font.nominalGlyph(char.codePointAt(0) ?? 0);
      width += glyph ? font.glyphHAdvance(glyph) / height : FALLBACK_ADVANCE;
    }
    return width;
  };
  cached.set(data, measure);
  return measure;
}
