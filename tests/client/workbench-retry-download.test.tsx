import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import type { Job } from '../../src/shared/types.js';
import { readJson } from '../helpers/companionExtension.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { makeEnglishTrack, makeSourceVideo, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

async function saveDeepSeekKey(harness: TestAppHarness, apiKey: string): Promise<void> {
  const res = await fetch(`${harness.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deepseek: { apiKey } }),
  });
  expect(res.status).toBe(200);
}

describe('Workbench: retry download', () => {
  const { harnesses } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('disables retry download on a failed non-Chinese Subtitle Job once the DeepSeek key is removed, and explains why', async () => {
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        download: () => ({ exitCode: 1, stderr: 'ERROR: HTTP Error 403: Forbidden' }),
      }),
    });
    harnesses.push(backend);
    await saveDeepSeekKey(backend, 'sk-retry-download');
    const res = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video: makeSourceVideo(), qualityHeight: 1080, subtitleTrack: makeEnglishTrack() }),
    });
    expect(res.status).toBe(201);
    const created = await readJson<Job>(res);
    await waitForJob(backend.baseUrl, created.id, (job) => job.status === 'download_failed');
    await saveDeepSeekKey(backend, '');

    render(<App apiBaseUrl={backend.baseUrl} />);

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(() => {
      expect(within(jobList).getByRole('button', { name: '重试下载' })).toBeDisabled();
    });
    expect(within(jobList).getByText(/尚未配置 DeepSeek API Key，无法翻译非中文字幕/)).toBeInTheDocument();
  });
});
