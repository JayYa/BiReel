import type { SubtitleOrigin, VideoOrientation } from '../../shared/types.js';
import { breakChineseLines } from './chineseLineBreaks.js';
import { formatAssFontsSection, type AssEmbeddedFont } from './fontEmbedding.js';

export interface SubtitleCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface BilingualCue extends SubtitleCue {
  translation: string;
}

export interface RenderBilingualAssOptions {
  title: string;
  orientation: VideoOrientation;
  embeddedFonts: readonly AssEmbeddedFont[];
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
const SENTENCE_END_RE = /[.!?。！？…]$/;
const MAX_ROLLING_GAP_MS = 1500;
const MAX_MERGE_GAP_MS = 600;
const MAX_MERGED_DURATION_MS = 7000;
const MAX_MERGED_CHARS_LATIN = 100;
const MAX_MERGED_CHARS_CJK = 45;
const MIN_CUE_DURATION_MS = 100;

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

  const merged: Array<{ startMs: number; endMs: number; text: string }> = [];
  for (const curr of nonOverlapping) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...curr });
      continue;
    }

    const gapMs = curr.startMs - prev.endMs;
    const mergedDurationMs = curr.endMs - prev.startMs;
    const candidateText = joinSubtitleFragments(prev.text, curr.text);
    const maxChars = isPredominantlyCjk(candidateText) ? MAX_MERGED_CHARS_CJK : MAX_MERGED_CHARS_LATIN;

    const shouldMerge =
      gapMs <= MAX_MERGE_GAP_MS &&
      !SENTENCE_END_RE.test(prev.text.trim()) &&
      mergedDurationMs <= MAX_MERGED_DURATION_MS &&
      candidateText.length <= maxChars;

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

export function formatAssTimestamp(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalCentis = Math.round(clamped / 10);
  const centis = totalCentis % 100;
  const totalSeconds = Math.floor(totalCentis / 100);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

export function escapeAssText(rawText: string): string {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  return normalized
    .split('\n')
    .map((line) => line.replace(/\{/g, '｛').replace(/\}/g, '｝').replace(/\\/g, '\\\u2060'))
    .join('\\N');
}

function sanitizeAssHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim() || 'BiReel Bilingual Subtitle';
}

const SUBTITLE_FONT_FAMILIES = {
  chinese: 'Source Han Sans CN Medium',
  source: 'Source Sans 3 Medium',
} as const;

interface AssStyleSpec {
  fontName: string;
  fontSize: number;
  primaryColour: string;
  spacing: number;
  outline: number;
  shadow: number;
  marginLR: number;
  marginV: number;
}

interface AssLayoutProfile {
  playResX: number;
  playResY: number;
  separatorFontSize: number;
  zhMain: AssStyleSpec;
  sourceSub: AssStyleSpec;
}

const ASS_LAYOUT_PROFILES: Record<VideoOrientation, AssLayoutProfile> = {
  landscape: {
    playResX: 1920,
    playResY: 1080,
    separatorFontSize: 14,
    zhMain: {
      fontName: SUBTITLE_FONT_FAMILIES.chinese,
      fontSize: 66,
      primaryColour: '&H00FFFFFF',
      spacing: 0,
      outline: 2.6,
      shadow: 1.5,
      marginLR: 120,
      marginV: 56,
    },
    sourceSub: {
      fontName: SUBTITLE_FONT_FAMILIES.source,
      fontSize: 46,
      primaryColour: '&H00EBEBEB',
      spacing: 0.5,
      outline: 1.7,
      shadow: 1.2,
      marginLR: 120,
      marginV: 56,
    },
  },
  portrait: {
    playResX: 1080,
    playResY: 1920,
    separatorFontSize: 18,
    zhMain: {
      fontName: SUBTITLE_FONT_FAMILIES.chinese,
      fontSize: 72,
      primaryColour: '&H00FFFFFF',
      spacing: 0,
      outline: 2.8,
      shadow: 1.5,
      marginLR: 72,
      marginV: 300,
    },
    sourceSub: {
      fontName: SUBTITLE_FONT_FAMILIES.source,
      fontSize: 48,
      primaryColour: '&H00EBEBEB',
      spacing: 0.5,
      outline: 1.7,
      shadow: 1.2,
      marginLR: 72,
      marginV: 300,
    },
  },
};

const SOFT_EDGE = '\\blur0.5';
function bilingualSeparator(profile: AssLayoutProfile): string {
  return `\\N{\\fs${profile.separatorFontSize}}\\h\\N{\\rSourceSub${SOFT_EDGE}}`;
}

function lineWidthInEms(profile: AssLayoutProfile, spec: AssStyleSpec): number {
  return (profile.playResX - 2 * spec.marginLR) / spec.fontSize;
}

function formatAssStyle(name: string, spec: AssStyleSpec): string {
  return [
    `Style: ${name}`,
    spec.fontName,
    spec.fontSize,
    spec.primaryColour,
    '&H000000FF',
    '&H00000000',
    '&H8C000000',
    0,
    '0,0,0,100,100',
    spec.spacing,
    '0,1',
    spec.outline,
    spec.shadow,
    2,
    spec.marginLR,
    spec.marginLR,
    spec.marginV,
    1,
  ].join(',');
}

export function renderBilingualAss(cues: readonly BilingualCue[], options: RenderBilingualAssOptions): string {
  const title = sanitizeAssHeaderValue(options.title);
  const profile = ASS_LAYOUT_PROFILES[options.orientation];
  const chineseLineEms = lineWidthInEms(profile, profile.zhMain);

  const lines: string[] = [
    '[Script Info]',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    `PlayResX: ${profile.playResX}`,
    `PlayResY: ${profile.playResY}`,
    `LayoutResX: ${profile.playResX}`,
    `LayoutResY: ${profile.playResY}`,
    'Collisions: Normal',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    formatAssStyle('ZhMain', profile.zhMain),
    formatAssStyle('SourceSub', profile.sourceSub),
    '',
    ...formatAssFontsSection(options.embeddedFonts),
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  for (const cue of cues) {
    const start = formatAssTimestamp(cue.startMs);
    const end = formatAssTimestamp(cue.endMs);
    const zhText = escapeAssText(breakChineseLines(cue.translation, chineseLineEms));
    const sourceText = escapeAssText(cue.text);
    const dialogueText = `{${SOFT_EDGE}}${zhText}${bilingualSeparator(profile)}${sourceText}`;
    lines.push(`Dialogue: 0,${start},${end},ZhMain,,0,0,0,,${dialogueText}`);
  }

  return `${lines.join('\n')}\n`;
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
