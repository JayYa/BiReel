import { describe, expect, it } from 'vitest';
import type { CommandRunner, HostPlatform } from '../../src/server/hostPlatform.js';
import {
  isApiErrorResponse,
  isJob,
  isToolUpdateSnapshot,
  isToolUpdateStateResponse,
} from '../../src/shared/payloadGuards.js';
import { createFakeChildProcess, createFakeHostPlatform, type FakeChildProcess } from '../helpers/fakeHostPlatform.js';
import { withFakeManagedBinaries, ytDlpReporting, ffmpegReporting } from '../helpers/fakeManagedBinaries.js';
import { trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { readJson, required } from '../helpers/narrow.js';
import { createTestApp } from '../helpers/testEnv.js';

interface SpawnRecord {
  command: string;
  args: readonly string[];
  child: FakeChildProcess;
  killed: boolean;
}

function createFakeProcessSpawner() {
  const spawned: SpawnRecord[] = [];

  function wrap(host: HostPlatform): HostPlatform {
    const base = host.commands;
    const commands: CommandRunner = {
      execFile: (command, args, options) => base.execFile(command, args, options),
      spawn(command: string, args: readonly string[]) {
        if (command === 'taskkill.exe') {
          const killer = createFakeChildProcess(100);
          queueMicrotask(() => killer.finish(0));
          return killer;
        }
        const record: SpawnRecord = {
          command,
          args,
          killed: false,
          child: createFakeChildProcess(4242, {
            onKill() {
              record.killed = true;
              queueMicrotask(() => record.child.finish(1));
            },
          }),
        };
        spawned.push(record);
        return record.child;
      },
    };
    return { ...host, commands };
  }

  return { spawned, wrap };
}

function post(url: string, body?: unknown) {
  return fetch(url, {
    method: 'POST',
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
}

describe('Tool Update', () => {
  const { harnesses } = trackLifecycleResources();

  async function setupOutdatedToolApp(
    options: {
      platform?: 'win32' | 'darwin' | 'linux';
      ytDlpPath?: string;
      ffmpegPath?: string;
      ytDlpVersion?: string;
      ffmpegVersion?: string;
    } = {},
  ) {
    const spawner = createFakeProcessSpawner();
    const base = createFakeHostPlatform(options.platform ?? 'linux');
    const { hostPlatform } = withFakeManagedBinaries(base, {
      ytDlp: ytDlpReporting(options.ytDlpVersion ?? '2025.01.01'),
      ffmpeg: ffmpegReporting(options.ffmpegVersion ?? '7.1.1'),
    });
    let releaseLookups = 0;
    const harness = await createTestApp({
      hostPlatform: spawner.wrap(hostPlatform),
      fetchLatestYtDlpRelease: async () => {
        releaseLookups++;
        return '2026.08.19';
      },
    });
    harnesses.push(harness);
    await harness.app.settings.update({
      binaries: {
        ytDlpPath: options.ytDlpPath ?? '/home/me/.local/pipx/venvs/yt-dlp/bin/yt-dlp',
        ffmpegPath: options.ffmpegPath ?? '',
      },
    });
    return { harness, spawner, releaseLookups: () => releaseLookups };
  }

  it('checks ffmpeg offline and allows another update after rejecting an up-to-date tool', async () => {
    const app = await setupOutdatedToolApp();
    const url = app.harness.baseUrl + '/api/environment-check/update';
    const response = await post(url, { tool: 'ffmpeg' });
    expect(await readJson(response, isApiErrorResponse)).toMatchObject({ code: 'TOOL_UPDATE_NOT_SUPPORTED' });
    expect(app.releaseLookups()).toBe(0);
    expect((await post(url, { tool: 'yt-dlp' })).status).toBe(202);
    app.spawner.spawned[0]?.child.finish(0);
  });
  it('starts an update for an outdated auto-updatable tool, streams output, and settles to succeeded', async () => {
    const { harness, spawner } = await setupOutdatedToolApp();

    const startRes = await post(`${harness.baseUrl}/api/environment-check/update`, { tool: 'yt-dlp' });
    expect(startRes.status).toBe(202);
    expect(await readJson(startRes, isToolUpdateSnapshot)).toMatchObject({
      tool: 'yt-dlp',
      status: 'running',
      installSource: { kind: 'pipx', label: 'pipx' },
      commandDisplay: 'pipx upgrade yt-dlp',
    });

    expect(spawner.spawned).toHaveLength(1);
    expect(spawner.spawned[0]?.command).toBe('pipx');
    expect(spawner.spawned[0]?.args).toEqual(['upgrade', 'yt-dlp']);

    spawner.spawned[0]?.child.writeStdout('upgraded package yt-dlp 2026.08.19\n');
    spawner.spawned[0]?.child.finish(0);

    await expect
      .poll(async () => {
        const res = await fetch(`${harness.baseUrl}/api/environment-check/update`);
        return (await readJson(res, isToolUpdateStateResponse)).update?.status;
      })
      .toBe('succeeded');

    const finalRes = await fetch(`${harness.baseUrl}/api/environment-check/update`);
    const finalUpdate = (await readJson(finalRes, isToolUpdateStateResponse)).update;
    expect(finalUpdate?.output).toContain('upgraded package yt-dlp 2026.08.19');
    expect(finalUpdate?.errorMessage).toBeNull();
  });

  it('rejects updating a tool with an unsupported or unknown install source', async () => {
    const { harness } = await setupOutdatedToolApp({
      platform: 'linux',
      ytDlpPath: '/opt/custom/yt-dlp',
    });

    const res = await post(`${harness.baseUrl}/api/environment-check/update`, { tool: 'yt-dlp' });
    expect(res.status).toBe(400);
    expect((await readJson(res, isApiErrorResponse)).code).toBe('TOOL_UPDATE_NOT_SUPPORTED');
  });

  it('rejects updating a tool that is not outdated', async () => {
    const { harness } = await setupOutdatedToolApp({
      ytDlpVersion: '2026.08.19',
    });

    const res = await post(`${harness.baseUrl}/api/environment-check/update`, { tool: 'yt-dlp' });
    expect(res.status).toBe(400);
    expect((await readJson(res, isApiErrorResponse)).code).toBe('TOOL_UPDATE_NOT_SUPPORTED');
  });

  it('allows a Tool Update retry on startup failure and ignores the old close event', async () => {
    const { harness, spawner } = await setupOutdatedToolApp();
    const url = harness.baseUrl + '/api/environment-check/update';
    expect((await post(url, { tool: 'yt-dlp' })).status).toBe(202);
    const child = required(spawner.spawned[0]?.child);
    child.emit('error', new Error('process error'));
    expect((await readJson(await fetch(url), isToolUpdateStateResponse)).update).toMatchObject({
      status: 'failed',
      errorMessage: '无法启动更新命令：process error',
      output: 'process error',
    });
    expect((await post(url, { tool: 'yt-dlp' })).status).toBe(202);
    child.finish(1);
    expect((await post(url, { tool: 'yt-dlp' })).status).toBe(409);
    required(spawner.spawned[1]?.child).finish(0);
  });

  it('cancels a running update and reports cancelled status', async () => {
    const { harness, spawner } = await setupOutdatedToolApp();

    const startRes = await post(`${harness.baseUrl}/api/environment-check/update`, { tool: 'yt-dlp' });
    expect(startRes.status).toBe(202);

    const cancelRes = await post(`${harness.baseUrl}/api/environment-check/update/cancel`);
    expect(cancelRes.status).toBe(200);
    expect(await readJson(cancelRes, isToolUpdateSnapshot)).toMatchObject({ status: 'cancelled' });
    expect(spawner.spawned[0]?.killed).toBe(true);
  });

  it('records failed status and stderr output when the upgrade command exits non-zero', async () => {
    const { harness, spawner } = await setupOutdatedToolApp();

    await post(`${harness.baseUrl}/api/environment-check/update`, { tool: 'yt-dlp' });
    spawner.spawned[0]?.child.writeStderr('network unreachable\n');
    spawner.spawned[0]?.child.finish(1);

    await expect
      .poll(async () => {
        const res = await fetch(`${harness.baseUrl}/api/environment-check/update`);
        return (await readJson(res, isToolUpdateStateResponse)).update?.status;
      })
      .toBe('failed');

    const finalRes = await fetch(`${harness.baseUrl}/api/environment-check/update`);
    const finalUpdate = (await readJson(finalRes, isToolUpdateStateResponse)).update;
    expect(finalUpdate?.output).toContain('network unreachable');
    expect(finalUpdate?.errorMessage).toContain('1');
  });

  it('blocks starting a new inspection job while a tool update is running', async () => {
    const { harness, spawner } = await setupOutdatedToolApp();

    const startRes = await post(`${harness.baseUrl}/api/environment-check/update`, { tool: 'yt-dlp' });
    expect(startRes.status).toBe(202);

    const jobRes = await post(`${harness.baseUrl}/api/jobs`, {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    expect(jobRes.status).toBe(409);
    expect((await readJson(jobRes, isApiErrorResponse)).code).toBe('TOOL_UPDATE_IN_PROGRESS');

    spawner.spawned[0]?.child.finish(0);
  });

  it('blocks starting a tool update while an inspection job is active', async () => {
    const spawner = createFakeProcessSpawner();
    const base = createFakeHostPlatform('linux');
    const { hostPlatform } = withFakeManagedBinaries(base, {
      ytDlp: ytDlpReporting('2025.01.01'),
      ffmpeg: ffmpegReporting('7.1.1'),
    });
    const inspectGate = Promise.withResolvers<{ stdout: string; stderr: string }>();
    inspectGate.promise.catch(() => {});
    const wrapped = spawner.wrap(hostPlatform);
    const gatedHost: HostPlatform = {
      ...wrapped,
      commands: {
        ...wrapped.commands,
        execFile(command, args, options) {
          if (args.includes('--dump-single-json')) {
            options.signal?.addEventListener('abort', () => inspectGate.reject(new Error('aborted')), { once: true });
            return inspectGate.promise;
          }
          return wrapped.commands.execFile(command, args, options);
        },
      },
    };
    const harness = await createTestApp({
      hostPlatform: gatedHost,
      fetchLatestYtDlpRelease: async () => '2026.08.19',
    });
    harnesses.push(harness);
    await harness.app.settings.update({
      binaries: { ytDlpPath: '/home/me/.local/pipx/venvs/yt-dlp/bin/yt-dlp', ffmpegPath: '' },
    });

    const jobRes = await post(`${harness.baseUrl}/api/jobs`, {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    expect(jobRes.status).toBe(201);
    expect(await readJson(jobRes, isJob)).toBeTruthy();

    const updateRes = await post(`${harness.baseUrl}/api/environment-check/update`, { tool: 'yt-dlp' });
    expect(updateRes.status).toBe(409);
    expect((await readJson(updateRes, isApiErrorResponse)).code).toBe('TOOL_UPDATE_BUSY');

    inspectGate.reject(new Error('done'));
  });
});
