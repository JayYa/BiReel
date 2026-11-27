// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

/** Waits until App has loaded both settings and the health check. */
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
      await harnesses.pop()!.cleanup();
    }
  });

  it('disables 选择文件夹 and asks for manual entry when the health check reports no picker', async () => {
    const backend = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          return { available: false, tool: null };
        },
      },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await waitForSettingsHydration(backend);

    expect(screen.getByRole('button', { name: '选择文件夹' })).toBeDisabled();
    expect(screen.getByText(/请手动输入路径/)).toBeInTheDocument();
    expect(backend.hostCalls.pickFolderInitialDirs).toEqual([]);
  });

  it('keeps 选择文件夹 enabled when a picker is available', async () => {
    const backend = await createTestApp();
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await waitForSettingsHydration(backend);

    expect(screen.getByRole('button', { name: '选择文件夹' })).toBeEnabled();
    expect(screen.queryByText(/请手动输入路径/)).not.toBeInTheDocument();
  });
});
