interface LineUnit {
  text: string;
  width: number;
  spaceBefore: boolean;
}

type Measure = (text: string) => number;
const SENTENCE_BREAK_PENALTY = 0;
const CLAUSE_BREAK_PENALTY = 4;
const OPENING_BREAK_PENALTY = 6;
const SPACE_BREAK_PENALTY = 140;
const WORD_BREAK_PENALTY = 160;
const TRAILING_FUNCTION_WORD_EXTRA_PENALTY = 60;
const LEADING_PARTICLE_EXTRA_PENALTY = 80;

const CLOSING_PUNCTUATION = new Set('，。、；：？！）》」』〉】”’…—,.;:?!)]%');
const OPENING_PUNCTUATION = new Set('（《「『〈【“‘([');
const TRAILING_CLOSERS = new Set('”’」』）】"\')');
const SENTENCE_END_PUNCTUATION = new Set('。！？…!?.');
const CLAUSE_BREAK_PUNCTUATION = new Set('，、；：—,;:');
const LEADING_PARTICLES = new Set('的地得了着过吗呢吧啊呀嘛哦喔么们');
const TRAILING_FUNCTION_WORDS = new Set('不没很最更太都就也还只再又把被给让对向从在这那每某一第');

const SOURCE_WORD_SEGMENTER = new Intl.Segmenter('und', { granularity: 'word' });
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

function splitIntoUnits(text: string, textWidth: Measure, segmenter: Intl.Segmenter): LineUnit[] {
  const units: LineUnit[] = [];
  let pendingSpace = false;
  let attachNext = false;
  let titleDepth = 0;

  for (const { segment } of segmenter.segment(text)) {
    if (/^\s+$/.test(segment)) {
      pendingSpace = units.length > 0;
      continue;
    }

    const previous = units.at(-1);
    const prevLastChar = previous ? lastCharOf(previous.text) : '';

    const joinsInsideTitle = previous !== undefined && titleDepth > 0;
    const joinsClosingPunctuation = previous !== undefined && isPureClosingPunctuation(segment);
    const joinsWithoutSpace =
      previous !== undefined &&
      !pendingSpace &&
      (attachNext ||
        (/^[([]$/.test(segment) && /[\w)\]]/.test(prevLastChar)) ||
        (isPureNarrowNonOpening(segment) && !isWideGlyph(prevLastChar) && !OPENING_PUNCTUATION.has(prevLastChar)));

    if (previous && (joinsInsideTitle || joinsClosingPunctuation || joinsWithoutSpace)) {
      if (pendingSpace) {
        previous.text += ` ${segment}`;
        previous.width += textWidth(' ' + segment);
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

function breakPenalty(units: readonly LineUnit[], end: number, chinese: boolean): number {
  const next = units[end];
  if (next === undefined) {
    return 0;
  }
  const prev = units[end - 1];
  const prevText = prev?.text ?? '';
  const breakChar = effectiveBreakChar(prevText);

  if (/[/_?&=#\\-]$/.test(prevText)) return CLAUSE_BREAK_PENALTY;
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
  if (chinese && LEADING_PARTICLES.has(firstCharOf(next.text))) {
    penalty += LEADING_PARTICLE_EXTRA_PENALTY;
  }
  if (chinese && TRAILING_FUNCTION_WORDS.has(prevText)) {
    penalty += TRAILING_FUNCTION_WORD_EXTRA_PENALTY;
  }
  return penalty;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function splitOversize(unit: LineUnit, limit: number, measure: Measure): LineUnit[] {
  if (unit.width <= limit) return [unit];
  const pieces: LineUnit[] = [];
  function append(text: string) {
    const previous = pieces.at(-1);
    if (previous && isPureClosingPunctuation(text)) {
      previous.text += text;
      previous.width += measure(text);
      return;
    }
    pieces.push({ text, width: measure(text), spaceBefore: !pieces.length && unit.spaceBefore });
  }
  for (const part of unit.text.split(/(?<=[/._?&=#:;,\\-])/u)) {
    if (measure(part) <= limit) {
      append(part);
      continue;
    }
    for (const { segment } of graphemes.segment(part)) {
      append(segment);
    }
  }
  return pieces;
}

function bestBreaks(units: readonly LineUnit[], limit: number, measure: Measure, chinese: boolean) {
  const counts = [0];
  const costs = [0];
  const previous: number[] = [];
  const space = measure(' ');
  for (let end = 1; end <= units.length; end++) {
    let width = 0;
    let bestCount = Infinity;
    let bestCost = Infinity;
    const penalty = breakPenalty(units, end, chinese);
    for (let start = end - 1; start >= 0; start--) {
      const unit = units[start];
      if (!unit) continue;
      width += unit.width;
      if (width > limit && start < end - 1) break;
      const count = (counts[start] ?? Infinity) + 1;
      const cost = (costs[start] ?? Infinity) + width ** 2 + penalty;
      if (count < bestCount || (count === bestCount && cost < bestCost)) {
        previous[end] = start;
        bestCount = count;
        bestCost = cost;
      }
      if (unit.spaceBefore) width += space;
    }
    counts.push(bestCount);
    costs.push(bestCost);
  }
  const lines: string[] = [];
  for (let end = units.length; end > 0;) {
    const start = previous[end] ?? 0;
    lines.push(joinUnits(units, start, end));
    end = start;
  }
  return lines.reverse();
}

function joinUnits(units: readonly LineUnit[], start: number, end: number): string {
  return units
    .slice(start, end)
    .map((unit, offset) => (offset > 0 && unit.spaceBefore ? ` ${unit.text}` : unit.text))
    .join('');
}

function breakParagraph(paragraph: string, limit: number, measure: Measure, chinese: boolean) {
  if (measure(paragraph) <= limit) return [paragraph];
  const units = splitIntoUnits(paragraph, measure, chinese ? ZH_WORD_SEGMENTER : SOURCE_WORD_SEGMENTER).flatMap(
    (unit) => splitOversize(unit, limit, measure),
  );
  return bestBreaks(units, limit, measure, chinese);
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

export function wrapSubtitle(text: string, limit: number, measure: Measure, language: 'chinese' | 'source'): string[] {
  const chinese = language === 'chinese';
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .flatMap((paragraph) => {
      const lines = breakParagraph(
        chinese ? stripTrailingLinePunctuation(addCjkLatinSpacing(paragraph)) : paragraph,
        limit,
        measure,
        chinese,
      );
      return chinese ? lines.map(stripTrailingLinePunctuation) : lines;
    });
}
