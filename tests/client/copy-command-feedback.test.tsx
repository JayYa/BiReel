import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { instanceOf, required } from '../helpers/narrow.js';

const missing = async (customPath?: string) => ({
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
      hostOverrides: { checkYtDlp: missing, checkFfmpeg: missing },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(() => {
      expect(screen.getByText('brew install yt-dlp')).toBeInTheDocument();
    });
    expect(screen.getByText('brew install ffmpeg')).toBeInTheDocument();
  }

  function copyButtonFor(command: string): HTMLElement {
    const box = required(screen.getByText(command).closest('.command-box'), `command box for ${command}`);
    return instanceOf(box.querySelector('button'), HTMLElement, `copy button for ${command}`);
  }

  it('reports failure and selects the command when the Clipboard API is missing', async () => {
    stubClipboard(undefined);
    await renderSettingsWithMissingBinaries();

    const button = copyButtonFor('brew install yt-dlp');
    expect(button).toBeEnabled();
    fireEvent.click(button);

    await waitFor(() => {
      expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('复制失败');
    });
    expect(screen.queryByText('已复制')).toBeNull();
    expect(window.getSelection()?.toString()).toBe('brew install yt-dlp');
    expect(copyButtonFor('brew install ffmpeg')).toHaveTextContent('复制命令');
  });

  it('reports failure and selects the command when writeText rejects', async () => {
    const writeText = vi.fn<Clipboard['writeText']>().mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    stubClipboard({ writeText });
    await renderSettingsWithMissingBinaries();

    const button = copyButtonFor('brew install ffmpeg');
    expect(button).toBeEnabled();
    fireEvent.click(button);

    await waitFor(() => {
      expect(copyButtonFor('brew install ffmpeg')).toHaveTextContent('复制失败');
    });
    expect(writeText).toHaveBeenCalledWith('brew install ffmpeg');
    expect(screen.queryByText('已复制')).toBeNull();
    expect(window.getSelection()?.toString()).toBe('brew install ffmpeg');
    expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('复制命令');
  });

  it('reports success only after writeText resolves with the exact command', async () => {
    const writeText = vi.fn<Clipboard['writeText']>().mockResolvedValue(undefined);
    stubClipboard({ writeText });
    await renderSettingsWithMissingBinaries();

    const button = copyButtonFor('brew install yt-dlp');
    expect(button).toBeEnabled();
    fireEvent.click(button);

    await waitFor(() => {
      expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('已复制');
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('brew install yt-dlp');
    expect(screen.queryByText('复制失败')).toBeNull();
    expect(copyButtonFor('brew install ffmpeg')).toHaveTextContent('复制命令');
  });

  it('returns the success label to the default after two seconds', async () => {
    stubClipboard({ writeText: vi.fn<Clipboard['writeText']>().mockResolvedValue(undefined) });
    await renderSettingsWithMissingBinaries();

    expect(copyButtonFor('brew install yt-dlp')).toBeEnabled();
    fireEvent.click(copyButtonFor('brew install yt-dlp'));
    await waitFor(() => {
      expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('已复制');
    });
    await waitFor(() => {
      expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('复制命令');
    });
  });

  it('returns the failure label to the default after two seconds', async () => {
    stubClipboard(undefined);
    await renderSettingsWithMissingBinaries();

    expect(copyButtonFor('brew install yt-dlp')).toBeEnabled();
    fireEvent.click(copyButtonFor('brew install yt-dlp'));
    await waitFor(() => {
      expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('复制失败');
    });
    await waitFor(() => {
      expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('复制命令');
    });
  });

  it('keeps the success label on one box when another box fails to copy', async () => {
    const writeText = vi.fn<Clipboard['writeText']>(async (text) => {
      if (text === 'brew install ffmpeg') {
        throw new DOMException('denied', 'NotAllowedError');
      }
    });
    stubClipboard({ writeText });
    await renderSettingsWithMissingBinaries();

    expect(copyButtonFor('brew install yt-dlp')).toBeEnabled();
    fireEvent.click(copyButtonFor('brew install yt-dlp'));
    await waitFor(() => {
      expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('已复制');
    });

    expect(copyButtonFor('brew install ffmpeg')).toBeEnabled();
    fireEvent.click(copyButtonFor('brew install ffmpeg'));
    await waitFor(() => {
      expect(copyButtonFor('brew install ffmpeg')).toHaveTextContent('复制失败');
    });
    expect(copyButtonFor('brew install yt-dlp')).toHaveTextContent('已复制');
  });
});
