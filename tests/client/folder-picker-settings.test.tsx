import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { expandSettingsChecklist } from '../helpers/uiActions.js';
import { App } from '../../src/client/App.js';
import { FolderPickerUnavailableError } from '../../src/server/desktopShell/index.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

async function waitForSettingsHydration(backend: TestAppHarness): Promise<void> {
  await waitFor(() => {
    expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir);
    expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
  });
}

describe('设置页选择文件夹失败', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function startBackend(pickFolder: () => Promise<string | null>) {
    const backend = await createTestApp({ desktopShell: { pickFolder } });
    harnesses.push(backend);
    return backend;
  }

  it('keeps 选择文件夹 enabled and shows the manual-entry hint inside 下载与数据目录 until the path is edited', async () => {
    const user = userEvent.setup();
    const backend = await startBackend(async () => {
      throw new FolderPickerUnavailableError();
    });

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await waitForSettingsHydration(backend);

    const section = screen.getByRole('region', { name: '下载与数据目录' });
    const pickButton = within(section).getByRole('button', { name: '选择文件夹' });
    expect(pickButton).toBeEnabled();
    await user.click(pickButton);

    expect(await within(section).findByRole('alert')).toHaveTextContent('请手动输入路径');
    expect(screen.getAllByText(/请手动输入路径/)).toHaveLength(1);
    expect(pickButton).toBeEnabled();

    await user.type(within(section).getByLabelText('默认下载路径'), 'x');
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears the hint when 选择文件夹 is retried and succeeds', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const backend = await startBackend(async () => {
      attempts += 1;
      if (attempts === 1) throw new FolderPickerUnavailableError();
      return 'D:\\Media\\Picked';
    });

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await waitForSettingsHydration(backend);

    const section = screen.getByRole('region', { name: '下载与数据目录' });
    const pickButton = within(section).getByRole('button', { name: '选择文件夹' });
    await user.click(pickButton);
    expect(await within(section).findByRole('alert')).toHaveTextContent('请手动输入路径');

    await user.click(pickButton);
    await waitFor(() => expect(within(section).getByLabelText('默认下载路径')).toHaveValue('D:\\Media\\Picked'));
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('warms up the folder picker when entering the Settings tab, not while on Workbench', async () => {
    const user = userEvent.setup();
    const backend = await startBackend(async () => null);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="workbench" />);
    await waitFor(() => expect(screen.getByRole('button', { name: '设置' })).toBeEnabled());
    expect(backend.desktopShellCalls.warmupFolderPickerCount).toBe(0);

    await user.click(screen.getByRole('button', { name: '设置' }));
    await waitFor(() => expect(backend.desktopShellCalls.warmupFolderPickerCount).toBe(1));
  });
});
