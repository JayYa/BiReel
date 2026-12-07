import fs from 'node:fs/promises';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createDeferred, extractOutputBase, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp } from '../helpers/testEnv.js';
import { clickWhenEnabled } from '../helpers/uiActions.js';

describe('Workbench: open Video Folder', () => {
  const { harnesses } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('offers an enabled open-folder button on a failed download that has a Video Folder', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        async download(call) {
          await fs.writeFile(`${extractOutputBase(call.argv)}.f137.mp4.part`, 'partial', 'utf8');
          return {
            exitCode: 1,
            stderr: 'ERROR: unable to download video data: HTTP Error 403: Forbidden',
          };
        },
      }),
    });
    harnesses.push(backend);

    const created = await createDownloadJob(backend.baseUrl);
    const failed = await waitForJob(backend.baseUrl, created.id, (job) => job.status === 'download_failed');

    render(<App apiBaseUrl={backend.baseUrl} />);

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(() => {
      expect(within(jobList).getByText('下载失败')).toBeInTheDocument();
    });
    const openBtn = within(jobList).getByRole('button', {
      name: '打开所在文件夹',
    });
    await clickWhenEnabled(user, openBtn);

    await waitFor(() => {
      expect(backend.desktopShellCalls.openedFolders).toEqual([failed.output.videoFolder]);
    });
  });

  it('keeps the open-folder button pending until the request settles and ignores repeat clicks', async () => {
    const user = userEvent.setup();
    const openGate = createDeferred<void>();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        async download(call) {
          await fs.writeFile(`${extractOutputBase(call.argv)}.f137.mp4.part`, 'partial', 'utf8');
          return {
            exitCode: 1,
            stderr: 'ERROR: unable to download video data: HTTP Error 403: Forbidden',
          };
        },
      }),
      desktopShell: {
        openFolder: () => openGate.promise,
      },
    });
    harnesses.push(backend);

    const created = await createDownloadJob(backend.baseUrl);
    await waitForJob(backend.baseUrl, created.id, (job) => job.status === 'download_failed');

    render(<App apiBaseUrl={backend.baseUrl} />);

    const jobList = screen.getByRole('region', { name: '任务列表' });
    const openBtn = await within(jobList).findByRole('button', {
      name: '打开所在文件夹',
    });
    await clickWhenEnabled(user, openBtn);
    await waitFor(() => {
      expect(backend.desktopShellCalls.openedFolders).toHaveLength(1);
    });
    expect(openBtn).toHaveAttribute('aria-busy', 'true');

    await user.click(openBtn);
    expect(backend.desktopShellCalls.openedFolders).toHaveLength(1);

    openGate.resolve();
    await waitFor(() => {
      expect(openBtn).not.toHaveAttribute('aria-busy');
    });
    expect(backend.desktopShellCalls.openedFolders).toHaveLength(1);
  });
});
