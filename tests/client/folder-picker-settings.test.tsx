// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('设置页文件夹选择器可用性', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('disables 选择文件夹 and asks for manual entry when the health check reports no picker', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          return { available: false, tool: null };
        },
      },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);
    await user.click(screen.getByRole('button', { name: '设置' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '选择文件夹' })).toBeDisabled();
    });
    expect(screen.getByText(/请手动输入路径/)).toBeInTheDocument();
    expect(backend.hostCalls.pickFolderInitialDirs).toEqual([]);
  });

  it('keeps 选择文件夹 enabled when a picker is available', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);
    await user.click(screen.getByRole('button', { name: '设置' }));

    await waitFor(() => {
      expect(screen.getByText('2026.08.19')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: '选择文件夹' })).toBeEnabled();
    expect(screen.queryByText(/请手动输入路径/)).not.toBeInTheDocument();
  });
});
