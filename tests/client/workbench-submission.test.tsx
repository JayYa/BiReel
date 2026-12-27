import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppStoreProvider } from '../../src/client/appStore/index.js';
import { WorkbenchPage } from '../../src/client/components/WorkbenchPage.js';
import { loadedStore } from '../helpers/appStoreHarness.js';
import { makeJob, makeSettings, makeSourceVideo } from '../helpers/fakeAppStoreApi.js';

describe('Workbench submission feedback', () => {
  afterEach(cleanup);

  it('keeps a late failure and retries it without touching the next URL', async () => {
    const { api, store } = await loadedStore();
    const user = userEvent.setup();
    render(
      <AppStoreProvider store={store}>
        <WorkbenchPage onNavigateSettings={vi.fn<() => void>()} />
      </AppStoreProvider>,
    );
    const input = screen.getByRole('textbox');
    const first = 'https://youtu.be/jlVid000001';
    const second = 'https://youtu.be/vidDemo0001';
    await user.paste(first);
    expect(input).toHaveFocus();
    expect(input).toHaveValue(first);
    await user.keyboard('{Enter}');
    const submit = screen.getByRole('button', { name: '解析' });
    expect(submit).toHaveAttribute('data-creating');
    expect(submit).toBeEnabled();
    expect(screen.getByText(/正在创建任务/)).toHaveClass('visually-hidden');
    await user.paste(second);
    api.createJob.last().reject(new Error('网络中断'));
    expect(await screen.findByRole('alert')).toHaveTextContent(first);
    expect(submit).not.toHaveAttribute('data-creating');
    expect(input).toHaveValue(second);
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(api.createJob.last().args[0]).toEqual({ url: first });
    expect(input).toHaveValue(second);
    api.createJob.last().reject(new Error('网络中断'));
    await screen.findByRole('alert');
    await user.clear(input);
    await user.click(screen.getByRole('button', { name: '编辑链接' }));
    expect(input).toHaveValue(first);
    expect(input).toHaveFocus();
  });

  it('locates an existing preview only after the user chooses to view it', async () => {
    const harness = await loadedStore({
      settings: makeSettings(),
      jobs: { jobs: [{ ...makeJob('job-vpc-1', 'inspected', 1), sourceVideo: makeSourceVideo() }], revision: 1 },
    });
    const user = userEvent.setup();
    render(
      <AppStoreProvider store={harness.store}>
        <WorkbenchPage onNavigateSettings={vi.fn<() => void>()} />
      </AppStoreProvider>,
    );
    const preview = await screen.findByRole('region', { name: '视频解析预览' });
    await user.paste('https://youtu.be/jlVid000001');
    await user.keyboard('{Enter}');
    const view = await screen.findByRole('button', { name: '查看' });
    expect(preview).not.toHaveFocus();
    expect(harness.api.createJob.calls).toHaveLength(0);
    await user.click(view);
    expect(preview).toHaveFocus();
  });
});
