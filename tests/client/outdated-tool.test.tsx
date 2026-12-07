import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { saveDeepSeekKey } from '../helpers/deepSeekSettings.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

function ffmpegReporting(version: () => string) {
  return async (customPath?: string) => ({ available: true, version: version(), resolvedPath: customPath || 'ffmpeg' });
}

const outdatedFfmpeg = ffmpegReporting(() => '4.4.2');

describe('Outdated Tool in the Environment Check', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function startBackend(options: Parameters<typeof createTestApp>[0]): Promise<TestAppHarness> {
    const backend = await createTestApp(options);
    harnesses.push(backend);
    return backend;
  }

  function expectSettingsPageOpen() {
    const settings = within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '设置' });
    expect(settings).toHaveAttribute('aria-current', 'page');
  }

  it('shows 工具可更新 over 翻译未配置 for an outdated ffmpeg and opens settings on click', async () => {
    const user = userEvent.setup();
    const backend = await startBackend({ hostOverrides: { checkFfmpeg: outdatedFfmpeg } });
    render(<App apiBaseUrl={backend.baseUrl} />);

    await user.click(await screen.findByRole('button', { name: '工具可更新' }));

    expectSettingsPageOpen();
    expect(screen.queryByRole('button', { name: '翻译未配置' })).not.toBeInTheDocument();
  });

  it('keeps 环境待配置 when yt-dlp is missing even though ffmpeg is outdated', async () => {
    const backend = await startBackend({
      hostOverrides: {
        checkFfmpeg: outdatedFfmpeg,
        async checkYtDlp() {
          return { available: false, version: null, resolvedPath: 'yt-dlp', error: 'not found' };
        },
      },
    });
    render(<App apiBaseUrl={backend.baseUrl} />);

    expect(await screen.findByRole('button', { name: '环境待配置' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '工具可更新' })).not.toBeInTheDocument();
  });

  it('lists the outdated ffmpeg with its minimum version in the badge card', async () => {
    const user = userEvent.setup();
    const backend = await startBackend({ hostOverrides: { checkFfmpeg: outdatedFfmpeg } });
    await saveDeepSeekKey(backend, 'sk-outdated-test-key');
    render(<App apiBaseUrl={backend.baseUrl} />);

    await user.hover(await screen.findByRole('button', { name: '工具可更新' }));
    const card = await screen.findByRole('region', { name: '环境检查详情' });

    const ffmpeg = within(card).getByRole('listitem', { name: 'ffmpeg' });
    expect(within(ffmpeg).getByRole('img', { name: '可更新' })).toBeInTheDocument();
    expect(ffmpeg).toHaveTextContent('4.4.2');
    expect(ffmpeg).toHaveTextContent('最低版本 5.0');
    const ytDlp = within(card).getByRole('listitem', { name: 'yt-dlp' });
    expect(within(ytDlp).getByRole('img', { name: '通过' })).toBeInTheDocument();
  });

  it('shows the current and minimum version with a copyable upgrade command on the settings page', async () => {
    const backend = await startBackend({
      hostPlatform: createFakeHostPlatform('win32'),
      hostOverrides: { checkFfmpeg: outdatedFfmpeg },
    });
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    const ffmpeg = await screen.findByRole('region', { name: 'ffmpeg' });
    expect(await within(ffmpeg).findByText('可更新')).toBeInTheDocument();
    expect(ffmpeg).toHaveTextContent('当前版本 4.4.2');
    expect(ffmpeg).toHaveTextContent('最低版本 5.0');
    expect(within(ffmpeg).getByText('winget upgrade Gyan.FFmpeg')).toBeInTheDocument();
    expect(within(ffmpeg).getByRole('button', { name: '复制命令' })).toBeInTheDocument();
    expect(ffmpeg).toHaveTextContent('如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级。');
    const ytDlp = screen.getByRole('region', { name: 'yt-dlp' });
    expect(within(ytDlp).queryByRole('button', { name: '复制命令' })).not.toBeInTheDocument();
  });

  it('gives only the distro package manager hint, without a copy button, for an outdated ffmpeg on linux', async () => {
    const backend = await startBackend({
      hostPlatform: createFakeHostPlatform('linux'),
      hostOverrides: { checkFfmpeg: outdatedFfmpeg },
    });
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    const ffmpeg = await screen.findByRole('region', { name: 'ffmpeg' });
    expect(await within(ffmpeg).findByText(/用发行版包管理器升级/)).toBeInTheDocument();
    expect(within(ffmpeg).queryByRole('button')).toBeNull();
  });

  it('flips the badge to 环境就绪 after upgrading ffmpeg and pressing 重新检测', async () => {
    const user = userEvent.setup();
    let ffmpegVersion = '4.4.2';
    const backend = await startBackend({ hostOverrides: { checkFfmpeg: ffmpegReporting(() => ffmpegVersion) } });
    await saveDeepSeekKey(backend, 'sk-outdated-test-key');
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    expect(await screen.findByRole('button', { name: '工具可更新' })).toBeInTheDocument();

    ffmpegVersion = '7.1.1';
    await user.click(screen.getByRole('button', { name: '重新检测' }));

    expect(await screen.findByRole('button', { name: '环境就绪' })).toBeInTheDocument();
    const ffmpeg = screen.getByRole('region', { name: 'ffmpeg' });
    expect(within(ffmpeg).queryByText('可更新')).not.toBeInTheDocument();
  });

  describe('yt-dlp behind the latest release', () => {
    function ytDlpReporting(version: () => string) {
      return async (customPath?: string) => ({
        available: true,
        version: version(),
        resolvedPath: customPath || 'yt-dlp',
      });
    }

    it('lists the outdated yt-dlp with the latest release in the badge card', async () => {
      const user = userEvent.setup();
      const backend = await startBackend({
        hostOverrides: {
          checkYtDlp: ytDlpReporting(() => '2025.06.30'),
          fetchLatestYtDlpRelease: async () => '2025.11.12',
        },
      });
      await saveDeepSeekKey(backend, 'sk-outdated-test-key');
      render(<App apiBaseUrl={backend.baseUrl} />);

      await user.hover(await screen.findByRole('button', { name: '工具可更新' }));
      const card = await screen.findByRole('region', { name: '环境检查详情' });

      const ytDlp = within(card).getByRole('listitem', { name: 'yt-dlp' });
      expect(within(ytDlp).getByRole('img', { name: '可更新' })).toBeInTheDocument();
      expect(ytDlp).toHaveTextContent('2025.06.30');
      expect(ytDlp).toHaveTextContent('最新版本 2025.11.12');
    });

    it('shows the current and latest version with the upgrade command and yt-dlp -U hint on the settings page', async () => {
      const backend = await startBackend({
        hostPlatform: createFakeHostPlatform('darwin'),
        hostOverrides: {
          checkYtDlp: ytDlpReporting(() => '2025.06.30'),
          fetchLatestYtDlpRelease: async () => '2025.11.12',
        },
      });
      render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

      const ytDlp = await screen.findByRole('region', { name: 'yt-dlp' });
      expect(await within(ytDlp).findByText('可更新')).toBeInTheDocument();
      expect(ytDlp).toHaveTextContent('当前版本 2025.06.30');
      expect(ytDlp).toHaveTextContent('最新版本 2025.11.12');
      expect(within(ytDlp).getByText('brew upgrade yt-dlp')).toBeInTheDocument();
      expect(within(ytDlp).getByRole('button', { name: '复制命令' })).toBeInTheDocument();
      expect(ytDlp).toHaveTextContent('yt-dlp -U');
    });

    it('flips the badge to 环境就绪 after upgrading yt-dlp and pressing 重新检测', async () => {
      const user = userEvent.setup();
      let ytDlpVersion = '2025.06.30';
      const backend = await startBackend({
        hostOverrides: {
          checkYtDlp: ytDlpReporting(() => ytDlpVersion),
          fetchLatestYtDlpRelease: async () => '2025.11.12',
        },
      });
      await saveDeepSeekKey(backend, 'sk-outdated-test-key');
      render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
      expect(await screen.findByRole('button', { name: '工具可更新' })).toBeInTheDocument();

      ytDlpVersion = '2025.11.12';
      await user.click(screen.getByRole('button', { name: '重新检测' }));

      expect(await screen.findByRole('button', { name: '环境就绪' })).toBeInTheDocument();
    });

    it('explains the release date estimate in the badge card when the latest release is unknown', async () => {
      const user = userEvent.setup();
      const backend = await startBackend({
        hostPlatform: createFakeHostPlatform('linux', { clock: createFakeClock() }),
        hostOverrides: {
          checkYtDlp: ytDlpReporting(() => '2025.06.30'),
          fetchLatestYtDlpRelease: async () => null,
        },
      });
      await saveDeepSeekKey(backend, 'sk-outdated-test-key');
      render(<App apiBaseUrl={backend.baseUrl} />);

      await user.hover(await screen.findByRole('button', { name: '工具可更新' }));
      const card = await screen.findByRole('region', { name: '环境检查详情' });

      const ytDlp = within(card).getByRole('listitem', { name: 'yt-dlp' });
      expect(within(ytDlp).getByRole('img', { name: '可更新' })).toBeInTheDocument();
      expect(ytDlp).toHaveTextContent('2025.06.30');
      expect(ytDlp).toHaveTextContent('无法获取最新版本，按发布日期估算');
    });

    it('explains the release date estimate on the settings page when the latest release is unknown', async () => {
      const backend = await startBackend({
        hostPlatform: createFakeHostPlatform('linux', { clock: createFakeClock() }),
        hostOverrides: {
          checkYtDlp: ytDlpReporting(() => '2025.06.30'),
          fetchLatestYtDlpRelease: async () => null,
        },
      });
      render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

      const ytDlp = await screen.findByRole('region', { name: 'yt-dlp' });
      expect(await within(ytDlp).findByText('可更新')).toBeInTheDocument();
      expect(ytDlp).toHaveTextContent('当前版本 2025.06.30');
      expect(ytDlp).toHaveTextContent('无法获取最新版本，按发布日期估算');
    });

    it('keeps 环境就绪 for a recent yt-dlp when the latest release is unknown', async () => {
      const backend = await startBackend({
        hostPlatform: createFakeHostPlatform('linux', { clock: createFakeClock() }),
        hostOverrides: {
          checkYtDlp: ytDlpReporting(() => '2025.12.20'),
          fetchLatestYtDlpRelease: async () => null,
        },
      });
      await saveDeepSeekKey(backend, 'sk-outdated-test-key');
      render(<App apiBaseUrl={backend.baseUrl} />);

      expect(await screen.findByRole('button', { name: '环境就绪' })).toBeInTheDocument();
    });

    it('queries the latest release again when 重新检测 is pressed, but not on the initial load', async () => {
      const user = userEvent.setup();
      let latest = '2025.11.12';
      const backend = await startBackend({
        hostOverrides: {
          checkYtDlp: ytDlpReporting(() => '2025.11.12'),
          fetchLatestYtDlpRelease: async () => latest,
        },
      });
      await saveDeepSeekKey(backend, 'sk-outdated-test-key');
      await fetch(`${backend.baseUrl}/api/environment-check`);
      render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
      expect(await screen.findByRole('button', { name: '环境就绪' })).toBeInTheDocument();
      expect(backend.hostCalls.latestYtDlpReleaseFetches).toBe(1);

      latest = '2025.12.01';
      await user.click(screen.getByRole('button', { name: '重新检测' }));

      expect(await screen.findByRole('button', { name: '工具可更新' })).toBeInTheDocument();
      expect(backend.hostCalls.latestYtDlpReleaseFetches).toBe(2);
    });
  });
});
