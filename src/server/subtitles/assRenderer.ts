import type { VideoOrientation } from '../../shared/types.js';
import { breakChineseLines } from './chineseLineBreaks.js';
import { formatAssFontsSection, type AssEmbeddedFont } from './fontEmbedding.js';
import type { BilingualCue } from './pipeline.js';

export interface PrepareBilingualAssOptions {
  title: string;
  orientation: VideoOrientation;
}

export interface PreparedBilingualAss {
  headerLines: readonly string[];
  dialogueLines: readonly string[];
  chineseRenderedText: string;
  sourceRenderedText: string;
}

function formatAssTimestamp(ms: number): string {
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

function escapeAssLines(rawText: string): string[] {
  return rawText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\{/g, '｛').replace(/\}/g, '｝').replace(/\\/g, '\\\u2060'));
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

const ASS_NON_BREAKING_SPACE = '\u00a0';

export function prepareBilingualAss(
  cues: readonly BilingualCue[],
  options: PrepareBilingualAssOptions,
): PreparedBilingualAss {
  const title = sanitizeAssHeaderValue(options.title);
  const profile = ASS_LAYOUT_PROFILES[options.orientation];
  const chineseLineEms = lineWidthInEms(profile, profile.zhMain);

  const headerLines: string[] = [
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
  ];

  const dialogueLines: string[] = [
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const chineseChunks: string[] = [];
  const sourceChunks: string[] = [];

  for (const cue of cues) {
    const start = formatAssTimestamp(cue.startMs);
    const end = formatAssTimestamp(cue.endMs);
    const zhLines = escapeAssLines(breakChineseLines(cue.translation, chineseLineEms));
    const sourceLines = escapeAssLines(cue.text);
    chineseChunks.push(...zhLines);
    sourceChunks.push(...sourceLines);
    const dialogueText = `{${SOFT_EDGE}}${zhLines.join('\\N')}${bilingualSeparator(profile)}${sourceLines.join('\\N')}`;
    dialogueLines.push(`Dialogue: 0,${start},${end},ZhMain,,0,0,0,,${dialogueText}`);
  }

  if (cues.length > 0) {
    chineseChunks.push(ASS_NON_BREAKING_SPACE);
  }

  return {
    headerLines,
    dialogueLines,
    chineseRenderedText: chineseChunks.join(''),
    sourceRenderedText: sourceChunks.join(''),
  };
}

export function renderBilingualAss(prepared: PreparedBilingualAss, embeddedFonts: readonly AssEmbeddedFont[]): string {
  return `${[...prepared.headerLines, ...formatAssFontsSection(embeddedFonts), ...prepared.dialogueLines].join('\n')}\n`;
}
