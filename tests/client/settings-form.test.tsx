import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/client/App.js';
import type { HostAdapter } from '../../src/server/hostAdapter.js';
import { createDeferred, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp } from '../helpers/testEnv.js';

describe('设置页表单', () => {
  const { harnesses } = trackLifecycleResources();

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  async function renderSettings(hostOverrides?: Partial<HostAdapter>) {
    const backend = await createTestApp({ hostOverrides });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir);
      expect(screen.getByText('2026.08.19')).toBeInTheDocument();
    });
    return backend;
  }

  const saveButton = () => screen.getByRole('button', { name: '保存设置' });

  it('describes inputs with their hints and the error that blocks saving', async () => {
    const user = userEvent.setup();
    await renderSettings();

    const downloadDir = screen.getByLabelText('默认下载路径');
    expect(downloadDir).toHaveAccessibleDescription(/应用数据目录/);

    await user.clear(downloadDir);
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());

    await waitFor(() => {
      expect(downloadDir).toBeInvalid();
      expect(downloadDir).toHaveAccessibleDescription(/请填写默认下载路径/);
    });
  });

  it('hides the DeepSeek API Key until toggled and keeps the clear-key hint', async () => {
    const user = userEvent.setup();
    const backend = await renderSettings();
    await backend.app.settingsStore.update({ deepseek: { apiKey: 'sk-saved-secret-1234' } });
    cleanup();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await screen.findByText('已配置');

    const apiKey = screen.getByLabelText('DeepSeek API Key');
    expect(apiKey).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: '显示 API Key' }));
    expect(apiKey).toHaveAttribute('type', 'text');

    await user.click(screen.getByRole('button', { name: '清除' }));
    expect(screen.getByLabelText('DeepSeek API Key')).toHaveAccessibleDescription(/将清除已保存的 DeepSeek API Key/);
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());
    await waitFor(() => {
      expect(screen.getByText('未配置')).toBeInTheDocument();
    });
  });

  it('expands the advanced DeepSeek options and reports the expanded state', async () => {
    const user = userEvent.setup();
    await renderSettings();

    const toggle = screen.getByRole('button', { name: /高级选项/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('DeepSeek Base URL')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('DeepSeek Base URL')).toHaveAccessibleDescription(/兼容 \/v1 中转地址/);
    expect(screen.getByLabelText('模型名称')).toHaveValue('deepseek-flash');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('confirms a successful save with a 设置已保存 toast that goes away on its own', async () => {
    await renderSettings();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());

    const region = await screen.findByRole('region', { name: '通知' });
    expect(await within(region).findByText('设置已保存')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(within(region).queryByText('设置已保存')).toBeNull();
  });

  it('shows a failed save inline instead of as a toast', async () => {
    const user = userEvent.setup();
    await renderSettings();

    const downloadDir = screen.getByLabelText('默认下载路径');
    await user.clear(downloadDir);
    await user.type(downloadDir, '   ');
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());

    expect(await within(screen.getByRole('main')).findByText('默认下载路径不能为空')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '通知' })).toBeNull();
  });

  it('ignores repeated 保存设置 presses while a save is in flight', async () => {
    const user = userEvent.setup();
    const gate = createDeferred();
    let gated = false;
    const backend = await renderSettings({
      async checkYtDlp(customPath) {
        if (gated) await gate.promise;
        return { available: true, version: '2026.08.19', resolvedPath: customPath || 'yt-dlp' };
      },
    });
    gated = true;
    const checksBefore = backend.hostCalls.checkYtDlpPaths.length;

    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());
    await waitFor(() => {
      expect(backend.hostCalls.checkYtDlpPaths.length).toBe(checksBefore + 1);
    });
    await user.click(saveButton());
    gate.resolve();

    const region = await screen.findByRole('region', { name: '通知' });
    expect(await within(region).findByText('设置已保存')).toBeInTheDocument();
    await waitFor(() => {
      expect(saveButton()).not.toHaveAttribute('aria-busy');
    });
    expect(backend.hostCalls.checkYtDlpPaths.length).toBe(checksBefore + 1);
    expect(within(region).getAllByText('设置已保存')).toHaveLength(1);
  });

  it('ignores repeated 选择文件夹 presses while the picker is open', async () => {
    const user = userEvent.setup();
    const gate = createDeferred<string | null>();
    const backend = await renderSettings({ pickFolder: () => gate.promise });

    const pick = screen.getByRole('button', { name: '选择文件夹' });
    expect(pick).toBeEnabled();
    await user.click(pick);
    await waitFor(() => {
      expect(backend.hostCalls.pickFolderInitialDirs).toHaveLength(1);
    });
    await user.click(pick);
    gate.resolve('E:\\Picked');

    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue('E:\\Picked');
      expect(pick).not.toHaveAttribute('aria-busy');
    });
    expect(backend.hostCalls.pickFolderInitialDirs).toHaveLength(1);
  });
});
