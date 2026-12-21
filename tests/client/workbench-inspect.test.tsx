import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { COMPANION_EXTENSION_ORIGIN } from '../../src/server/companionExtension.js';
import { createFakeYtDlp, NO_SUBTITLE_VIDEO_JSON } from '../helpers/fakeYtDlp.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { instanceOf } from '../helpers/narrow.js';
import { createDeferred } from '../helpers/lifecycleJobs.js';
import { clickWhenEnabled } from '../helpers/uiActions.js';
import { chooseOption, readOptionNames } from '../helpers/uiSelect.js';

const RICH_VIDEO_JSON = JSON.stringify({
  id: 'dQw4w9WgXcQ',
  title: 'How Modern Browsers Render Web Pages',
  channel: 'Web Internals',
  thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
  duration: 754,
  language: 'en',
  formats: [
    { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 12_000_000 },
    { format_id: '313', ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 2160, fps: 60, filesize: 320_000_000 },
    {
      format_id: '137',
      ext: 'mp4',
      vcodec: 'avc1.640028',
      acodec: 'none',
      height: 1080,
      fps: 30,
      filesize: 90_000_000,
    },
    {
      format_id: '299',
      ext: 'mp4',
      vcodec: 'avc1.64002a',
      acodec: 'none',
      height: 1080,
      fps: 60,
      filesize: 130_000_000,
    },
    { format_id: '298', ext: 'mp4', vcodec: 'avc1.4d4020', acodec: 'none', height: 720, fps: 60, filesize: 55_000_000 },
  ],
  subtitles: {
    en: [{ ext: 'vtt', name: 'English' }],
    'zh-Hant': [{ ext: 'vtt', name: 'Chinese (Traditional)' }],
  },
  automatic_captions: {
    'en-orig': [{ ext: 'vtt', name: 'English (Original)' }],
    'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
    ja: [{ ext: 'vtt', name: 'Japanese' }],
  },
});

describe('Workbench video inspect & preview card UI', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('cancels queued and running placeholders without starting the queued process', async () => {
    const user = userEvent.setup();
    const gate = createDeferred<void>();
    const fakeYtDlp = createFakeYtDlp({
      async inspect(_, ctx) {
        await Promise.race([gate.promise, ctx.waitForAbort()]);
        return { stdout: NO_SUBTITLE_VIDEO_JSON };
      },
    });
    const backend = await createTestApp({ fakeYtDlp });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    try {
      for (const n of [1, 2, 3, 4]) {
        const input = screen.getByLabelText('YouTube 视频链接');
        await user.click(input);
        await user.paste('https://youtu.be/snapVid000' + n);
        await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
        await screen.findByText('snapVid000' + n);
      }
      await screen.findByText('等待解析');
      for (const n of [4, 1]) {
        const input = screen.getByLabelText('YouTube 视频链接');
        await user.click(input);
        await user.paste('https://www.youtube.com/watch?v=snapVid000' + n);
        await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
        expect(input).toHaveValue('');
        expect(screen.getAllByRole('article')).toHaveLength(4);
      }
      for (const n of [4, 1, 2, 3]) {
        const card = screen.getByRole('article', { name: 'snapVid000' + n });
        expect(card).toHaveTextContent(n === 4 ? '等待解析' : '解析中');
        await user.click(within(card).getByRole('button', { name: '取消' }));
        await waitFor(() => expect(card).not.toBeInTheDocument());
      }
      expect(fakeYtDlp.calls.filter((c) => c.action === 'inspect')).toHaveLength(3);
    } finally {
      gate.resolve();
    }
  });

  it.each(['card', 'link'])('retries a failed video in place via %s and clears the failure guidance', async (via) => {
    const user = userEvent.setup();
    const fakeYtDlp = createFakeYtDlp({
      inspect: () => ({ exitCode: 1, stderr: 'ERROR: Sign in to confirm you’re not a bot' }),
    });
    const backend = await createTestApp({ fakeYtDlp });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://youtu.be/dQw4w9WgXcQ');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
    await screen.findByText('解析失败');
    const card = within(screen.getByRole('article', { name: 'dQw4w9WgXcQ' }));
    expect(card.getByRole('alert')).toHaveTextContent(/登录或人机验证/);
    expect(card.getByRole('button', { name: '前往设置' })).toBeEnabled();
    fakeYtDlp.on('inspect', () => ({ stdout: NO_SUBTITLE_VIDEO_JSON }));
    await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://youtu.be/jNQXAC9IVRw');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
    await screen.findByText('Silent Nature Footage');
    fakeYtDlp.on('inspect', () => ({ stdout: RICH_VIDEO_JSON }));
    if (via === 'card') await clickWhenEnabled(user, card.getByRole('button', { name: '重试解析' }));
    else {
      const input = screen.getByLabelText('YouTube 视频链接');
      await user.type(input, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
      await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
      expect(input).toHaveValue('');
    }
    expect(await screen.findByText('How Modern Browsers Render Web Pages')).toBeInTheDocument();
    expect(screen.queryByText('解析失败')).not.toBeInTheDocument();
    const previews = screen.getAllByRole('region', { name: '视频解析预览' });
    expect(previews).toHaveLength(2);
    expect(previews[0]).toHaveTextContent('Silent Nature Footage');
    expect(previews[1]).toHaveTextContent('How Modern Browsers Render Web Pages');
  });

  it('inspects a URL with list=, renders preview card with 1080p default, distinguishes manual/auto tracks, and updates live translation mode hints', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: RICH_VIDEO_JSON }) }),
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLtest123&index=2');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText('How Modern Browsers Render Web Pages')).toBeInTheDocument();
    });
    const thumb = instanceOf(
      screen.getByRole('img', { name: 'How Modern Browsers Render Web Pages' }),
      HTMLImageElement,
    );
    expect(thumb.src).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg');
    expect(screen.getAllByText('12:34').length).toBeGreaterThan(0);
    expect(screen.getByText(/已忽略.*播放列表/)).toBeInTheDocument();

    const qualitySelect = screen.getByRole('combobox', { name: '视频清晰度' });
    expect(qualitySelect).toHaveTextContent('1080p');
    const qualityOptionTexts = await readOptionNames(user, qualitySelect);
    expect(qualityOptionTexts).toHaveLength(3);
    expect(qualityOptionTexts[1]).toContain('1080p');
    expect(qualityOptionTexts[1]).toContain('60fps');
    expect(qualityOptionTexts[1]).toContain('MB');

    const subtitleSelect = screen.getByRole('combobox', { name: '字幕轨道' });
    expect(subtitleSelect).toHaveTextContent(/人工.*\(en\)/);
    const subOptionTexts = await readOptionNames(user, subtitleSelect);
    expect(subOptionTexts.some((t) => t.includes('人工') && t.includes('en'))).toBe(true);
    expect(subOptionTexts.some((t) => t.includes('自动') && t.includes('ja'))).toBe(true);
    expect(subOptionTexts.some((t) => t.includes('不下载字幕'))).toBe(true);

    const translationHint = screen.getByRole('status', { name: '字幕处理模式提示' });
    expect(translationHint).toHaveTextContent(/DeepSeek.*双语.*\.ass/);

    await chooseOption(user, subtitleSelect, /人工.*\(zh-Hant\)/);
    expect(translationHint).toHaveTextContent(/直接下载.*跳过.*翻译/);

    await chooseOption(user, subtitleSelect, /自动生成.*\(zh-Hans\)/);
    expect(translationHint).toHaveTextContent(/直接下载.*跳过.*翻译/);

    await chooseOption(user, subtitleSelect, /不下载字幕/);
    expect(translationHint).toHaveTextContent(/只下载视频/);
  });

  it('defaults subtitle selection to 不下载字幕 when the video has no subtitles and shows Chinese errors for invalid URLs', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: NO_SUBTITLE_VIDEO_JSON }) }),
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    const urlInput = screen.getByLabelText('YouTube 视频链接');

    await user.type(urlInput, 'https://www.bilibili.com/video/BV1xx411c7mD');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(urlInput).toHaveAccessibleDescription(/仅支持 YouTube/);
    });

    await user.clear(urlInput);
    await user.type(urlInput, 'https://youtu.be/jNQXAC9IVRw');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText('Silent Nature Footage')).toBeInTheDocument();
    });

    expect(screen.getByRole('combobox', { name: '视频清晰度' })).toHaveTextContent('720p');
    expect(screen.getByRole('combobox', { name: '字幕轨道' })).toHaveTextContent(/不下载字幕/);
    expect(screen.getByRole('status', { name: '字幕处理模式提示' })).toHaveTextContent(/只下载视频/);
  });

  it('shows the failure message and the next-step hint separately when yt-dlp hits a bot check', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: () => ({
          stderr: "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot.\n",
          exitCode: 1,
        }),
      }),
    });
    harnesses.push(backend);
    await backend.app.settingsStore.receiveSyncedCookiesPush(COMPANION_EXTENSION_ORIGIN, {
      cookies: [{ domain: '.youtube.com', path: '/', name: 'SID', value: 'expired', secure: true, httpOnly: true }],
    });
    await backend.app.settingsStore.update({ cookieSource: { mode: 'extension' } });

    render(<App apiBaseUrl={backend.baseUrl} />);
    await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://youtu.be/dQw4w9WgXcQ');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));

    await screen.findByText('解析失败');
    const message = screen.getByText(/登录或人机验证/);
    const hint = screen.getByText(/重新登录 YouTube.*「立即同步」/);
    expect(message).not.toBe(hint);
    expect(message).not.toHaveTextContent('立即同步');
  });

  it.each([
    [
      'yt-dlp is missing',
      { mode: 'none' },
      () => {
        throw Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' });
      },
      /未检测到 yt-dlp/,
    ],
    [
      'Synced Cookies were never synced',
      { mode: 'extension' },
      () => ({ stdout: NO_SUBTITLE_VIDEO_JSON }),
      /尚未从配套扩展同步/,
    ],
    [
      'YouTube asks to sign in',
      { mode: 'none' },
      () => ({ stderr: "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot.\n", exitCode: 1 }),
      /登录或人机验证/,
    ],
  ] as const)('offers 前往设置 under the inspect error when %s', async (_name, cookieSource, inspect, message) => {
    const user = userEvent.setup();
    const backend = await createTestApp({ fakeYtDlp: createFakeYtDlp({ inspect }) });
    harnesses.push(backend);
    await backend.app.settingsStore.update({ cookieSource });

    render(<App apiBaseUrl={backend.baseUrl} />);
    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput, 'https://youtu.be/dQw4w9WgXcQ');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));

    await waitFor(() =>
      expect(within(screen.getByRole('region', { name: '任务列表' })).getByRole('alert')).toHaveTextContent(message),
    );
    await user.click(screen.getByRole('button', { name: /前往设置/ }));
    expect(await screen.findByLabelText('默认下载路径')).toBeInTheDocument();
  });

  it('does not offer 前往设置 when the video is unavailable', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: () => ({ stderr: 'ERROR: [youtube] dQw4w9WgXcQ: Video unavailable\n', exitCode: 1 }),
      }),
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);
    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput, 'https://youtu.be/dQw4w9WgXcQ');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));

    await waitFor(() =>
      expect(within(screen.getByRole('region', { name: '任务列表' })).getByRole('alert')).toHaveTextContent(
        /无法访问该视频/,
      ),
    );
    expect(screen.queryByRole('button', { name: /前往设置/ })).not.toBeInTheDocument();
    const card = screen.getByRole('article', { name: 'dQw4w9WgXcQ' });
    await user.click(within(card).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps 解析 available and rejects empty submissions during inspection', async () => {
    const user = userEvent.setup();
    const inspectGate = createDeferred<void>();
    const fakeYtDlp = createFakeYtDlp({
      inspect: async () => {
        await inspectGate.promise;
        return { stdout: NO_SUBTITLE_VIDEO_JSON };
      },
    });
    const backend = await createTestApp({ fakeYtDlp });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);
    await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://youtu.be/jNQXAC9IVRw');
    const inspectButton = screen.getByRole('button', { name: '解析' });
    await clickWhenEnabled(user, inspectButton);

    await waitFor(() => {
      expect(fakeYtDlp.calls.filter((call) => call.action === 'inspect')).toHaveLength(1);
    });
    expect(inspectButton).toBeEnabled();
    await clickWhenEnabled(user, inspectButton);
    await user.type(screen.getByLabelText('YouTube 视频链接'), '{Enter}');

    inspectGate.resolve();
    expect(await screen.findByText('Silent Nature Footage')).toBeInTheDocument();
    expect(inspectButton).not.toHaveAttribute('aria-busy');
    expect(fakeYtDlp.calls.filter((call) => call.action === 'inspect')).toHaveLength(1);
  });

  it('inspects the URL when Enter is pressed in the link input', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: NO_SUBTITLE_VIDEO_JSON }) }),
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '解析' })).toBeEnabled());
    await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://youtu.be/jNQXAC9IVRw{Enter}');

    expect(await screen.findByText('Silent Nature Footage')).toBeInTheDocument();
  });
});
