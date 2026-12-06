interface LineUnit {
  text: string;
  width: number;
  spaceBefore: boolean;
}

const NARROW_GLYPH_EMS = 0.6;
const SPACE_EMS = 0.3;
const WEAK_BREAK_PENALTY = 9;
const CLOSING_PUNCTUATION = new Set(Array.from('，。、；：？！）》」』〉】”’…—,.;:?!)]%'));
const OPENING_PUNCTUATION = new Set(Array.from('（《「『〈【“‘(['));
const BREAK_AFTER_PUNCTUATION = new Set(Array.from('，。、；：？！,.;:?!'));

function isWideGlyph(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0x20000 && code <= 0x3ffff) ||
    (code >= 0x2014 && code <= 0x201d) ||
    code === 0x2026
  );
}

function glyphWidth(char: string): number {
  return isWideGlyph(char) ? 1 : NARROW_GLYPH_EMS;
}

function splitIntoUnits(text: string): LineUnit[] {
  const units: LineUnit[] = [];
  let pendingSpace = false;
  let attachNext = false;
  let titleDepth = 0;
  for (const char of text) {
    if (/\s/.test(char)) {
      pendingSpace = units.length > 0;
      continue;
    }
    const previous = units.at(-1);
    const joinsPrevious =
      previous !== undefined &&
      !pendingSpace &&
      (attachNext ||
        CLOSING_PUNCTUATION.has(char) ||
        (!isWideGlyph(char) && !OPENING_PUNCTUATION.has(char) && !isWideGlyph(Array.from(previous.text).at(-1) ?? '')));
    if (previous && joinsPrevious) {
      previous.text += char;
      previous.width += glyphWidth(char);
    } else {
      units.push({ text: char, width: glyphWidth(char), spaceBefore: pendingSpace });
    }
    pendingSpace = false;
    titleDepth += char === '《' ? 1 : char === '》' ? -1 : 0;
    attachNext = OPENING_PUNCTUATION.has(char) || titleDepth > 0;
  }
  return units;
}

function lineWidth(units: readonly LineUnit[], start: number, end: number): number {
  let width = 0;
  for (let index = start; index < end; index += 1) {
    const unit = units[index];
    if (unit) {
      width += unit.width + (index > start && unit.spaceBefore ? SPACE_EMS : 0);
    }
  }
  return width;
}

function isStrongBreak(units: readonly LineUnit[], end: number): boolean {
  const next = units[end];
  const lastChar = Array.from(units[end - 1]?.text ?? '').at(-1) ?? '';
  return (
    next === undefined ||
    next.spaceBefore ||
    BREAK_AFTER_PUNCTUATION.has(lastChar) ||
    OPENING_PUNCTUATION.has(Array.from(next.text)[0] ?? '')
  );
}

function bestBreaks(units: readonly LineUnit[], lineCount: number, maxEms: number): number[] | null {
  const target = lineWidth(units, 0, units.length) / lineCount;
  const size = units.length;
  const costs: number[][] = Array.from({ length: lineCount + 1 }, () => Array<number>(size + 1).fill(Infinity));
  const choices: number[][] = Array.from({ length: lineCount + 1 }, () => Array<number>(size + 1).fill(-1));
  const firstRow = costs[0];
  if (firstRow) {
    firstRow[0] = 0;
  }
  for (let line = 1; line <= lineCount; line += 1) {
    for (let end = 1; end <= size; end += 1) {
      for (let start = 0; start < end; start += 1) {
        const before = costs[line - 1]?.[start] ?? Infinity;
        const width = lineWidth(units, start, end);
        if (before === Infinity || (width > maxEms && end - start > 1)) {
          continue;
        }
        const penalty = isStrongBreak(units, end) ? 0 : WEAK_BREAK_PENALTY;
        const cost = before + (width - target) ** 2 + penalty;
        const row = costs[line];
        if (row && cost < (row[end] ?? Infinity)) {
          row[end] = cost;
          const choiceRow = choices[line];
          if (choiceRow) {
            choiceRow[end] = start;
          }
        }
      }
    }
  }
  if ((costs[lineCount]?.[size] ?? Infinity) === Infinity) {
    return null;
  }
  const breaks: number[] = [];
  let end = size;
  for (let line = lineCount; line > 0; line -= 1) {
    breaks.unshift(end);
    end = choices[line]?.[end] ?? 0;
  }
  return breaks;
}

function joinUnits(units: readonly LineUnit[], start: number, end: number): string {
  return units
    .slice(start, end)
    .map((unit, offset) => (offset > 0 && unit.spaceBefore ? ` ${unit.text}` : unit.text))
    .join('');
}

function breakParagraph(paragraph: string, maxEms: number): string[] {
  const units = splitIntoUnits(paragraph);
  if (units.length === 0 || lineWidth(units, 0, units.length) <= maxEms) {
    return [paragraph];
  }
  for (let lineCount = 2; lineCount <= units.length; lineCount += 1) {
    const breaks = bestBreaks(units, lineCount, maxEms);
    if (breaks) {
      return breaks.map((end, index) => joinUnits(units, index === 0 ? 0 : (breaks[index - 1] ?? 0), end));
    }
  }
  return [paragraph];
}

export function breakChineseLines(text: string, maxEms: number): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .flatMap((paragraph) => breakParagraph(paragraph, maxEms))
    .join('\n');
}
