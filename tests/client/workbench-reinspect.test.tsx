import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { holdUntil, startGatedProxy } from '../helpers/gatedProxy.js';
import { createDeferred, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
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

  async function renderWorkbench(apiBaseUrl?: (baseUrl: string) => Promise<string>) {
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: TWO_QUALITY_VIDEO_JSON }) }),
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={apiBaseUrl ? await apiBaseUrl(backend.baseUrl) : backend.baseUrl} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('YouTube 视频链接'), VIDEO_URL);
    await user.click(screen.getByRole('button', { name: '解析' }));
    await screen.findByText('Re-inspected Lecture');
    return user;
  }

  it('resets Video Quality and Subtitle Track to the defaults when the same video is inspected again', async () => {
    const user = await renderWorkbench();
    const quality = () => screen.getByRole('combobox', { name: '视频清晰度' });
    const subtitle = () => screen.getByRole('combobox', { name: '字幕轨道' });
    expect(quality()).toHaveTextContent('1080p');
    expect(subtitle()).toHaveTextContent(/中文/);

    await chooseOption(user, quality(), /720p/);
    await chooseOption(user, subtitle(), /不下载字幕/);
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(() => expect(quality()).toHaveTextContent('1080p'));
    expect(subtitle()).toHaveTextContent(/中文/);
  });

  it('keeps a newer inspection when a Job created from the previous one finishes afterwards', async () => {
    const createGate = createDeferred();
    let jobCreated = false;
    const user = await renderWorkbench((baseUrl) =>
      startGatedProxy(rawServers, baseUrl, (req, res, forward) => {
        if (req.method !== 'POST' || req.url !== '/api/jobs') return false;
        holdUntil(createGate.promise, res, () => {
          forward();
          res.on('finish', () => {
            jobCreated = true;
          });
        });
        return true;
      }),
    );

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.clear(urlInput);
    await user.type(urlInput, `${VIDEO_URL}?t=1`);
    await user.click(screen.getByRole('button', { name: '解析' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '开始下载' })).not.toHaveAttribute('aria-busy'));

    createGate.resolve();
    await waitFor(() => expect(jobCreated).toBe(true));
    await screen.findByRole('region', { name: '任务列表' });
    await waitFor(() => expect(screen.getAllByText('Re-inspected Lecture').length).toBeGreaterThan(1));

    expect(screen.getByRole('region', { name: '视频解析预览' })).toBeInTheDocument();
    expect(urlInput).toHaveValue(`${VIDEO_URL}?t=1`);
  });
});
