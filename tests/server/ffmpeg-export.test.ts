import { it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { exportVideo } from '../../src/server/jobs/ffmpegExport.js';
import { fakeFfmpeg } from '../helpers/fakeFfmpeg.js';
import { required } from '../helpers/narrow.js';

async function setup(onTestFinished: (fn: () => Promise<void>) => void, ffmpeg = fakeFfmpeg('aac', 'h264, yuv420p')) {
  const videoFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-export-'));
  onTestFinished(() => fs.rm(videoFolder, { force: true, recursive: true }));
  const { hostPlatform, calls } = ffmpeg;
  return {
    calls,
    options: {
      host: hostPlatform,
      customPath: 'ffmpeg',
      signal: new AbortController().signal,
      report: () => {},
      videoFolder,
      sourceVideoPath: path.join(videoFolder, 'source.mp4'),
      outputPath: path.join(videoFolder, 'temp.mp4'),
      durationSeconds: 60,
    },
  };
}

it('escapes the relative ASS filter and re-encodes video when burning subtitles', async ({ onTestFinished }) => {
  const { calls, options } = await setup(onTestFinished);
  const result = exportVideo({ ...options, assPath: path.join(options.videoFolder, "A, [B]'s export1.ass") });
  await expect.poll(() => calls.length).toBe(1);
  const { args, child } = required(calls[0]);
  expect(args[args.indexOf('-vf') + 1]).toBe("ass=filename=A\\, \\[B\\]\\\\\\'s export1.ass");
  expect(args.slice(args.indexOf('-map'), args.indexOf('-vf'))).toEqual(['-map', '0:v:0', '-map', '0:a:0?']);
  expect(args[args.indexOf('-c:a') + 1]).toBe('copy');

  expect(args[args.indexOf('-c:v') + 1]).toBe('libx264');
  child.finish(0);
  await result;
});
it('copies compatible video and audio without subtitles', async ({ onTestFinished }) => {
  const { calls, options } = await setup(onTestFinished);
  const result = exportVideo({ ...options, assPath: null });
  await expect.poll(() => calls.length).toBe(1);
  const { args, child } = required(calls[0]);
  expect(args).not.toContain('-vf');
  expect(args[args.indexOf('-c:v') + 1]).toBe('copy');
  expect(args[args.indexOf('-c:a') + 1]).toBe('copy');
  child.finish(0);
  await result;
});
it.for(['..', '.', '../outside.ass'])('rejects invalid ASS filename %s', async (name, { onTestFinished }) => {
  const { calls, options } = await setup(onTestFinished);
  await expect(exportVideo({ ...options, assPath: options.videoFolder + path.sep + name })).rejects.toThrow(/路径无效/);
  expect(calls).toHaveLength(0);
});

it('transcodes incompatible video and audio without subtitles', async ({ onTestFinished }) => {
  const { calls, options } = await setup(onTestFinished, fakeFfmpeg('opus', 'vp9, yuv420p10le'));
  const result = exportVideo({ ...options, assPath: null });
  await expect.poll(() => calls.length).toBe(1);
  const { args, child } = required(calls[0]);
  child.finish(0);
  await result;
  expect(args).not.toContain('-vf');
  expect(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 10)).toEqual([
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-preset',
    'medium',
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
  ]);
  expect(args.slice(args.indexOf('-c:a'), args.indexOf('-movflags'))).toEqual([
    '-c:a',
    'aac',
    '-profile:a',
    'aac_low',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-b:a',
    '320k',
  ]);
});
