import { Blob, Face, Font } from 'harfbuzzjs';
import subsetFont from 'subset-font';
import type { VideoOrientation } from '../../shared/types.js';
import { parseSubtitleCues, type BilingualCue } from './pipeline.js';
import { wrapSubtitle } from './subtitleWrapping.js';

export interface SubtitleFontFiles {
  chinese: Buffer;
  source: Buffer;
}

interface RenderAssOptions {
  fonts: SubtitleFontFiles;
  title: string;
  orientation: VideoOrientation;
}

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
  zhMain: AssStyleSpec;
  sourceSub: AssStyleSpec;
}

interface PlateLayout {
  width: number;
  height: number;
  zhLines: readonly string[];
  sourceLines: readonly string[];
}

interface TimedPlate {
  startCentis: number;
  endCentis: number;
  layout: (scale: number) => PlateLayout;
}

interface PlacedPlate {
  plate: PlateLayout & { startCentis: number; endCentis: number };
  offset: number;
  scale: number;
  drawingScale: number;
}

interface AssEmbeddedFont {
  fileName: string;
  data: Uint8Array;
}

const SUBTITLE_FONTS = {
  chinese: {
    family: 'Source Han Sans CN',
    embeddedFileName: 'SourceHanSansCN-Bold_0.otf',
  },
  source: {
    family: 'Source Sans 3 Medium',
    embeddedFileName: 'SourceSans3-Medium_0.otf',
  },
} as const;

const ASS_LAYOUT_PROFILES: Record<VideoOrientation, AssLayoutProfile> = {
  landscape: {
    playResX: 1920,
    playResY: 1080,
    zhMain: {
      fontName: SUBTITLE_FONTS.chinese.family,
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
      fontName: SUBTITLE_FONTS.source.family,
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
    zhMain: {
      fontName: SUBTITLE_FONTS.chinese.family,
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
      fontName: SUBTITLE_FONTS.source.family,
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

const WIN_ASCENT_OFFSET = 74;
const WIN_DESCENT_OFFSET = 76;
const FALLBACK_ADVANCE = 1.1;
const PADDING_X = 12;
const PADDING_Y = 4;
const STACK_GAP = 8;
const UUENCODE_LINE_LENGTH = 80;

const SUBSET_FONT_OPTIONS = {
  targetFormat: 'sfnt',
  keepFeatures: [],
  noHinting: true,
  noLayoutClosure: true,
  dropTables: ['GSUB', 'GPOS', 'GDEF', 'BASE', 'VORG', 'vmtx', 'vhea'],
} as const;

const cachedMeasurers = new WeakMap<Buffer, (text: string) => number>();

function createSubtitleTextMeasurer(data: Buffer): (text: string) => number {
  const existing = cachedMeasurers.get(data);
  if (existing) return existing;
  const face = new Face(new Blob(data));
  const font = new Font(face);
  const table = face.referenceTable('OS/2');
  if (!table || table.byteLength < WIN_DESCENT_OFFSET + 2) {
    throw new Error('字幕字体度量数据无效：OS/2 表缺失或不完整');
  }
  const metrics = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const winAscent = metrics.getUint16(WIN_ASCENT_OFFSET);
  const winDescent = metrics.getUint16(WIN_DESCENT_OFFSET);
  const height = winAscent + winDescent;
  if (height === 0) throw new Error('字幕字体度量数据无效：字体高度为零');
  const measure = (text: string) => {
    let width = 0;
    for (const char of text) {
      const glyph = font.nominalGlyph(char.codePointAt(0) ?? 0);
      width += glyph ? font.glyphHAdvance(glyph) / height : FALLBACK_ADVANCE;
    }
    return width;
  };
  cachedMeasurers.set(data, measure);
  return measure;
}

function fitStack(layouts: readonly ((scale: number) => PlateLayout)[], availableHeight: number) {
  function layoutAt(scale: number) {
    const plates = layouts.map((layout) => layout(scale));
    const height = plates.reduce((sum, item) => sum + item.height + STACK_GAP, -STACK_GAP);
    return { plates, height, scale };
  }
  const full = layoutAt(1);
  if (full.height <= availableHeight) return full;
  let high = 1;
  let low = 0;
  let best = full;
  for (let pass = 0; pass < 14; pass++) {
    const candidate = layoutAt((low + high) / 2);
    if (candidate.height > availableHeight) high = candidate.scale;
    else {
      best = candidate;
      low = candidate.scale;
    }
  }
  return low > 0 ? best : layoutAt(0.001);
}

function positionBackplates(plates: readonly TimedPlate[], availableHeight: number): PlacedPlate[] {
  const transitions = plates
    .flatMap((plate) => [
      { time: plate.startCentis, plate, enter: true },
      { time: plate.endCentis, plate, enter: false },
    ])
    .sort((a, b) => a.time - b.time);
  const active = new Set<TimedPlate>();
  const placed: PlacedPlate[] = [];
  const latest = new Map<TimedPlate, PlacedPlate>();
  let start = 0;
  for (const { time, plate, enter } of transitions) {
    if (time > start && active.size) {
      const stack = fitStack(
        Array.from(active, (cue) => cue.layout),
        availableHeight,
      );
      const drawingScale = Math.min(1, availableHeight / stack.height);
      const scale = stack.scale * drawingScale;
      let offset = 0;
      let index = 0;
      for (const cue of active) {
        const layout = stack.plates[index++];
        if (!layout) continue;
        const last = latest.get(cue);
        if (last && last.offset === offset && last.scale === scale && last.drawingScale === drawingScale) {
          last.plate.endCentis = time;
        } else {
          const item: PlacedPlate = {
            plate: { ...layout, startCentis: start, endCentis: time },
            offset,
            scale,
            drawingScale,
          };
          placed.push(item);
          latest.set(cue, item);
        }
        offset += layout.height + STACK_GAP;
      }
    }
    start = time;
    if (enter && plate.endCentis > time) active.add(plate);
    else {
      active.delete(plate);
      latest.delete(plate);
    }
  }
  return placed;
}

async function subsetSubtitleFonts(
  fonts: SubtitleFontFiles,
  rendered: { chinese: string; source: string },
): Promise<AssEmbeddedFont[]> {
  const tasks = (['chinese', 'source'] as const)
    .filter((slot) => rendered[slot].length > 0)
    .map((slot) =>
      subsetFont(fonts[slot], rendered[slot], SUBSET_FONT_OPTIONS).then((data) => ({
        fileName: SUBTITLE_FONTS[slot].embeddedFileName,
        data,
      })),
    );
  return Promise.all(tasks);
}

function uuencodeAssFont(data: Uint8Array): string[] {
  let encoded = '';
  for (let offset = 0; offset < data.length; offset += 3) {
    const chunk = data.subarray(offset, offset + 3);
    const b0 = chunk[0] ?? 0;
    const b1 = chunk[1] ?? 0;
    const b2 = chunk[2] ?? 0;
    const sextets = [b0 >> 2, ((b0 & 3) << 4) | (b1 >> 4), ((b1 & 15) << 2) | (b2 >> 6), b2 & 63];
    for (const sextet of sextets.slice(0, chunk.length + 1)) {
      encoded += String.fromCharCode(sextet + 33);
    }
  }
  const lines: string[] = [];
  for (let offset = 0; offset < encoded.length; offset += UUENCODE_LINE_LENGTH) {
    lines.push(encoded.slice(offset, offset + UUENCODE_LINE_LENGTH));
  }
  return lines;
}

function formatAssFontsSection(fonts: readonly AssEmbeddedFont[]): string[] {
  if (fonts.length === 0) {
    return [];
  }
  return ['[Fonts]', ...fonts.flatMap((font) => [`fontname: ${font.fileName}`, ...uuencodeAssFont(font.data)]), ''];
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

function replaceAssBraces(text: string): string {
  return text.replace(/\{/g, '\uff5b').replace(/\}/g, '\uff5d');
}

function escapeAssBackslashes(text: string): string {
  return text.replace(/\\/g, '\\\u2060');
}

function sanitizeAssHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim() || 'BiReel Bilingual Subtitle';
}

function formatBackplateDrawing(width: number, height: number): string {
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

function maxLineWidth(lines: readonly string[], measure: (text: string) => number, size: number): number {
  return lines.reduce((max, line) => Math.max(max, measure(line)), 0) * size;
}

function assNumber(value: number): number {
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

export function renderChineseAss(srt: string, options: RenderAssOptions): Promise<string> {
  const cues = parseSubtitleCues(srt, '中文字幕为空或格式无法解析。');
  return renderAss(
    cues.map((cue) => ({ ...cue, translation: cue.text, text: '' })),
    options,
    false,
  );
}

export function renderBilingualAss(cues: readonly BilingualCue[], options: RenderAssOptions): Promise<string> {
  return renderAss(cues, options, true);
}

async function renderAss(
  cues: readonly BilingualCue[],
  options: RenderAssOptions,
  bilingual: boolean,
): Promise<string> {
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
    ...(bilingual ? [formatAssStyle('SourceSub', profile.sourceSub)] : []),
    '',
  ];

  const dialogueLines: string[] = [
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const chineseChunks: string[] = [];
  const sourceChunks: string[] = [];

  const plates: TimedPlate[] = cues.map((cue) => {
    const chinese = replaceAssBraces(cue.translation);
    const source = replaceAssBraces(cue.text);
    function layoutAt(scale: number): PlateLayout {
      const zhSize = assNumber(profile.zhMain.fontSize * scale);
      const sourceSize = assNumber(profile.sourceSub.fontSize * scale);
      const zhLines = wrapSubtitle(chinese, maxTextWidth / zhSize, zhMeasure, 'chinese');
      const sourceLines = bilingual ? wrapSubtitle(source, maxTextWidth / sourceSize, sourceMeasure, 'source') : [];
      const textWidth = Math.max(
        maxLineWidth(zhLines, zhMeasure, zhSize),
        maxLineWidth(sourceLines, sourceMeasure, sourceSize),
      );
      const width = Math.min(maxWidth, Math.ceil(textWidth) + PADDING_X * 2);
      const height = assNumber(PADDING_Y * 2 + zhLines.length * zhSize + sourceLines.length * sourceSize);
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
    const separator = `\\N{\\rSourceSub${resize(profile.sourceSub.fontSize)}}`;
    const plateTags = `\\an7\\pos(${assNumber(x - (width * frameScale) / 2)},${assNumber(y)})${drawingScale}\\bord0\\shad0\\1c&H000000&\\1a&H40&\\p1`;
    const textTags = `\\an8\\pos(${x},${assNumber(y + PADDING_Y * frameScale)})${resize(profile.zhMain.fontSize)}`;
    const escapedZh = zhLines.map(escapeAssBackslashes).join('\\N');
    const escapedSource = sourceLines.map(escapeAssBackslashes).join('\\N');
    dialogueLines.push(
      `Dialogue: 0,${timing}{${plateTags}}${formatBackplateDrawing(width, height)}`,
      `Dialogue: 1,${timing}{${textTags}}${escapedZh}${bilingual ? separator + escapedSource : ''}`,
    );
  }

  const embeddedFonts = await subsetSubtitleFonts(options.fonts, {
    chinese: chineseChunks.join(''),
    source: sourceChunks.join(''),
  });

  return `${[...headerLines, ...formatAssFontsSection(embeddedFonts), ...dialogueLines].join('\n')}\n`;
}
