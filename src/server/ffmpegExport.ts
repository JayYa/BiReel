import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Job } from '../shared/types.js';
import { isRecord } from '../shared/guards.js';
import { resolveManagedBinary } from './environmentCheck/index.js';
import { terminateTree, type HostPlatform } from './hostPlatform.js';

type Progress = NonNullable<Job['exportProgress']>;

async function probe(host: HostPlatform, binary: string, input: string, signal: AbortSignal) {
  let info: string;
  try {
    info = (
      await host.commands.execFile(binary, ['-hide_banner', '-nostdin', '-i', input], { windowsHide: true, signal })
    ).stderr;
  } catch (err) {
    if (!isRecord(err) || typeof err.stderr !== 'string' || !err.stderr.includes('Video:')) throw err;
    info = err.stderr;
  }
  const video = info.match(/Stream #0:[^\n]*?Video: ([^\n]+)/)?.[1];
  if (!video) throw Error('未找到视频流。');
  const fps = Number(video.match(/([\d.]+) fps/)?.[1] ?? video.match(/([\d.]+) tbr/)?.[1]);
  const time = info.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return {
    fps: fps > 0 ? fps : 30,
    compatibleVideo: /^h264\b[^,]*,\s*yuv420p\b/.test(video),
    aac: /^aac\b/.test(info.match(/Stream #0:[^\n]*?Audio: (\w+)/)?.[1] ?? ''),
    duration: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : null,
  };
}

function eta(seconds: number) {
  const s = Math.ceil(seconds);
  const parts = [Math.floor(s / 60) % 60, s % 60];
  if (s >= 3600) parts.unshift(Math.floor(s / 3600));
  return parts.map((v) => String(v).padStart(2, '0')).join(':');
}

function assFilter(filename: string) {
  const value = filename.replace(/[\\':]/g, '\\$&');
  return 'ass=filename=' + value.replace(/[\\'[\],;]/g, '\\$&');
}

export async function exportVideo(
  host: HostPlatform,
  customPath: string,
  job: Job,
  signal: AbortSignal,
  report: (progress: Progress) => void,
  assPath = job.output.bilingualSubtitlePath,
) {
  const { videoFolder, baseFileName, videoFilePath } = job.output;
  const subtitle = job.subtitleTrack ? assPath : null;
  const target = path.join(videoFolder, baseFileName + '.export.mp4');
  if (
    !videoFilePath ||
    (job.subtitleTrack && !subtitle) ||
    !path.isAbsolute(videoFolder) ||
    path.dirname(target) !== videoFolder ||
    path.dirname(videoFilePath) !== videoFolder ||
    (subtitle && path.dirname(subtitle) !== videoFolder) ||
    target === videoFilePath
  )
    throw Error('视频或字幕路径无效。');
  const temporary = /^\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp\.(mp4|ass)$/;
  for (const name of await fs.readdir(videoFolder)) {
    const file = path.join(videoFolder, name);
    if (file !== subtitle && temporary.test(name)) await fs.rm(file, { force: true });
  }
  const binary = await resolveManagedBinary(host, 'ffmpeg', customPath);
  const media = await probe(host, binary, videoFilePath, signal);
  const duration = media.duration || job.durationSeconds;
  const temp = path.join(videoFolder, '.' + randomUUID() + '.tmp.mp4');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-nostats',
    '-progress',
    'pipe:1',
    '-i',
    videoFilePath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    ...(subtitle ? ['-vf', assFilter(path.basename(subtitle))] : []),
    ...(!subtitle && media.compatibleVideo
      ? ['-c:v', 'copy']
      : [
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
          '-fps_mode',
          'cfr',
          '-g',
          String(Math.max(1, Math.round(media.fps * 2))),
          '-colorspace',
          'bt709',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
        ]),
    ...(media.aac
      ? ['-c:a', 'copy']
      : ['-c:a', 'aac', '-profile:a', 'aac_low', '-ar', '48000', '-ac', '2', '-b:a', '320k']),
    '-movflags',
    '+faststart',
    temp,
  ];
  signal.throwIfAborted();
  try {
    await new Promise<void>((resolve, reject) => {
      const child = host.commands.spawn(binary, args, {
        cwd: videoFolder,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const stop = () => terminateTree(host, child);
      signal.addEventListener('abort', stop, { once: true });
      let errors = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        errors = (errors + chunk.toString()).slice(-2048);
      });
      let elapsed = 0,
        speed = 0,
        last = -Infinity;
      if (child.stdout)
        createInterface({ input: child.stdout }).on('line', (line) => {
          const [key, value] = line.split('=');
          if (key === 'out_time_us' || key === 'out_time_ms') elapsed = Math.max(0, Number(value) / 1e6) || 0;
          if (key === 'speed') speed = Number.parseFloat(value ?? '');
          if (key !== 'progress' || host.clock.now() - last < 250) return;
          last = host.clock.now();
          report({
            percent: duration ? Math.min(100, (elapsed * 100) / duration) : null,
            speedText: speed > 0 ? String(speed) + 'x' : null,
            etaText: duration && speed > 0 ? eta(Math.max(0, duration - elapsed) / speed) : null,
          });
        });
      child.once('error', reject);
      child.once('close', (code) => {
        signal.removeEventListener('abort', stop);
        if (code === 0) resolve();
        else reject(Error(errors.trim() || 'ffmpeg 退出码 ' + String(code)));
      });
    });
    signal.throwIfAborted();
    renameSync(temp, target);
    return target;
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}
