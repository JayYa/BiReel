import http from 'node:http';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { createDownloadJob, makeDownloadSourceVideo, waitForJob } from '../helpers/downloadJobs.js';
import { createDeferred, makeEnglishTrack } from '../helpers/lifecycleJobs.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp } from '../helpers/testEnv.js';
import { chooseOption } from '../helpers/uiSelect.js';

const VIDEO_URL = 'https://youtu.be/reInspect01';

const TWO_QUALITY_VIDEO_JSON = JSON.stringify({
  id: 'reInspect01',
  title: 'Re-inspected Lecture',
  channel: 'Lecture Hall',
  duration: 120,
  formats: [
    { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 1_000_000 },
    { format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080, fps: 30, filesize: 9_000_000 },
    { format_id: '136', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 720, fps: 30, filesize: 5_000_000 },
  ],
  subtitles: { 'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }] },
  automatic_captions: {},
});

describe('Workbench re-inspection', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('asks before repeating queued and running downloads and translations', async () => {
    const server = http.createServer(() => {});
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const gate = createDeferred<void>();
    const fakeYtDlp = createFakeYtDlp({
      async download(_, ctx) {
        return {
          files: {
            [ctx.outputPath('mp4')]: 'video',
            [ctx.outputPath('en.srt')]: '1\n00:00:01,000 --> 00:00:03,000\nHello\n',
          },
        };
      },
    });
    const backend = await createTestApp({ fakeYtDlp });
    harnesses.push(backend);
    await fetch(backend.baseUrl + '/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:' + boundPort(server) } }),
    });
    const states = ['translating', 'queued_translation', 'downloading', 'queued_download'] as const;
    try {
      for (const [index, status] of states.entries()) {
        if (index === 2)
          fakeYtDlp.on('download', async (_, ctx) => {
            await Promise.race([gate.promise, ctx.waitForAbort()]);
            return { exitCode: 1 };
          });
        const job = await createDownloadJob(
          backend,
          makeDownloadSourceVideo({ videoId: 'snapVid000' + index, title: status }),
          index < 2 ? makeEnglishTrack() : null,
        );
        await waitForJob(backend.baseUrl, job.id, (j) => j.status === status);
      }
      render(<App apiBaseUrl={backend.baseUrl} />);
      const user = userEvent.setup();
      const input = screen.getByLabelText('YouTube 视频链接');
      for (const [index, status] of states.entries()) {
        await screen.findByText(status);
        await user.clear(input);
        await user.click(input);
        const link = 'https://youtu.be/snapVid000' + index;
        await user.paste(link);
        await user.click(screen.getByRole('button', { name: '解析' }));
        const dialog = screen.getByRole('alertdialog', { name: '已有下载任务，是否再次下载' });
        await user.click(within(dialog).getByRole('button', { name: '取消' }));
        expect(input).toHaveValue(link);
      }
      expect(fakeYtDlp.calls.filter((c) => c.action === 'inspect')).toHaveLength(4);
    } finally {
      cleanup();
      gate.resolve();
    }
  });

  it.each(['completed', 'download_failed', 'translation_failed', 'cancelled'] as const)(
    'handles another submission after %s',
    async (status) => {
      const fakeYtDlp = createFakeYtDlp({ inspect: () => ({ stdout: TWO_QUALITY_VIDEO_JSON }) });
      const backend = await createTestApp({
        fakeYtDlp,
        jobs: ({ defaultDownloadDir }) => [
          makeSeedJob({ id: 'previous', videoId: 'reInspect01', status, defaultDownloadDir }),
        ],
      });
      harnesses.push(backend);
      render(<App apiBaseUrl={backend.baseUrl} />);
      const user = userEvent.setup();
      await screen.findByText('Seeded reInspect01');
      const input = screen.getByLabelText('YouTube 视频链接');
      const link = '  ' + VIDEO_URL + '?list=abc  ';
      await user.click(input);
      await user.paste(link);
      const submit = () => user.click(screen.getByRole('button', { name: '解析' }));
      await submit();
      if (status !== 'cancelled') {
        const dialog = () => screen.getByRole('alertdialog', { name: '已有下载任务，是否再次下载' });
        await user.click(within(dialog()).getByRole('button', { name: '取消' }));
        expect(input).toHaveValue(link);
        expect(fakeYtDlp.calls.filter((c) => c.action === 'inspect')).toHaveLength(0);
        await submit();
        await user.click(within(dialog()).getByRole('button', { name: '再次下载' }));
      }
      await screen.findByText('Re-inspected Lecture');
      expect(input).toHaveValue('');
      await chooseOption(user, screen.getByRole('combobox', { name: '视频清晰度' }), /720p/);
      await user.click(input);
      await user.paste(VIDEO_URL);
      await submit();
      expect(input).toHaveValue('');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByRole('combobox', { name: '视频清晰度' })).toHaveTextContent('720p');
      expect(fakeYtDlp.calls.filter((c) => c.action === 'inspect')).toHaveLength(1);
    },
  );

  it('resets Video Quality and Subtitle Track to the defaults when the persisted Job reloads', async () => {
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: TWO_QUALITY_VIDEO_JSON }) }),
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('YouTube 视频链接'), VIDEO_URL);
    await user.click(screen.getByRole('button', { name: '解析' }));
    await screen.findByText('Re-inspected Lecture');

    const quality = () => screen.getByRole('combobox', { name: '视频清晰度' });
    const subtitle = () => screen.getByRole('combobox', { name: '字幕轨道' });
    expect(quality()).toHaveTextContent('1080p');
    expect(subtitle()).toHaveTextContent(/中文/);

    await chooseOption(user, quality(), /720p/);
    await chooseOption(user, subtitle(), /不下载字幕/);
    cleanup();
    render(<App apiBaseUrl={backend.baseUrl} />);
    await waitFor(() => expect(quality()).toHaveTextContent('1080p'));
    expect(subtitle()).toHaveTextContent(/中文/);
  });
});
