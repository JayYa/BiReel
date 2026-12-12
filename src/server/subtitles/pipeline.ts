import type { SubtitleOrigin } from '../../shared/types.js';
export {
  escapeAssText,
  formatAssTimestamp,
  renderBilingualAss,
  type RenderBilingualAssOptions,
} from './assRenderer.js';

export interface SubtitleCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface BilingualCue extends SubtitleCue {
  translation: string;
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
const SENTENCE_END_RE = /[.!?。！？…]["'”’」』)\]]*$/;
const CLAUSE_END_RE = /[,;，；]["'”’」』)\]]*$/;
const MAX_ROLLING_GAP_MS = 1500;
const MAX_MERGE_GAP_MS = 600;
const MAX_MERGED_DURATION_MS = 7000;
const MAX_TAIL_MERGE_DURATION_MS = 9000;
const MAX_MERGED_CHARS_LATIN = 100;
const MAX_MERGED_CHARS_CJK = 45;
const SOFT_CLAUSE_BREAK_CHARS_LATIN = 55;
const SOFT_CLAUSE_BREAK_CHARS_CJK = 24;
const SHORT_TAIL_CHARS_LATIN = 18;
const SHORT_TAIL_CHARS_CJK = 8;
const MIN_CUE_DURATION_MS = 100;

const COMMON_ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'vs',
  'etc',
  'st',
  'no',
  'fig',
  'inc',
  'ltd',
  'co',
  'e.g',
  'i.e',
  'u.s',
  'u.k',
]);

function isLikelyAbbreviation(textBeforeDot: string): boolean {
  const tokenMatch = textBeforeDot.match(/([A-Za-z](?:\.[A-Za-z])*|[A-Za-z]+)$/);
  if (!tokenMatch) {
    return false;
  }
  const token = tokenMatch[1] ?? '';
  if (token.length === 1 && token === token.toUpperCase()) {
    return true;
  }
  return COMMON_ABBREVIATIONS.has(token.toLowerCase());
}

function splitTextAtSentenceBoundaries(text: string): string[] {
  const parts: string[] = [];
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '。' && ch !== '！' && ch !== '？') {
      continue;
    }

    const isCjkPunct = ch === '。' || ch === '！' || ch === '？';
    let end = i + 1;
    while (
      end < text.length &&
      (text[end] === '.' ||
        text[end] === '!' ||
        text[end] === '?' ||
        text[end] === '。' ||
        text[end] === '！' ||
        text[end] === '？')
    ) {
      end += 1;
    }
    while (end < text.length && `"'”’」』)]`.includes(text[end] ?? '')) {
      end += 1;
    }

    if (end >= text.length) {
      break;
    }

    if (!isCjkPunct) {
      if (!/\s/.test(text[end] ?? '')) {
        i = end - 1;
        continue;
      }
      if (ch === '.' && isLikelyAbbreviation(text.slice(start, i))) {
        i = end - 1;
        continue;
      }
    }

    const nextNonSpace = text.slice(end).search(/\S/);
    if (nextNonSpace === -1) {
      break;
    }

    const piece = text.slice(start, end).trim();
    if (piece) {
      parts.push(piece);
    }
    start = end + nextNonSpace;
    i = start - 1;
  }

  const remainder = text.slice(start).trim();
  if (remainder) {
    parts.push(remainder);
  }
  return parts.length > 0 ? parts : [text];
}

function splitCueAtSentenceBoundaries(cue: {
  startMs: number;
  endMs: number;
  text: string;
}): Array<{ startMs: number; endMs: number; text: string }> {
  const parts = splitTextAtSentenceBoundaries(cue.text);
  if (parts.length <= 1) {
    return [cue];
  }

  const duration = cue.endMs - cue.startMs;
  if (duration < parts.length * MIN_CUE_DURATION_MS) {
    return [cue];
  }

  const weights = parts.map((part) => Math.max(1, part.replace(/\s+/g, '').length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  const result: Array<{ startMs: number; endMs: number; text: string }> = [];
  let cursorMs = cue.startMs;
  let consumedWeight = 0;

  for (let idx = 0; idx < parts.length; idx += 1) {
    const part = parts[idx] ?? '';
    const weight = weights[idx] ?? 1;
    consumedWeight += weight;
    const remainingParts = parts.length - idx - 1;
    const maxAllowedEnd = cue.endMs - remainingParts * MIN_CUE_DURATION_MS;
    const rawEnd =
      idx === parts.length - 1 ? cue.endMs : Math.round(cue.startMs + (duration * consumedWeight) / totalWeight);
    const partEndMs = Math.min(maxAllowedEnd, Math.max(cursorMs + MIN_CUE_DURATION_MS, rawEnd));

    result.push({
      startMs: cursorMs,
      endMs: partEndMs,
      text: part,
    });
    cursorMs = partEndMs;
  }

  return result;
}

function parseTimestampToMs(rawTimestamp: string): number | null {
  const trimmed = rawTimestamp.trim();
  const match = trimmed.match(/^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{1,3})$/);
  if (!match) {
    return null;
  }
  const [, rawHours = '0', rawMinutes = '0', rawSeconds = '0', rawMillis = '0'] = match;
  const hours = Number.parseInt(rawHours, 10);
  const minutes = Number.parseInt(rawMinutes, 10);
  const seconds = Number.parseInt(rawSeconds, 10);
  const millis = Number.parseInt(rawMillis.padEnd(3, '0'), 10);
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

function decodeSubtitleEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function cleanCueTextLine(line: string): string {
  const withoutTags = line
    .replace(/<\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}>/g, '')
    .replace(/<\d{2}:\d{2}[.,]\d{1,3}>/g, '')
    .replace(/<\/?(?:c|b|i|u|v|lang|ruby|rt)(?:\.[^>]*)?(?:\s[^>]*)?>/gi, '');
  return decodeSubtitleEntities(withoutTags).trim();
}

export class NoUsableCueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoUsableCueError';
  }
}

export function parseSubtitleCues(
  rawContent: string,
  emptyErrorMessage = '字幕文件内容为空或格式无法解析，无法进入翻译流程。',
): SubtitleCue[] {
  const normalizedInput = rawContent.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalizedInput.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);

    const [firstLine] = lines;
    if (firstLine === undefined) {
      continue;
    }

    const firstTrimmed = firstLine.trim();
    if (
      firstTrimmed.startsWith('WEBVTT') ||
      firstTrimmed.startsWith('NOTE') ||
      firstTrimmed.startsWith('STYLE') ||
      firstTrimmed.startsWith('REGION')
    ) {
      continue;
    }

    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    const timingLine = lines[timingIndex]?.trim();
    if (timingLine === undefined) {
      continue;
    }

    const timingMatch = timingLine.match(
      /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})\s+-->\s+((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})(?:\s.*)?$/,
    );
    const [, startText, endText] = timingMatch ?? [];
    if (startText === undefined || endText === undefined) {
      continue;
    }

    const startMs = parseTimestampToMs(startText);
    const endMs = parseTimestampToMs(endText);
    if (startMs === null || endMs === null) {
      continue;
    }

    const textLines = lines
      .slice(timingIndex + 1)
      .map(cleanCueTextLine)
      .filter((line) => line.length > 0);

    if (textLines.length === 0) {
      continue;
    }

    cues.push({
      index: cues.length + 1,
      startMs,
      endMs: Math.max(startMs, endMs),
      text: textLines.join('\n'),
    });
  }

  if (cues.length === 0) {
    throw new NoUsableCueError(emptyErrorMessage);
  }

  return cues;
}

function normalizeForCompare(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function joinSubtitleFragments(left: string, right: string): string {
  const a = left.trim();
  const b = right.trim();
  if (!a) return b;
  if (!b) return a;
  const lastChar = a.charAt(a.length - 1);
  const firstChar = b.charAt(0);
  if (CJK_CHAR_RE.test(lastChar) && CJK_CHAR_RE.test(firstChar)) {
    return `${a}${b}`;
  }
  return `${a} ${b}`;
}

function isPredominantlyCjk(text: string): boolean {
  let cjkCount = 0;
  let nonSpaceCount = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    nonSpaceCount += 1;
    if (CJK_CHAR_RE.test(ch)) {
      cjkCount += 1;
    }
  }
  return nonSpaceCount > 0 && cjkCount / nonSpaceCount >= 0.4;
}

function stripLeadingRollingLines(currentLines: string[], previousRawLines: string[]): string[] {
  if (currentLines.length === 0 || previousRawLines.length === 0) {
    return currentLines;
  }

  const normPrev = previousRawLines.map(normalizeForCompare);
  const normCurr = currentLines.map(normalizeForCompare);

  const maxOverlap = Math.min(normPrev.length, normCurr.length);
  for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
    let matches = true;
    for (let k = 0; k < overlap; k += 1) {
      if (normPrev[normPrev.length - overlap + k] !== normCurr[k]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return currentLines.slice(overlap);
    }
  }

  return currentLines;
}

interface WorkingAutoCue {
  startMs: number;
  endMs: number;
  text: string;
  lastRawLines: string[];
}

export function preprocessSubtitleCues(cues: readonly SubtitleCue[], origin: SubtitleOrigin): SubtitleCue[] {
  if (cues.length === 0) {
    return [];
  }

  if (origin === 'manual') {
    return cues.map((cue, idx) => ({
      index: idx + 1,
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.text,
    }));
  }

  const sorted = cues
    .map((cue, order) => ({ cue, order }))
    .sort((a, b) => a.cue.startMs - b.cue.startMs || a.order - b.order)
    .map((entry) => entry.cue);

  const deduped: WorkingAutoCue[] = [];

  for (const cue of sorted) {
    const rawLines = cue.text
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line.length > 0);

    if (rawLines.length === 0) {
      continue;
    }

    const prev = deduped[deduped.length - 1];
    if (prev && cue.startMs - prev.endMs <= MAX_ROLLING_GAP_MS) {
      const remainingLines = stripLeadingRollingLines(rawLines, prev.lastRawLines);

      if (remainingLines.length === 0) {
        if (cue.startMs - prev.endMs <= 300 && cue.endMs - prev.startMs <= MAX_MERGED_DURATION_MS) {
          prev.endMs = Math.max(prev.endMs, cue.endMs);
        }
        prev.lastRawLines = rawLines;
        continue;
      }

      const currText = remainingLines.reduce(joinSubtitleFragments);
      const normCurr = normalizeForCompare(currText);
      const normPrev = normalizeForCompare(prev.text);

      if (normCurr === normPrev && cue.startMs - prev.endMs <= 500) {
        if (cue.endMs - prev.startMs <= MAX_MERGED_DURATION_MS) {
          prev.endMs = Math.max(prev.endMs, cue.endMs);
        }
        prev.lastRawLines = rawLines;
        continue;
      }

      const isPrefixGrowth =
        normCurr.length > normPrev.length &&
        (normCurr.startsWith(`${normPrev} `) || (isPredominantlyCjk(currText) && normCurr.startsWith(normPrev)));

      if (isPrefixGrowth && cue.startMs <= prev.endMs + 300 && cue.endMs - prev.startMs <= MAX_MERGED_DURATION_MS) {
        prev.text = currText;
        prev.endMs = Math.max(prev.endMs, cue.endMs);
        prev.lastRawLines = rawLines;
        continue;
      }

      if (
        cue.startMs <= prev.endMs + 300 &&
        (normPrev.endsWith(` ${normCurr}`) || (isPredominantlyCjk(prev.text) && normPrev.endsWith(normCurr)))
      ) {
        prev.lastRawLines = rawLines;
        continue;
      }

      deduped.push({
        startMs: cue.startMs,
        endMs: Math.max(cue.endMs, cue.startMs + MIN_CUE_DURATION_MS),
        text: currText,
        lastRawLines: rawLines,
      });
    } else {
      const currText = rawLines.reduce(joinSubtitleFragments);
      deduped.push({
        startMs: cue.startMs,
        endMs: Math.max(cue.endMs, cue.startMs + MIN_CUE_DURATION_MS),
        text: currText,
        lastRawLines: rawLines,
      });
    }
  }

  const nonOverlapping: Array<{ startMs: number; endMs: number; text: string }> = deduped.map((item) => ({
    startMs: Math.max(0, item.startMs),
    endMs: Math.max(item.endMs, Math.max(0, item.startMs) + MIN_CUE_DURATION_MS),
    text: item.text,
  }));

  let previous: (typeof nonOverlapping)[number] | undefined;
  for (const curr of nonOverlapping) {
    const prev = previous;
    previous = curr;
    if (!prev) {
      continue;
    }
    if (curr.startMs < prev.endMs) {
      if (curr.startMs > prev.startMs) {
        prev.endMs = curr.startMs;
      } else {
        curr.startMs = prev.endMs;
      }
    }
    if (curr.endMs <= curr.startMs) {
      curr.endMs = curr.startMs + MIN_CUE_DURATION_MS;
    }
  }

  const sentenceSplit = nonOverlapping.flatMap(splitCueAtSentenceBoundaries);

  const merged: Array<{ startMs: number; endMs: number; text: string }> = [];
  for (const curr of sentenceSplit) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...curr });
      continue;
    }

    const gapMs = curr.startMs - prev.endMs;
    const mergedDurationMs = curr.endMs - prev.startMs;
    const candidateText = joinSubtitleFragments(prev.text, curr.text);
    const isCjk = isPredominantlyCjk(candidateText);
    const maxChars = isCjk ? MAX_MERGED_CHARS_CJK : MAX_MERGED_CHARS_LATIN;
    const softClauseChars = isCjk ? SOFT_CLAUSE_BREAK_CHARS_CJK : SOFT_CLAUSE_BREAK_CHARS_LATIN;
    const shortTailChars = isCjk ? SHORT_TAIL_CHARS_CJK : SHORT_TAIL_CHARS_LATIN;

    const prevTrimmed = prev.text.trim();
    const currTrimmed = curr.text.trim();
    const currEndsSentence = SENTENCE_END_RE.test(currTrimmed);
    const isShortClosingTail = currEndsSentence && currTrimmed.length <= shortTailChars;
    const stopAtClauseBoundary =
      CLAUSE_END_RE.test(prevTrimmed) && prevTrimmed.length >= softClauseChars && !currEndsSentence;

    const maxAllowedDuration = isShortClosingTail ? MAX_TAIL_MERGE_DURATION_MS : MAX_MERGED_DURATION_MS;
    const maxAllowedChars = isShortClosingTail ? maxChars + shortTailChars : maxChars;

    const shouldMerge =
      gapMs <= MAX_MERGE_GAP_MS &&
      !SENTENCE_END_RE.test(prevTrimmed) &&
      !stopAtClauseBoundary &&
      mergedDurationMs <= maxAllowedDuration &&
      candidateText.length <= maxAllowedChars;

    if (shouldMerge) {
      prev.text = candidateText;
      prev.endMs = curr.endMs;
    } else {
      merged.push({ ...curr });
    }
  }

  return merged.map((cue, idx) => ({
    index: idx + 1,
    startMs: cue.startMs,
    endMs: cue.endMs,
    text: cue.text,
  }));
}

function formatSrtTimestampFromMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const millis = clamped % 1000;
  const totalSeconds = Math.floor(clamped / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export type NormalizedSubtitle = { kind: 'srt'; srt: string } | { kind: 'no_usable_cue' };

export function normalizeSubtitleToSrt(rawContent: string): NormalizedSubtitle {
  let cues: SubtitleCue[];
  try {
    cues = parseSubtitleCues(rawContent);
  } catch (err) {
    if (err instanceof NoUsableCueError) {
      return { kind: 'no_usable_cue' };
    }
    throw err;
  }
  return { kind: 'srt', srt: renderSrt(cues) };
}

function renderSrt(cues: SubtitleCue[]): string {
  return `${cues
    .map(
      (cue) =>
        `${cue.index}\n${formatSrtTimestampFromMs(cue.startMs)} --> ${formatSrtTimestampFromMs(cue.endMs)}\n${cue.text}`,
    )
    .join('\n\n')}\n`;
}
