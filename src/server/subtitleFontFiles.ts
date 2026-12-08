import fs from 'node:fs/promises';
import path from 'node:path';
import type { SubtitleFontFiles } from './subtitles/index.js';

const CHINESE_FONT_FILE = 'SourceHanSansCN-Medium.otf';
const SOURCE_FONT_FILE = 'SourceSans3-Medium.otf';

export function resolveSubtitleFontDir(): string {
  return path.resolve(import.meta.dirname, '../../assets/fonts');
}

async function readFontFile(fontDir: string, fileName: string): Promise<Buffer> {
  const filePath = path.join(fontDir, fileName);
  try {
    return await fs.readFile(filePath);
  } catch (err) {
    throw new Error(`读取字幕字体失败：${filePath}`, { cause: err });
  }
}

async function readBothFonts(fontDir: string): Promise<SubtitleFontFiles> {
  const [chinese, source] = await Promise.allSettled([
    readFontFile(fontDir, CHINESE_FONT_FILE),
    readFontFile(fontDir, SOURCE_FONT_FILE),
  ]);
  if (chinese.status === 'rejected') throw chinese.reason;
  if (source.status === 'rejected') throw source.reason;
  return { chinese: chinese.value, source: source.value };
}

export function createSubtitleFontLoader(fontDir = resolveSubtitleFontDir()): () => Promise<SubtitleFontFiles> {
  let loading: Promise<SubtitleFontFiles> | null = null;
  return () => {
    loading ??= readBothFonts(fontDir).catch((err: unknown) => {
      loading = null;
      throw err;
    });
    return loading;
  };
}
