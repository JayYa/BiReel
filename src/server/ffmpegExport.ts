import path from 'node:path';
import { createInterface } from 'node:readline';
import type { JobDownloadProgress } from '../shared/types.js';
import { isRecord } from '../shared/guards.js';
import { resolveManagedBinary } from './environmentCheck/index.js';
import { terminateTree, type HostPlatform } from './hostPlatform.js';

type Progress = Pick<JobDownloadProgress, 'percent' | 'speedText' | 'etaText'>;

async function probe(host: HostPlatform, binary: string, input: string, signal: AbortSignal) {
  let info: string;
  try {
    info = (await host.commands.execFile(binary, ['-nostdin', '-i', input], { windowsHide: true, signal })).stderr;
  } catch (err) {
    if (!isRecord(err) || typeof err.stderr !== 'string' || !err.stderr.includes('Video:')) throw err;
    info = err.stderr;
  }
  const video = info.match(/Stream #0:[^\n]*?Video: ([^\n]+)/)?.[1];
  if (!video) throw Error('未找到视频流。');
  const fps = Number(video.match(/([\d.]+) fps/)?.[1] ?? video.match(/([\d.]+) tbr/)?.[1]);
  const time = info.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return {
    legacyCfr: /ffmpeg version n?5\.0\b/.test(info),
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

interface ExportOptions {
  host: HostPlatform;
  customPath: string;
  videoFolder: string;
  sourceVideoPath: string;
  durationSeconds: number | null;
  signal: AbortSignal;
  report: (progress: Progress) => void;
  assPath: string | null;
  outputPath: string;
}
export async function exportVideo({
  host,
  customPath,
  videoFolder,
  sourceVideoPath,
  durationSeconds,
  signal,
  report,
  assPath: subtitle,
  outputPath,
}: ExportOptions) {
  if (subtitle !== null && (!subtitle || path.resolve(subtitle) !== subtitle || path.dirname(subtitle) !== videoFolder))
    throw Error('视频或字幕路径无效。');
  const binary = await resolveManagedBinary(host, 'ffmpeg', customPath);
  const streamInfo = await probe(host, binary, sourceVideoPath, signal);
  const duration = streamInfo.duration || durationSeconds;
  const args = [
    '-hide_banner',
    '-nostdin',
    '-nostats',
    '-progress',
    'pipe:1',
    '-i',
    sourceVideoPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    ...(subtitle ? ['-vf', assFilter(path.basename(subtitle))] : []),
    ...(!subtitle && streamInfo.compatibleVideo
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
          '-x264-params',
          'colorprim=bt709:transfer=bt709:colormatrix=bt709',
          streamInfo.legacyCfr ? '-vsync' : '-fps_mode',
          'cfr',
          '-g',
          String(Math.max(1, Math.round(streamInfo.fps * 2))),
          '-colorspace',
          'bt709',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
        ]),
    ...(streamInfo.aac
      ? ['-c:a', 'copy']
      : ['-c:a', 'aac', '-profile:a', 'aac_low', '-ar', '48000', '-ac', '2', '-b:a', '320k']),
    '-movflags',
    '+faststart',
    outputPath,
  ];
  signal.throwIfAborted();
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
        if ((key === 'out_time_us' || key === 'out_time_ms') && value && Number.isFinite(Number(value)))
          elapsed = Math.max(0, Number(value) / 1e6);
        if (key === 'speed') speed = Number.parseFloat(value ?? '');
        if (key !== 'progress' || host.clock.now() - last < 250) return;
        last = host.clock.now();
        report({
          percent: duration ? Math.min(100, (elapsed * 100) / duration) : null,
          speedText: speed > 0 ? String(speed) + 'x' : null,
          etaText: duration && speed > 0 ? eta(Math.max(0, duration - elapsed) / speed) : null,
        });
      });
    child.once('error', (err) => {
      signal.removeEventListener('abort', stop);
      reject(err);
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (code === 0) resolve();
      else reject(Error(errors.trim() || 'ffmpeg 退出码 ' + String(code)));
    });
  });
}
