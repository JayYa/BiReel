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
    if (line === '' || /^\[[^\]]+\]$/.test(line)) {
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

interface SfntTableRecord {
  tag: string;
  offset: number;
}

function sfntTables(font: Buffer): SfntTableRecord[] {
  const numTables = font.readUInt16BE(4);
  const tables: SfntTableRecord[] = [];
  for (let table = 0; table < numTables; table += 1) {
    const record = 12 + table * 16;
    tables.push({
      tag: font.toString('latin1', record, record + 4),
      offset: font.readUInt32BE(record + 8),
    });
  }
  return tables;
}

export function fontTableTags(font: Buffer): string[] {
  return sfntTables(font).map((table) => table.tag);
}

function cmapSubtableHasCodePoint(font: Buffer, subtable: number, codePoint: number): boolean {
  const format = font.readUInt16BE(subtable);
  if (format === 4 && codePoint <= 0xffff) {
    const segCount = font.readUInt16BE(subtable + 6) / 2;
    const endCodes = subtable + 14;
    const startCodes = endCodes + segCount * 2 + 2;
    for (let seg = 0; seg < segCount; seg += 1) {
      const start = font.readUInt16BE(startCodes + seg * 2);
      const end = font.readUInt16BE(endCodes + seg * 2);
      if (codePoint >= start && codePoint <= end && start !== 0xffff) {
        return true;
      }
    }
    return false;
  }
  if (format === 12) {
    const numGroups = font.readUInt32BE(subtable + 12);
    for (let group = 0; group < numGroups; group += 1) {
      const entry = subtable + 16 + group * 12;
      const start = font.readUInt32BE(entry);
      const end = font.readUInt32BE(entry + 4);
      if (codePoint >= start && codePoint <= end) {
        return true;
      }
    }
  }
  return false;
}

export function fontHasCodePoint(font: Buffer, codePoint: number): boolean {
  const cmap = sfntTables(font).find((table) => table.tag === 'cmap');
  if (!cmap) {
    return false;
  }
  const numSubtables = font.readUInt16BE(cmap.offset + 2);
  for (let idx = 0; idx < numSubtables; idx += 1) {
    const record = cmap.offset + 4 + idx * 8;
    const platformId = font.readUInt16BE(record);
    if (platformId !== 0 && platformId !== 3) {
      continue;
    }
    const subtableOffset = cmap.offset + font.readUInt32BE(record + 4);
    if (cmapSubtableHasCodePoint(font, subtableOffset, codePoint)) {
      return true;
    }
  }
  return false;
}

export function fontFamilyName(font: Buffer): string {
  const nameRecord = sfntTables(font).find((table) => table.tag === 'name');
  if (nameRecord) {
    const nameTable = nameRecord.offset;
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
