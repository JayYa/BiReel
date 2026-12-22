import { positionBackplates } from './backplateLayout.js';
import type { VideoOrientation } from '../../shared/types.js';
import { createSubtitleTextMeasurer } from './subtitleMetrics.js';
import type { SubtitleFontFiles } from './fontEmbedding.js';
import { wrapSubtitle } from './subtitleWrapping.js';
import { formatAssFontsSection, type AssEmbeddedFont } from './fontEmbedding.js';
import type { BilingualCue } from './pipeline.js';

export interface PrepareBilingualAssOptions {
  fonts: SubtitleFontFiles;
  title: string;
  orientation: VideoOrientation;
}

export interface PreparedBilingualAss {
  headerLines: readonly string[];
  dialogueLines: readonly string[];
  chineseRenderedText: string;
  sourceRenderedText: string;
}

function formatAssTimestamp(totalCentis: number): string {
  const centis = totalCentis % 100;
  const totalSeconds = Math.floor(totalCentis / 100);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\{/g, '\uff5b').replace(/\}/g, '\uff5d').replace(/\\/g, '\\\u2060');
}

function sanitizeAssHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim() || 'BiReel Bilingual Subtitle';
}

const SUBTITLE_FONT_FAMILIES = {
  chinese: 'Source Han Sans CN',
  source: 'Source Sans 3 Medium',
} as const;

interface AssStyleSpec {
  fontName: string;
  bold: boolean;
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
    separatorFontSize: 10,
    zhMain: {
      fontName: SUBTITLE_FONT_FAMILIES.chinese,
      bold: true,
      fontSize: 66,
      primaryColour: '&H00FFFFFF',
      spacing: 0,
      outline: 1.5,
      shadow: 0,
      marginLR: 120,
      marginV: 56,
    },
    sourceSub: {
      fontName: SUBTITLE_FONT_FAMILIES.source,
      bold: false,
      fontSize: 46,
      primaryColour: '&H00F0F0F0',
      spacing: 0,
      outline: 1,
      shadow: 0,
      marginLR: 120,
      marginV: 56,
    },
  },
  portrait: {
    playResX: 1080,
    playResY: 1920,
    separatorFontSize: 10,
    zhMain: {
      fontName: SUBTITLE_FONT_FAMILIES.chinese,
      bold: true,
      fontSize: 72,
      primaryColour: '&H00FFFFFF',
      spacing: 0,
      outline: 1.5,
      shadow: 0,
      marginLR: 72,
      marginV: 300,
    },
    sourceSub: {
      fontName: SUBTITLE_FONT_FAMILIES.source,
      bold: false,
      fontSize: 48,
      primaryColour: '&H00F0F0F0',
      spacing: 0,
      outline: 1,
      shadow: 0,
      marginLR: 72,
      marginV: 300,
    },
  },
};

const PADDING_X = 28;
const PADDING_Y = 16;
function formatBackplateDrawing(width: number, height: number) {
  const radius = 16;
  const control = Math.round(radius * 0.552285);
  const inset = radius - control;
  const right = width - radius;
  const bottom = assNumber(height - radius);
  return [
    `m ${radius} 0 l ${right} 0 b ${right + control} 0 ${width} ${inset} ${width} ${radius}`,
    `l ${width} ${bottom} b ${width} ${assNumber(bottom + control)} ${right + control} ${height} ${right} ${height}`,
    `l ${radius} ${height} b ${inset} ${height} 0 ${assNumber(bottom + control)} 0 ${bottom}`,
    `l 0 ${radius} b 0 ${inset} ${inset} 0 ${radius} 0`,
  ].join(' ');
}

function maxLineWidth(lines: readonly string[], measure: (text: string) => number, size: number) {
  return lines.reduce((max, line) => Math.max(max, measure(line)), 0) * size;
}

function assNumber(value: number) {
  return Number(value.toFixed(3));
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
    spec.bold ? -1 : 0,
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
  const zhMeasure = createSubtitleTextMeasurer(options.fonts.chinese);
  const sourceMeasure = createSubtitleTextMeasurer(options.fonts.source);
  const maxWidth = profile.playResX * 0.9;
  const maxTextWidth = maxWidth - 2 * PADDING_X;

  const headerLines: string[] = [
    '[Script Info]',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    'WrapStyle: 2',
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

  const plates = cues.map((cue) => {
    const chinese = escapeAssText(cue.translation);
    const source = escapeAssText(cue.text);
    function layoutAt(scale: number) {
      const zhSize = assNumber(profile.zhMain.fontSize * scale);
      const sourceSize = assNumber(profile.sourceSub.fontSize * scale);
      const zhLines = wrapSubtitle(chinese, maxTextWidth / zhSize, zhMeasure, 'chinese');
      const sourceLines = wrapSubtitle(source, maxTextWidth / sourceSize, sourceMeasure, 'source');
      const textWidth = Math.max(
        maxLineWidth(zhLines, zhMeasure, zhSize),
        maxLineWidth(sourceLines, sourceMeasure, sourceSize),
      );
      const width = Math.min(maxWidth, Math.ceil(textWidth) + PADDING_X * 2);
      const height = assNumber(
        PADDING_Y * 2 + zhLines.length * zhSize + sourceLines.length * sourceSize + profile.separatorFontSize,
      );
      return { width, height, zhLines, sourceLines };
    }
    const full = layoutAt(1);
    return {
      startCentis: Math.max(0, Math.round(cue.startMs / 10)),
      endCentis: Math.max(0, Math.round(cue.endMs / 10)),
      layout: (scale: number) => (scale === 1 ? full : layoutAt(scale)),
    };
  });
  const bottom = profile.playResY - profile.zhMain.marginV;
  const x = profile.playResX / 2;
  for (const { plate, offset, scale, drawingScale: frameScale } of positionBackplates(plates, bottom)) {
    const { zhLines, sourceLines, width, height } = plate;
    chineseChunks.push(...zhLines);
    sourceChunks.push(...sourceLines);
    const y = Math.max(0, bottom - (offset + height) * frameScale);
    const timing = `${formatAssTimestamp(plate.startCentis)},${formatAssTimestamp(plate.endCentis)},ZhMain,,0,0,0,,`;
    const resize = (size: number) => (scale === 1 ? '' : `\\fs${assNumber(size * scale)}`);
    const drawingScale =
      frameScale === 1 ? '' : `\\fscx${assNumber(frameScale * 100)}\\fscy${assNumber(frameScale * 100)}`;
    const separator = `\\N{\\fs${assNumber(profile.separatorFontSize * frameScale)}}\\h\\N{\\rSourceSub${resize(profile.sourceSub.fontSize)}}`;
    const plateTags = `\\an7\\pos(${assNumber(x - (width * frameScale) / 2)},${assNumber(y)})${drawingScale}\\bord0\\shad0\\1c&H000000&\\1a&H40&\\p1`;
    const textTags = `\\an8\\pos(${x},${assNumber(y + PADDING_Y * frameScale)})${resize(profile.zhMain.fontSize)}`;
    dialogueLines.push(
      `Dialogue: 0,${timing}{${plateTags}}${formatBackplateDrawing(width, height)}`,
      `Dialogue: 1,${timing}{${textTags}}${zhLines.join('\\N')}${separator}${sourceLines.join('\\N')}`,
    );
  }

  if (chineseChunks.length > 0) {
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
