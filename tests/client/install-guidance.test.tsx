import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { binaryNotFound } from '../helpers/fakeManagedBinaries.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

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
      binaries: { ytDlp: binaryNotFound, ffmpeg: binaryNotFound },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(() => {
      expect(screen.getByText(/用发行版包管理器安装/)).toBeInTheDocument();
    });
    expect(screen.getByText('pipx install yt-dlp')).toBeInTheDocument();
    const copyButtons = screen.getAllByRole('button', { name: '复制命令' });
    expect(copyButtons).toHaveLength(1);
    const ffmpegGuide = screen.getByRole('region', { name: 'ffmpeg' });
    expect(within(ffmpegGuide).getByText(/用发行版包管理器安装/)).toBeInTheDocument();
    expect(within(ffmpegGuide).queryByRole('button')).toBeNull();
  });
});
