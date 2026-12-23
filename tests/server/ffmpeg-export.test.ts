import { it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { burnBilingual } from '../../src/server/ffmpegExport.js';
import { bilingualJob, fakeFfmpeg } from '../helpers/fakeFfmpeg.js';
import { required } from '../helpers/narrow.js';

it('escapes the relative ASS filter path and preserves an existing export until replacement', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-export-'));
  try {
    const job = bilingualJob(root);
    const { hostPlatform, calls } = fakeFfmpeg();
    const target = path.join(job.output.videoFolder, job.output.baseFileName + '.export.mp4');
    await fs.writeFile(target, 'old');
    const result = burnBilingual(hostPlatform, 'ffmpeg', job, new AbortController().signal, () => {});
    await expect.poll(() => calls.length).toBe(1);
    const { args, child } = required(calls[0]);
    expect(args[args.indexOf('-vf') + 1]).toBe("ass=filename=A\\, \\[B\\]\\\\\\'s export1.ass");
    expect(args.slice(args.indexOf('-map'), args.indexOf('-vf'))).toEqual(['-map', '0:v:0', '-map', '0:a:0?']);
    expect(args[args.indexOf('-c:a') + 1]).toBe('copy');
    expect(await fs.readFile(target, 'utf8')).toBe('old');
    child.finish(0);
    expect(await result).toBe(target);
    expect(await fs.readFile(target, 'utf8')).toBe('encoded');
  } finally {
    await fs.rm(root, { force: true, recursive: true });
  }
});
