import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { instanceOf } from '../helpers/narrow.js';

describe('SettingsPage custom binary path placeholders follow the host platform', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it.each([
    ['win32', 'C:\\Tools\\yt-dlp.exe', 'C:\\Tools\\ffmpeg.exe'],
    ['darwin', '/opt/homebrew/bin/yt-dlp', '/opt/homebrew/bin/ffmpeg'],
    ['linux', '/usr/local/bin/yt-dlp', '/usr/bin/ffmpeg'],
  ] as const)('shows %s path examples', async (platform, ytDlpExample, ffmpegExample) => {
    const backend = await createTestApp({ hostPlatform: createFakeHostPlatform(platform) });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    const ytDlpInput = () => instanceOf(screen.getByLabelText('自定义 yt-dlp 路径（可选）'), HTMLInputElement);
    const ffmpegInput = () => instanceOf(screen.getByLabelText('自定义 ffmpeg 路径（可选）'), HTMLInputElement);
    await waitFor(() => {
      expect(ytDlpInput().placeholder).toContain(ytDlpExample);
      expect(ffmpegInput().placeholder).toContain(ffmpegExample);
    });
    if (platform !== 'win32') {
      expect(ytDlpInput().placeholder).not.toContain('.exe');
      expect(ffmpegInput().placeholder).not.toContain('.exe');
    }
  });
});
