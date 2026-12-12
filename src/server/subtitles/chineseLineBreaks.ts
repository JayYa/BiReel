interface LineUnit {
  text: string;
  width: number;
  spaceBefore: boolean;
}

const NARROW_GLYPH_EMS = 0.6;
const SPACE_EMS = 0.3;

const SENTENCE_BREAK_PENALTY = 0;
const CLAUSE_BREAK_PENALTY = 4;
const OPENING_BREAK_PENALTY = 6;
const SPACE_BREAK_PENALTY = 140;
const WORD_BREAK_PENALTY = 160;
const TRAILING_FUNCTION_WORD_EXTRA_PENALTY = 60;
const LEADING_PARTICLE_EXTRA_PENALTY = 80;

const CLOSING_PUNCTUATION = new Set(Array.from('，。、；：？！）》」』〉】”’…—,.;:?!)]%'));
const OPENING_PUNCTUATION = new Set(Array.from('（《「『〈【“‘(['));
const TRAILING_CLOSERS = new Set(Array.from('”’」』）】"\')'));
const SENTENCE_END_PUNCTUATION = new Set(Array.from('。！？…!?.'));
const CLAUSE_BREAK_PUNCTUATION = new Set(Array.from('，、；：—,;:'));
const LEADING_PARTICLES = new Set(Array.from('的地得了着过吗呢吧啊呀嘛哦喔么们'));
const TRAILING_FUNCTION_WORDS = new Set(Array.from('不没很最更太都就也还只再又把被给让对向从在这那每某一第'));

const ZH_WORD_SEGMENTER = new Intl.Segmenter('zh-CN', { granularity: 'word' });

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

function textWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    width += glyphWidth(char);
  }
  return width;
}

function effectiveBreakChar(text: string): string {
  const chars = Array.from(text);
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i] ?? '';
    if (!TRAILING_CLOSERS.has(ch)) {
      return ch;
    }
  }
  return chars.at(-1) ?? '';
}

function lastCharOf(text: string): string {
  return Array.from(text).at(-1) ?? '';
}

function firstCharOf(text: string): string {
  return Array.from(text)[0] ?? '';
}

function isPureClosingPunctuation(segment: string): boolean {
  for (const char of segment) {
    if (!CLOSING_PUNCTUATION.has(char)) {
      return false;
    }
  }
  return segment.length > 0;
}

function isPureNarrowNonOpening(segment: string): boolean {
  for (const char of segment) {
    if (isWideGlyph(char) || OPENING_PUNCTUATION.has(char)) {
      return false;
    }
  }
  return segment.length > 0;
}

function splitIntoUnits(text: string): LineUnit[] {
  const units: LineUnit[] = [];
  let pendingSpace = false;
  let attachNext = false;
  let titleDepth = 0;

  for (const { segment } of ZH_WORD_SEGMENTER.segment(text)) {
    if (/^\s+$/.test(segment)) {
      pendingSpace = units.length > 0;
      continue;
    }

    const previous = units.at(-1);
    const prevLastChar = previous ? lastCharOf(previous.text) : '';

    const joinsInsideTitle = previous !== undefined && titleDepth > 0;
    const joinsWithoutSpace =
      previous !== undefined &&
      !pendingSpace &&
      (attachNext ||
        isPureClosingPunctuation(segment) ||
        (isPureNarrowNonOpening(segment) && !isWideGlyph(prevLastChar) && !OPENING_PUNCTUATION.has(prevLastChar)));

    if (previous && (joinsInsideTitle || joinsWithoutSpace)) {
      if (pendingSpace) {
        previous.text += ` ${segment}`;
        previous.width += SPACE_EMS + textWidth(segment);
      } else {
        previous.text += segment;
        previous.width += textWidth(segment);
      }
    } else {
      units.push({ text: segment, width: textWidth(segment), spaceBefore: pendingSpace });
    }

    pendingSpace = false;
    for (const char of segment) {
      if (char === '《') titleDepth += 1;
      else if (char === '》') titleDepth = Math.max(0, titleDepth - 1);
    }
    const segLastChar = lastCharOf(segment);
    attachNext = OPENING_PUNCTUATION.has(segLastChar) || titleDepth > 0;
  }

  return units;
}

function trailingStrippablePunctWidth(text: string): number {
  const match = text.match(TRAILING_STRIP_PUNCT_RE);
  if (!match || match[0].length >= text.length) {
    return 0;
  }
  return textWidth(match[0]);
}

function lineWidth(units: readonly LineUnit[], start: number, end: number): number {
  let width = 0;
  for (let index = start; index < end; index += 1) {
    const unit = units[index];
    if (unit) {
      width += unit.width + (index > start && unit.spaceBefore ? SPACE_EMS : 0);
    }
  }
  const lastUnit = units[end - 1];
  if (lastUnit) {
    width -= trailingStrippablePunctWidth(lastUnit.text);
  }
  return Math.max(0, width);
}

function breakPenalty(units: readonly LineUnit[], end: number): number {
  const next = units[end];
  if (next === undefined) {
    return 0;
  }
  const prev = units[end - 1];
  const prevText = prev?.text ?? '';
  const breakChar = effectiveBreakChar(prevText);

  if (SENTENCE_END_PUNCTUATION.has(breakChar)) {
    return SENTENCE_BREAK_PENALTY;
  }
  if (CLAUSE_BREAK_PUNCTUATION.has(breakChar)) {
    return CLAUSE_BREAK_PENALTY;
  }
  if (OPENING_PUNCTUATION.has(firstCharOf(next.text))) {
    return OPENING_BREAK_PENALTY;
  }

  let penalty = next.spaceBefore ? SPACE_BREAK_PENALTY : WORD_BREAK_PENALTY;
  if (LEADING_PARTICLES.has(firstCharOf(next.text))) {
    penalty += LEADING_PARTICLE_EXTRA_PENALTY;
  }
  if (TRAILING_FUNCTION_WORDS.has(prevText)) {
    penalty += TRAILING_FUNCTION_WORD_EXTRA_PENALTY;
  }
  return penalty;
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
        const penalty = breakPenalty(units, end);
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

const TRAILING_STRIP_PUNCT_RE = /[，。、；：,;:]+$/;

function addCjkLatinSpacing(text: string): string {
  return text
    .replace(/([\u3400-\u9fff\uf900-\ufaff])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9%])([\u3400-\u9fff\uf900-\ufaff])/g, '$1 $2');
}

function stripTrailingLinePunctuation(line: string): string {
  const stripped = line.replace(TRAILING_STRIP_PUNCT_RE, '').trimEnd();
  return stripped.length > 0 ? stripped : line;
}

export function breakChineseLines(text: string, maxEms: number): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .flatMap((paragraph) => breakParagraph(addCjkLatinSpacing(paragraph), maxEms))
    .map(stripTrailingLinePunctuation)
    .join('\n');
}
