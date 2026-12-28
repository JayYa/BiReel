import { failFsCallFor } from '../helpers/fsFailure.js';
import { it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createVideoFolders } from '../../src/server/videoFolder/index.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { required } from '../helpers/narrow.js';

async function setup(onTestFinished: (fn: () => Promise<void>) => void) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-export-'));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const folders = createVideoFolders({ host: createFakeHostPlatform('linux'), dataDir: root });
  const location = folders.locate(root, { title: 'Movie', videoId: 'id' });
  const folder = folders.at({ ...location, sourceSubtitlePath: null }, 'id');
  const dir = location.videoFolder;
  await fs.mkdir(dir);
  const source = path.join(dir, 'Movie.mp4');
  const target = path.join(dir, 'Movie.export.mp4');
  const srt = path.join(dir, 'Movie.srt');
  const outside = path.join(root, 'outside.mp4');
  await fs.writeFile(source, 'source');
  await fs.writeFile(outside, 'outside');
  const request = { sourceVideoPath: source, subtitle: null, signal: new AbortController().signal };
  return { folders, location, folder, dir, source, target, srt, outside, request };
}
it('accepts only nonempty inputs directly inside the Video Folder', async ({ onTestFinished }) => {
  const { folder, source, srt, outside, target } = await setup(onTestFinished);
  await fs.writeFile(srt, '');
  expect(await folder.checkExportInputs(source, srt)).toEqual({ sourceOnDisk: true, subtitleOnDisk: false });
  await fs.writeFile(srt, 'text');
  expect(await folder.checkExportInputs(outside, srt)).toEqual({ sourceOnDisk: false, subtitleOnDisk: true });
  await fs.writeFile(target, 'old');
  expect(await folder.checkExportInputs(target, outside)).toEqual({ sourceOnDisk: false, subtitleOnDisk: false });
});

it('keeps the previous Exported Video until encoding succeeds and cleans orphaned files', async ({
  onTestFinished,
}) => {
  const { folder, dir, target, request } = await setup(onTestFinished);
  await fs.writeFile(target, 'old');
  for (const ext of ['mp4', 'ass']) await fs.writeFile(path.join(dir, '.' + randomUUID() + '.tmp.' + ext), 'orphan');
  await fs.writeFile(path.join(dir, 'keep.tmp.ass'), 'mine');
  const result = await folder.publishExport(request, async ({ tempVideoPath, assPath }) => {
    expect(assPath).toBeNull();
    await fs.writeFile(tempVideoPath, 'new');
    expect(await fs.readFile(target, 'utf8')).toBe('old');
  });
  expect(result).toBe(target);
  expect(await fs.readFile(target, 'utf8')).toBe('new');
  expect((await fs.readdir(dir)).sort()).toEqual(['Movie.export.mp4', 'Movie.mp4', 'keep.tmp.ass']);
});

it('removes temporary Chinese ASS and partial MP4 on cancellation and preserves the originals', async ({
  onTestFinished,
}) => {
  const { folder, dir, target, srt, request } = await setup(onTestFinished);
  await fs.writeFile(srt, 'Chinese');
  await fs.writeFile(target, 'old');
  const controller = new AbortController();
  const subtitle = {
    kind: 'chinese',
    path: srt,
    renderAss: async (text: string) => 'ASS ' + text,
  } as const;
  let rendered = '';
  await expect(
    folder.publishExport({ ...request, signal: controller.signal, subtitle }, async ({ tempVideoPath, assPath }) => {
      rendered = await fs.readFile(required(assPath), 'utf8');
      await fs.writeFile(tempVideoPath, 'partial');
      controller.abort();
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(rendered).toBe('ASS Chinese');
  expect(await fs.readFile(target, 'utf8')).toBe('old');
  expect(await fs.readFile(srt, 'utf8')).toBe('Chinese');
  expect((await fs.readdir(dir)).sort()).toEqual(['Movie.export.mp4', 'Movie.mp4', 'Movie.srt']);
});

it('rejects outside inputs, the export target and a replaced Video Folder before encoding', async ({
  onTestFinished,
}) => {
  const { folders, location, folder, dir, source, target, outside, request } = await setup(onTestFinished);
  await fs.writeFile(target, 'old');
  const unexpected = async () => {
    throw Error('unexpected encode');
  };
  for (const sourceVideoPath of [outside, target]) {
    await expect(folder.publishExport({ ...request, sourceVideoPath }, unexpected)).rejects.toMatchObject({
      code: 'UNSAFE_VIDEO_FOLDER_PATH',
    });
  }
  await expect(
    folder.publishExport({ ...request, subtitle: { kind: 'bilingual', path: outside } }, unexpected),
  ).rejects.toMatchObject({ code: 'UNSAFE_VIDEO_FOLDER_PATH' });
  await expect(
    folders.at({ ...location, sourceSubtitlePath: null }, 'wrong').removeExportedVideo(),
  ).rejects.toMatchObject({ code: 'UNSAFE_VIDEO_FOLDER_PATH' });
  await expect(
    folder.publishExport(
      { ...request, subtitle: { kind: 'chinese', path: outside, renderAss: unexpected } },
      unexpected,
    ),
  ).rejects.toMatchObject({ code: 'UNSAFE_VIDEO_FOLDER_PATH' });
  const chinese = path.join(dir, 'Movie.srt');
  await fs.writeFile(chinese, 'Chinese');
  await fs.rename(dir, dir + '-moved');

  await fs.symlink(dir + '-moved', dir, 'junction');
  await expect(folder.removeExportedVideo()).rejects.toMatchObject({ code: 'UNSAFE_VIDEO_FOLDER_PATH' });
  expect(await folder.checkExportInputs(source, null)).toMatchObject({ sourceOnDisk: false });
  await expect(
    folder.publishExport(
      { ...request, subtitle: { kind: 'chinese', path: chinese, renderAss: unexpected } },
      unexpected,
    ),
  ).rejects.toMatchObject({ code: 'UNSAFE_VIDEO_FOLDER_PATH' });
  expect(await fs.readFile(target, 'utf8')).toBe('old');
});

it('retains the previous Exported Video when encoding produces an empty file', async ({ onTestFinished }) => {
  const { folder, target, request } = await setup(onTestFinished);
  await fs.writeFile(target, 'old');
  await expect(
    folder.publishExport(request, async ({ tempVideoPath }) => fs.writeFile(tempVideoPath, '')),
  ).rejects.toThrow('编码未生成有效的导出视频。');
  expect(await fs.readFile(target, 'utf8')).toBe('old');
});

it('reports cancellation even when the encoder returns without creating a file', async ({ onTestFinished }) => {
  const { folder, request } = await setup(onTestFinished);
  const controller = new AbortController();
  await expect(
    folder.publishExport({ ...request, signal: controller.signal }, async () => controller.abort()),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('passes through the Bilingual Subtitle and removes only the Exported Video on repeated cleanup', async ({
  onTestFinished,
}) => {
  const { folder, dir, source, target, request } = await setup(onTestFinished);
  const ass = path.join(dir, 'Movie.ass');
  await fs.writeFile(ass, 'ASS');
  await folder.publishExport(
    { ...request, subtitle: { kind: 'bilingual', path: ass } },
    async ({ tempVideoPath, assPath }) => {
      expect(assPath).toBe(ass);
      await fs.writeFile(tempVideoPath, 'new');
    },
  );
  expect(await fs.readFile(target, 'utf8')).toBe('new');
  await folder.removeExportedVideo();
  await folder.removeExportedVideo();
  await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(source, 'utf8')).toBe('source');
  expect(await fs.readFile(ass, 'utf8')).toBe('ASS');
});

it('rejects SRT as a Bilingual Subtitle and cleans temporary ASS after successful Chinese Subtitle export', async ({
  onTestFinished,
}) => {
  const { folder, srt, request } = await setup(onTestFinished);
  await fs.writeFile(srt, 'Chinese');
  await expect(
    folder.publishExport({ ...request, subtitle: { kind: 'bilingual', path: srt } }, async () => {}),
  ).rejects.toMatchObject({ code: 'UNSAFE_VIDEO_FOLDER_PATH' });
  let temporary = '';
  await folder.publishExport(
    {
      ...request,
      subtitle: {
        kind: 'chinese',
        path: srt,
        renderAss: async (text: string) => 'ASS ' + text,
      },
    },
    async ({ tempVideoPath, assPath }) => {
      temporary = required(assPath);
      expect(await fs.readFile(temporary, 'utf8')).toBe('ASS Chinese');
      await fs.writeFile(tempVideoPath, 'new');
    },
  );
  expect(temporary).toMatch(/\.tmp\.ass$/);
  await expect(fs.stat(temporary)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(srt, 'utf8')).toBe('Chinese');
});

it('keeps the previous Exported Video when a lock outlasts publication retries', async ({ onTestFinished }) => {
  const { folder, request, target, dir } = await setup(onTestFinished);
  await fs.writeFile(target, 'old');
  failFsCallFor('rename', target, 'EBUSY', { times: 5 });
  try {
    await expect(
      folder.publishExport(request, ({ tempVideoPath }) => fs.writeFile(tempVideoPath, 'new')),
    ).rejects.toMatchObject({ code: 'EBUSY' });
  } finally {
    vi.restoreAllMocks();
  }
  expect(await fs.readFile(target, 'utf8')).toBe('old');
  expect((await fs.readdir(dir)).sort()).toEqual(['Movie.export.mp4', 'Movie.mp4']);
});

it('stops retrying a locked Exported Video on cancellation', async ({ onTestFinished }) => {
  const { folder, request, target, dir } = await setup(onTestFinished);
  await fs.writeFile(target, 'old');
  const controller = new AbortController();
  const spy = vi.spyOn(fs, 'rename').mockImplementationOnce(async () => {
    controller.abort();
    throw Object.assign(new Error('locked'), { code: 'EBUSY' });
  });
  try {
    await expect(
      folder.publishExport({ ...request, signal: controller.signal }, ({ tempVideoPath }) =>
        fs.writeFile(tempVideoPath, 'new'),
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    spy.mockRestore();
  }
  expect(await fs.readFile(target, 'utf8')).toBe('old');
  expect((await fs.readdir(dir)).sort()).toEqual(['Movie.export.mp4', 'Movie.mp4']);
});

it('publishes the Exported Video after a temporary Windows file lock clears', async ({ onTestFinished }) => {
  const { folder, request, target } = await setup(onTestFinished);
  await fs.writeFile(target, 'old');
  failFsCallFor('rename', target, 'EPERM', { times: 2 });
  try {
    await folder.publishExport(request, ({ tempVideoPath }) => fs.writeFile(tempVideoPath, 'new'));
  } finally {
    vi.restoreAllMocks();
  }
  expect(await fs.readFile(target, 'utf8')).toBe('new');
});

it('does not encode after cancellation while rendering a Chinese Subtitle', async ({ onTestFinished }) => {
  const { folder, request, srt, dir } = await setup(onTestFinished);
  await fs.writeFile(srt, 'Chinese');
  const controller = new AbortController();
  await expect(
    folder.publishExport(
      {
        ...request,
        signal: controller.signal,
        subtitle: {
          kind: 'chinese',
          path: srt,
          renderAss: async () => {
            controller.abort();
            return 'ASS';
          },
        },
      },
      async () => {
        throw Error('unexpected encode');
      },
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect((await fs.readdir(dir)).sort()).toEqual(['Movie.mp4', 'Movie.srt']);
});
