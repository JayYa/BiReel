export interface DecodedAssFont {
  fileName: string;
  data: Buffer;
}

function uudecode(encoded: string): Buffer {
  const bytes: number[] = [];
  for (let offset = 0; offset < encoded.length; offset += 4) {
    const sextets = Array.from(encoded.slice(offset, offset + 4), (ch) => ch.charCodeAt(0) - 33);
    const [s0 = 0, s1 = 0, s2 = 0, s3 = 0] = sextets;
    const decoded = [(s0 << 2) | (s1 >> 4), ((s1 & 15) << 4) | (s2 >> 2), ((s2 & 3) << 6) | s3];
    bytes.push(...decoded.slice(0, sextets.length - 1));
  }
  return Buffer.from(bytes);
}

export function assFontsSection(ass: string): DecodedAssFont[] {
  const lines = ass.split('\n');
  const start = lines.indexOf('[Fonts]');
  if (start < 0) {
    return [];
  }
  const fonts: Array<{ fileName: string; encoded: string }> = [];
  for (const line of lines.slice(start + 1)) {
    if (line === '' || line.startsWith('[')) {
      break;
    }
    if (line.startsWith('fontname: ')) {
      fonts.push({ fileName: line.slice('fontname: '.length), encoded: '' });
      continue;
    }
    const current = fonts.at(-1);
    if (!current) {
      throw new Error(`font data before any fontname: ${line}`);
    }
    current.encoded += line;
  }
  return fonts.map((font) => ({ fileName: font.fileName, data: uudecode(font.encoded) }));
}

export function fontTableTags(font: Buffer): string[] {
  const numTables = font.readUInt16BE(4);
  const tags: string[] = [];
  for (let table = 0; table < numTables; table += 1) {
    const record = 12 + table * 16;
    tags.push(font.toString('latin1', record, record + 4));
  }
  return tags;
}

export function fontFamilyName(font: Buffer): string {
  const numTables = font.readUInt16BE(4);
  for (let table = 0; table < numTables; table += 1) {
    const record = 12 + table * 16;
    if (font.toString('latin1', record, record + 4) !== 'name') {
      continue;
    }
    const nameTable = font.readUInt32BE(record + 8);
    const count = font.readUInt16BE(nameTable + 2);
    const strings = nameTable + font.readUInt16BE(nameTable + 4);
    for (let idx = 0; idx < count; idx += 1) {
      const entry = nameTable + 6 + idx * 12;
      const [platformId, , languageId, nameId, length, offset] = [0, 2, 4, 6, 8, 10].map((field) =>
        font.readUInt16BE(entry + field),
      );
      if (platformId === 3 && languageId === 0x409 && nameId === 1 && length !== undefined && offset !== undefined) {
        return Buffer.from(font.subarray(strings + offset, strings + offset + length))
          .swap16()
          .toString('utf16le');
      }
    }
  }
  throw new Error('font has no Windows English family name');
}
