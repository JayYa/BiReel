import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import type { FolderPickerAvailability } from '../../src/shared/types.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { clickWhenEnabled } from '../helpers/uiActions.js';

async function waitForSettingsHydration(backend: TestAppHarness): Promise<void> {
  await waitFor(() => {
    expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir);
    expect(screen.getByText('2026.08.19')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
  });
}

describe('设置页文件夹选择器可用性', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function startBackend(folderPicker: () => FolderPickerAvailability) {
    const checks = { count: 0 };
    const backend = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          checks.count += 1;
          return folderPicker();
        },
      },
    });
    harnesses.push(backend);
    return { backend, checks };
  }

  it('disables 选择文件夹 and asks for manual entry when no folder picker is available', async () => {
    const { backend } = await startBackend(() => ({ available: false, tool: null }));

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await waitForSettingsHydration(backend);

    await waitFor(() => expect(screen.getByRole('button', { name: '选择文件夹' })).toBeDisabled());
    expect(screen.getByText(/请手动输入路径/)).toBeInTheDocument();
    expect(backend.hostCalls.pickFolderInitialDirs).toEqual([]);
  });

  it('shows the folder picker as unavailable under 其他检测 in the environment check card', async () => {
    const user = userEvent.setup();
    const { backend } = await startBackend(() => ({ available: false, tool: null }));

    render(<App apiBaseUrl={backend.baseUrl} />);
    await user.hover(await screen.findByRole('button', { name: '翻译未配置' }));
    const card = await screen.findByRole('region', { name: '环境检查详情' });

    await waitFor(() =>
      expect(within(card).getByRole('listitem', { name: '文件夹选择器' })).toHaveTextContent('不可用'),
    );
  });

  it('checks the folder picker on load and on 重新检测, but not when saving settings', async () => {
    const user = userEvent.setup();
    let folderPicker: FolderPickerAvailability = { available: false, tool: null };
    const { backend, checks } = await startBackend(() => folderPicker);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await waitForSettingsHydration(backend);
    await waitFor(() => expect(screen.getByRole('button', { name: '选择文件夹' })).toBeDisabled());
    expect(checks.count).toBe(1);

    folderPicker = { available: true, tool: 'zenity' };
    await user.click(screen.getByRole('button', { name: '重新检测' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '选择文件夹' })).toBeEnabled();
      expect(backend.hostCalls.checkYtDlpPaths).toHaveLength(2);
    });
    expect(checks.count).toBe(2);

    await clickWhenEnabled(user, screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByText('设置已保存')).toBeInTheDocument();
    await waitFor(() => {
      expect(backend.hostCalls.checkYtDlpPaths).toHaveLength(3);
      expect(screen.getByRole('button', { name: '保存设置' })).not.toHaveAttribute('aria-busy', 'true');
    });
    expect(checks.count).toBe(2);
  });
});
