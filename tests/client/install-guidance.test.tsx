import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { instanceOf } from '../helpers/narrow.js';

const missing = async (customPath?: string) => ({
  available: false,
  version: null,
  resolvedPath: customPath || 'missing',
  error: '未找到可执行文件（ENOENT）',
});

describe('SettingsPage install guidance for missing binaries', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('offers a copyable command for yt-dlp but only the distro hint for ffmpeg on linux', async () => {
    const backend = await createTestApp({
      hostPlatform: createFakeHostPlatform('linux'),
      hostOverrides: { checkYtDlp: missing, checkFfmpeg: missing },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(() => {
      expect(screen.getByText(/用发行版包管理器安装/)).toBeInTheDocument();
    });
    expect(screen.getByText('pipx install yt-dlp')).toBeInTheDocument();
    const copyButtons = screen.getAllByRole('button', { name: '复制命令' });
    expect(copyButtons).toHaveLength(1);
    const ffmpegGuide = instanceOf(
      screen.getByText(/用发行版包管理器安装/).closest('.install-guide'),
      HTMLElement,
      'ffmpeg install guide',
    );
    expect(within(ffmpegGuide).queryByRole('button')).toBeNull();
  });
});
