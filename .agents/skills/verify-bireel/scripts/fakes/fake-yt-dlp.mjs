import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const FAKE_YT_DLP_VERSION = '2099.01.01';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const options = sep === -1 ? argv : argv.slice(0, sep);
const positional = sep === -1 ? [] : argv.slice(sep + 1);
const has = (flag) => options.includes(flag);
const value = (flag) => {
  const i = options.lastIndexOf(flag);
  return i === -1 ? undefined : options[i + 1];
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function videoIdOf(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    const parts = u.pathname.split('/').filter(Boolean);
    return parts.at(-1) ?? null;
  } catch {
    return null;
  }
}

const SCENARIOS = [
  { prefix: 'mockpriv', inspectError: 'Private video. Sign in if you’ve been granted access to this video' },
  {
    prefix: 'mockbot',
    downloadError:
      'Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.',
  },
  { prefix: 'mockslow', steps: 60, stepMs: 1000 },
  { prefix: 'mockinsp', inspectDelayMs: 15000 },
  { prefix: 'mockbadmp4', subs: { en: 'manual' }, badMp4: true },
  { prefix: 'mockexpslow', subs: { en: 'manual' }, videoDuration: 15, videoSize: '1280x720' },
  { prefix: 'mockzh', subs: { 'zh-Hans': 'manual' } },
  { prefix: 'mocknosub', subs: {} },
  { prefix: '', subs: { en: 'manual', ja: 'auto' } },
];
const scenarioOf = (id) => SCENARIOS.find((s) => (id ?? '').startsWith(s.prefix));

function thumbnail(id) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="hsl(${h},45%,45%)"/><text x="320" y="190" font-size="40" fill="white" text-anchor="middle" font-family="sans-serif">${id}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function infoJson(id) {
  const s = scenarioOf(id);
  const subs = s.subs ?? { en: 'manual' };
  const map = (origin) =>
    Object.fromEntries(
      Object.entries(subs)
        .filter(([, o]) => o === origin)
        .map(([lang]) => [lang, [{ ext: 'vtt', url: `https://example.invalid/${id}.${lang}.vtt` }]]),
    );
  const video = (height, fps, filesize) => ({
    format_id: `v${height}`,
    ext: 'mp4',
    vcodec: 'avc1',
    acodec: 'none',
    width: Math.round((height * 16) / 9),
    height,
    fps,
    filesize,
  });
  return {
    id,
    title: `BiReel 模拟视频 ${id}`,
    channel: 'BiReel Verify (fake)',
    thumbnail: thumbnail(id),
    duration: 754,
    webpage_url: `https://www.youtube.com/watch?v=${id}`,
    formats: [
      { format_id: 'a140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a', filesize: 12_000_000 },
      video(720, 30, 200_000_000),
      video(1080, 60, 400_000_000),
      video(2160, 60, 1_800_000_000),
    ],
    subtitles: map('manual'),
    automatic_captions: map('auto'),
  };
}

const CUES = {
  en: [
    'Welcome to this fake video.',
    'BiReel is verifying the download flow.',
    'Nothing here came from YouTube.',
    'Subtitles are generated locally.',
    'Translation goes to a mock DeepSeek.',
    'Thanks for watching.',
  ],
  ja: ['偽の動画へようこそ。', 'これはテストです。', 'ご視聴ありがとうございました。'],
  'zh-Hans': ['欢迎观看这个模拟视频。', '这里的字幕是本地生成的。', '感谢观看。'],
};
function vtt(lang) {
  const lines = CUES[lang] ?? CUES.en;
  const ts = (s) => `00:00:${String(s).padStart(2, '0')}.000`;
  return `WEBVTT\n\n${lines.map((t, i) => `${ts(i * 3)} --> ${ts(i * 3 + 2)}\n${t}\n`).join('\n')}`;
}

function log(entry) {
  const file = process.env.BIREEL_VERIFY_FAKE_LOG;
  if (file) appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

function writeFakeVideo(filePath, scenario) {
  if (scenario.badMp4) {
    writeFileSync(filePath, 'BIREEL-VERIFY-FAKE-VIDEO\n');
    return;
  }
  const duration = String(scenario.videoDuration ?? 2);
  const size = scenario.videoSize ?? '320x180';
  try {
    execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        `color=c=black:s=${size}:d=${duration}:r=15`,
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=stereo',
        '-t',
        duration,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        '-y',
        filePath,
      ],
      { stdio: 'ignore', windowsHide: true },
    );
  } catch {
    writeFileSync(filePath, 'BIREEL-VERIFY-FAKE-VIDEO\n');
  }
}

async function download() {
  const infoPath = value('--load-info-json');
  const id = infoPath ? JSON.parse(readFileSync(infoPath, 'utf8')).id : videoIdOf(positional[0]);
  const s = scenarioOf(id);
  const template = value('-o');
  const ext = (value('--merge-output-format') ?? 'mp4').split('/')[0];
  const base = template.replace(/\.%\(ext\)s$/, '').replaceAll('%(id)s', id);
  mkdirSync(path.dirname(base), { recursive: true });
  const steps = s.steps ?? 10;
  const stepMs = s.stepMs ?? 150;
  const failAt = s.downloadError ? Math.ceil(steps * 0.4) : Infinity;
  for (let i = 1; i <= steps; i += 1) {
    if (i === failAt) {
      process.stderr.write(`ERROR: [youtube] ${id}: ${s.downloadError}\n`);
      return 1;
    }
    const pct = ((i / steps) * 100).toFixed(1).padStart(5);
    const eta = Math.round(((steps - i) * stepMs) / 1000);
    process.stdout.write(
      `[download] ${pct}% of ~ 412.30MiB at  3.12MiB/s ETA 00:${String(eta % 60).padStart(2, '0')}\n`,
    );
    await sleep(stepMs);
  }
  writeFakeVideo(`${base}.${ext}`, s);
  if (has('--write-subs') || has('--write-auto-subs')) {
    const lang = value('--sub-langs');
    writeFileSync(`${base}.${lang}.vtt`, vtt(lang));
  }
  process.stdout.write(`[Merger] Merging formats into "${base}.${ext}"\n`);
  return 0;
}

async function main() {
  if (has('--version')) {
    log({ action: 'version' });
    process.stdout.write(`${FAKE_YT_DLP_VERSION}\n`);
    return 0;
  }
  if (has('--dump-single-json')) {
    const id = videoIdOf(positional[0]);
    log({
      action: 'inspect',
      url: positional[0],
      cookies: value('--cookies-from-browser') ?? (value('--cookies') ? 'file' : null),
    });
    const s = scenarioOf(id);
    if (s.inspectDelayMs) {
      await sleep(s.inspectDelayMs);
    }
    if (s.inspectError) {
      process.stderr.write(`ERROR: [youtube] ${id}: ${s.inspectError}\n`);
      return 1;
    }
    process.stdout.write(`${JSON.stringify(infoJson(id))}\n`);
    return 0;
  }
  if (has('--skip-download')) {
    log({ action: 'cookieTest', cookies: value('--cookies-from-browser') ?? (value('--cookies') ? 'file' : null) });
    process.stdout.write(`${videoIdOf(positional[0])}\n`);
    return 0;
  }
  if (value('-o') !== undefined) {
    log({
      action: 'download',
      url: positional[0] ?? null,
      snapshot: value('--load-info-json') ?? null,
      subLangs: value('--sub-langs') ?? null,
    });
    return download();
  }
  log({ action: 'unknown', argv });
  process.stderr.write(`ERROR: fake yt-dlp does not handle: ${argv.join(' ')}\n`);
  return 2;
}

process.exitCode = await main();
