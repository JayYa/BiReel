import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SubtitleTrack } from '../../src/shared/types.js';
import {
  createVideoFolders,
  type VideoFolder,
  type VideoFolders,
} from '../../src/server/videoFolder/index.js';
import { systemClock, type Clock } from '../../src/server/clock.js';
import { createFakeHostPlatform } from './fakeHostPlatform.js';

const tempRoots: string[] = [];

export async function removeTempRoots(): Promise<void> {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
}

export async function makeDownloadDir(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-video-folder-'));
  tempRoots.push(root);
  return root;
}

export function makeVideoFolders(clock = systemClock): VideoFolders {
  return createVideoFolders({
    clock,
    host: createFakeHostPlatform(process.platform === 'win32' ? 'win32' : 'linux'),
    dataDir: path.join(os.tmpdir(), 'bireel-video-folder-data'),
  });
}

export const ZH_TRACK: SubtitleTrack = {
  id: 'manual:zh-Hans',
  languageCode: 'zh-Hans',
  languageName: '中文（简体）',
  origin: 'manual',
  isChinese: true,
};

export const EN_TRACK: SubtitleTrack = {
  id: 'manual:en',
  languageCode: 'en',
  languageName: '英语',
  origin: 'manual',
  isChinese: false,
};

export interface Fixture {
  videos: VideoFolders;
  folder: VideoFolder;
  dir: string;
  base: string;
  file(name: string): string;
  write(name: string, content?: string): Promise<void>;
  listing(): Promise<string[]>;
}

export async function makeFixture(clock: Clock = systemClock): Promise<Fixture> {
  const downloadDir = await makeDownloadDir();
  const videos = makeVideoFolders(clock);
  const location = videos.locate(downloadDir, { title: 'Demo Video', videoId: 'abc12345678' });
  const file = (name: string) => path.join(location.videoFolder, name);
  return {
    videos,
    folder: videos.at({ ...location, sourceSubtitlePath: null }),
    dir: location.videoFolder,
    base: location.baseFileName,
    file,
    async write(name, content = name) {
      await fs.mkdir(path.dirname(file(name)), { recursive: true });
      await fs.writeFile(file(name), content, 'utf8');
    },
    async listing() {
      const entries = await fs.readdir(location.videoFolder, { recursive: true });
      return entries.map((entry) => entry.split(path.sep).join('/')).sort();
    },
  };
}

export function writingInto(
  files: Record<string, string>,
): (target: { outputDir: string; baseFileName: string }) => Promise<'downloaded'> {
  return async ({ outputDir }) => {
    for (const [name, content] of Object.entries(files)) {
      await fs.writeFile(path.join(outputDir, name), content, 'utf8');
    }
    return 'downloaded';
  };
}
