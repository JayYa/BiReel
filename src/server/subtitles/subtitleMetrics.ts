import { Blob, Face, Font } from 'harfbuzzjs';

const cached = new WeakMap<Buffer, (text: string) => number>();

export function measureSubtitleText(data: Buffer) {
  const existing = cached.get(data);
  if (existing) return existing;
  const face = new Face(new Blob(data));
  const font = new Font(face);
  const table = face.referenceTable('OS/2');
  if (!table) throw new Error('Missing subtitle font metrics');
  const metrics = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const winAscent = metrics.getUint16(74);
  const winDescent = metrics.getUint16(76);
  const height = winAscent + winDescent;
  const measure = (text: string) => {
    let width = 0;
    for (const char of text) {
      if (char === '\u2060') continue;
      const glyph = font.nominalGlyph(char.codePointAt(0) ?? 0);
      width += glyph ? font.glyphHAdvance(glyph) / height : 1.1;
    }
    return width;
  };
  cached.set(data, measure);
  return measure;
}
