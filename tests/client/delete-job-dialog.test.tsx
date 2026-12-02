import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { createDeferred, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { holdUntil, startGatedProxy } from '../helpers/gatedProxy.js';
import { createTestApp } from '../helpers/testEnv.js';

function createBackendWithJob() {
  return createTestApp({
    jobs: ({ defaultDownloadDir }) => [
      makeSeedJob({ id: 'job-del-1', videoId: 'delDialog01', title: 'Dialog Target', defaultDownloadDir }),
    ],
  });
}

describe('Delete Job dialog', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('keeps focus inside the dialog and returns it to the delete button on Escape', async () => {
    const user = userEvent.setup();
    const backend = await createBackendWithJob();
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);
    const jobList = screen.getByRole('region', { name: '任务列表' });
    const deleteButton = await within(jobList).findByRole('button', { name: '删除' });
    expect(deleteButton).toBeEnabled();
    await user.click(deleteButton);

    const dialog = await screen.findByRole('alertdialog', { name: '删除任务记录' });
    await waitFor(() =>
      expect(dialog).toContainElement(document.activeElement instanceof HTMLElement ? document.activeElement : null),
    );
    for (let i = 0; i < 5; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    }

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(within(jobList).getByRole('button', { name: '删除' })).toHaveFocus();
    expect(within(jobList).getByText('Dialog Target')).toBeInTheDocument();
  });

  it('ignores Escape and repeat confirms while the delete request is in flight', async () => {
    const user = userEvent.setup();
    const backend = await createBackendWithJob();
    harnesses.push(backend);
    const gate = createDeferred();
    const deleteRequests: string[] = [];
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res, forward) => {
      if (req.method !== 'DELETE') return false;
      deleteRequests.push(req.url ?? '');
      holdUntil(gate.promise, res, forward);
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} />);
    const jobList = screen.getByRole('region', { name: '任务列表' });
    await user.click(await within(jobList).findByRole('button', { name: '删除' }));

    const dialog = await screen.findByRole('alertdialog', { name: '删除任务记录' });
    const confirm = within(dialog).getByRole('button', { name: '确认删除' });
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(deleteRequests).toHaveLength(1));

    await user.keyboard('{Escape}');
    await user.click(confirm);
    expect(screen.getByRole('alertdialog', { name: '删除任务记录' })).toBeInTheDocument();
    expect(deleteRequests).toHaveLength(1);

    gate.resolve();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(within(jobList).queryByText('Dialog Target')).not.toBeInTheDocument());
    expect(deleteRequests).toHaveLength(1);
  });

  it('shows the delete failure inside the dialog and keeps the Job', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({
          id: 'job-del-2',
          videoId: 'delDialog02',
          title: 'Unsafe Folder Job',
          defaultDownloadDir,
          videoFolder: defaultDownloadDir,
        }),
      ],
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);
    const jobList = screen.getByRole('region', { name: '任务列表' });
    await user.click(await within(jobList).findByRole('button', { name: '删除' }));

    const dialog = await screen.findByRole('alertdialog', { name: '删除任务记录' });
    await user.click(within(dialog).getByRole('checkbox', { name: /同时删除本地文件夹/ }));
    const confirm = within(dialog).getByRole('button', { name: '确认删除' });
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    expect(await within(dialog).findByText(/已阻止删除磁盘目录/)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog', { name: '删除任务记录' })).toBeInTheDocument();
    expect(within(jobList).getByText('Unsafe Folder Job')).toBeInTheDocument();
  });
});
