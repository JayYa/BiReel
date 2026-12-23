import fs from 'node:fs';
import path from 'node:path';
import { createFakeHostPlatform, createFakeChildProcess, type FakeChildProcess } from './fakeHostPlatform.js';
import { makeSeedJob } from './jobFixtures.js';
import { makeEnglishTrack } from './lifecycleJobs.js';
import type { CommandRunner } from '../../src/server/hostPlatform.js';

export function bilingualJob(defaultDownloadDir: string, id = 'export1') {
  const job = makeSeedJob({
    defaultDownloadDir,
    id,
    videoId: id,
    title: "A, [B]'s " + id,
    subtitleTrack: makeEnglishTrack(),
  });
  const { videoFolder, baseFileName } = job.output;
  fs.mkdirSync(videoFolder, { recursive: true });
  job.output.bilingualSubtitlePath = path.join(videoFolder, baseFileName + '.ass');
  fs.writeFileSync(job.output.bilingualSubtitlePath, 'ass');
  fs.writeFileSync(path.join(videoFolder, baseFileName + '.mp4'), 'original');
  return job;
}

export function chineseJob(defaultDownloadDir: string) {
  const job = makeSeedJob({
    defaultDownloadDir,
    id: 'chinese',
    videoId: 'chinese',
    orientation: 'portrait',
    subtitleTrack: { id: 'manual:zh', languageCode: 'zh', languageName: '中文', origin: 'manual', isChinese: true },
  });
  const { videoFolder, baseFileName } = job.output;
  fs.mkdirSync(videoFolder, { recursive: true });
  job.output.chineseSubtitlePath = path.join(videoFolder, baseFileName + '.srt');
  fs.writeFileSync(job.output.chineseSubtitlePath, '1\r\n00:00:01,000 --> 00:00:02,000\r\n你好\r\n');
  fs.writeFileSync(path.join(videoFolder, baseFileName + '.mp4'), 'original');
  return job;
}

export function videoOnlyJob(defaultDownloadDir: string) {
  const job = makeSeedJob({ defaultDownloadDir, id: 'plain', videoId: 'plain' });
  fs.mkdirSync(job.output.videoFolder, { recursive: true });
  fs.writeFileSync(path.join(job.output.videoFolder, job.output.baseFileName + '.mp4'), 'original');
  return job;
}

export function fakeFfmpeg(audio = 'aac', video = 'vp9, yuv420p', filters = ' ... ass V->V', version = '7.1') {
  const calls: { args: readonly string[]; child: FakeChildProcess; temp: string }[] = [];
  const commands: CommandRunner = {
    async execFile(command, args) {
      if (args.includes('-version')) return { stdout: 'ffmpeg version ' + version, stderr: '' };
      if (args.includes('-filters')) return { stdout: filters, stderr: '' };
      if (args.includes('-i'))
        throw Object.assign(new Error('At least one output file must be specified'), {
          stderr:
            'ffmpeg version ' +
            version +
            '\nDuration: 00:01:00.00, start: 0\n Stream #0:0: Video: ' +
            video +
            ', 1920x1080, 29.97 fps, 30 tbr\n Stream #0:1: Audio: ' +
            audio +
            ', 48000 Hz',
        });
      throw Object.assign(new Error(command), { code: 'ENOENT' });
    },
    spawn(command, args) {
      if (!command.includes('ffmpeg') || !args.includes('pipe:1')) throw Error('unexpected command ' + command);
      const child = createFakeChildProcess(4242, { onKill: () => child.finish(1) });
      const temp = args.at(-1) ?? '';
      fs.writeFileSync(temp, 'encoded');
      calls.push({ args, child, temp });
      queueMicrotask(() => child.writeStdout('out_time_us=30000000\nout_time_us=N/A\nspeed=2.5x\nprogress=continue\n'));
      return child;
    },
  };
  return { calls, hostPlatform: { ...createFakeHostPlatform('linux'), commands } };
}
