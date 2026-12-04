import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { startGatedProxy } from '../helpers/gatedProxy.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp } from '../helpers/testEnv.js';
import { clickWhenEnabled } from '../helpers/uiActions.js';

const REJECTION = '任务状态已变化，请刷新后重试';

describe('Workbench: a failed Job Command shows its error on that Job card only', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('keeps the error on the rejected Job, leaves other Jobs alone, and clears it when the user asks to delete that Job', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({
          id: 'job-rejected',
          videoId: 'rejected001',
          title: 'Rejected Job',
          status: 'download_failed',
          errorMessage: '下载失败：网络错误',
          defaultDownloadDir,
        }),
        makeSeedJob({
          id: 'job-bystander',
          videoId: 'bystander01',
          title: 'Bystander Job',
          status: 'download_failed',
          errorMessage: '下载失败：网络错误',
          defaultDownloadDir,
        }),
      ],
    });
    harnesses.push(backend);
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.method !== 'POST' || !req.url?.endsWith('/job-rejected/retry-download')) return false;
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: REJECTION, code: 'JOB_CHANGED' }));
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} />);
    const jobList = screen.getByRole('region', { name: '任务列表' });
    const rejectedCard = await within(jobList).findByRole('article', { name: '任务 Rejected Job' });
    const bystanderCard = within(jobList).getByRole('article', { name: '任务 Bystander Job' });

    await clickWhenEnabled(user, within(rejectedCard).getByRole('button', { name: '重试下载' }));

    expect(await within(rejectedCard).findByText(REJECTION)).toBeInTheDocument();
    expect(within(bystanderCard).queryByText(REJECTION)).not.toBeInTheDocument();

    await clickWhenEnabled(user, within(rejectedCard).getByRole('button', { name: '删除' }));

    await waitFor(() => {
      expect(within(rejectedCard).queryByText(REJECTION)).not.toBeInTheDocument();
    });
  });
});
