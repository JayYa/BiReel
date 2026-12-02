import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const binaryNotFound = async (customPath?: string) => ({
  available: false,
  version: null,
  resolvedPath: customPath || 'missing',
  error: '未找到可执行文件（ENOENT）',
});

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function stubClipboard(value: Partial<Clipboard> | undefined) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

function restoreClipboard() {
  if (originalClipboard) {
    Object.defineProperty(navigator, 'clipboard', originalClipboard);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
}

describe('SettingsPage copy-command feedback', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    restoreClipboard();
    window.getSelection()?.removeAllRanges();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function renderSettingsWithMissingBinaries() {
    const backend = await createTestApp({
      hostPlatform: createFakeHostPlatform('darwin'),
      hostOverrides: { checkYtDlp: binaryNotFound, checkFfmpeg: binaryNotFound },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(() => {
      expect(screen.getByText('brew install yt-dlp')).toBeInTheDocument();
    });
    expect(screen.getByText('brew install ffmpeg')).toBeInTheDocument();
  }

  function copyButtonFor(binary: string): HTMLElement {
    return within(screen.getByRole('region', { name: binary })).getByRole('button', { name: '复制命令' });
  }

  async function findToast(text: string): Promise<HTMLElement> {
    const region = await screen.findByRole('region', { name: '通知' });
    return within(region).findByText(text);
  }

  function toastRegionText(): string {
    return screen.queryByRole('region', { name: '通知' })?.textContent ?? '';
  }

  it('reports failure and selects the command when the Clipboard API is missing', async () => {
    stubClipboard(undefined);
    await renderSettingsWithMissingBinaries();

    expect(copyButtonFor('yt-dlp')).toBeEnabled();
    fireEvent.click(copyButtonFor('yt-dlp'));

    expect(await findToast('复制失败')).toBeInTheDocument();
    expect(toastRegionText()).not.toContain('已复制');
    expect(window.getSelection()?.toString()).toBe('brew install yt-dlp');
  });

  it('reports failure and selects the command when writeText rejects', async () => {
    const writeText = vi.fn<Clipboard['writeText']>().mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    stubClipboard({ writeText });
    await renderSettingsWithMissingBinaries();

    expect(copyButtonFor('ffmpeg')).toBeEnabled();
    fireEvent.click(copyButtonFor('ffmpeg'));

    expect(await findToast('复制失败')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith('brew install ffmpeg');
    expect(toastRegionText()).not.toContain('已复制');
    expect(window.getSelection()?.toString()).toBe('brew install ffmpeg');
  });

  it('reports success only after writeText resolves with the exact command', async () => {
    const writeText = vi.fn<Clipboard['writeText']>().mockResolvedValue(undefined);
    stubClipboard({ writeText });
    await renderSettingsWithMissingBinaries();

    expect(copyButtonFor('yt-dlp')).toBeEnabled();
    fireEvent.click(copyButtonFor('yt-dlp'));

    expect(await findToast('已复制')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('brew install yt-dlp');
    expect(toastRegionText()).not.toContain('复制失败');
  });

  it('shows one toast per copy when one command copies and another fails', async () => {
    const writeText = vi.fn<Clipboard['writeText']>(async (text) => {
      if (text === 'brew install ffmpeg') {
        throw new DOMException('denied', 'NotAllowedError');
      }
    });
    stubClipboard({ writeText });
    await renderSettingsWithMissingBinaries();

    expect(copyButtonFor('yt-dlp')).toBeEnabled();
    fireEvent.click(copyButtonFor('yt-dlp'));
    expect(await findToast('已复制')).toBeInTheDocument();

    expect(copyButtonFor('ffmpeg')).toBeEnabled();
    fireEvent.click(copyButtonFor('ffmpeg'));
    expect(await findToast('复制失败')).toBeInTheDocument();
    expect(await findToast('已复制')).toBeInTheDocument();
  });
});
