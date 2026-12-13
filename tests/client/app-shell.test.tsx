import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { saveDeepSeekKey } from '../helpers/deepSeekSettings.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { binaryNotFound, ytDlpReporting } from '../helpers/fakeManagedBinaries.js';
import { createDeferred, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { holdUntil, startGatedProxy } from '../helpers/gatedProxy.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { clickWhenEnabled } from '../helpers/uiActions.js';

describe('App shell', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  async function renderApp({
    withDeepSeekKey = true,
    ...options
  }: { withDeepSeekKey?: boolean } & Parameters<typeof createTestApp>[0] = {}): Promise<TestAppHarness> {
    const backend = await createTestApp(options);
    harnesses.push(backend);
    if (withDeepSeekKey) await saveDeepSeekKey(backend, 'sk-shell-test-key');
    render(<App apiBaseUrl={backend.baseUrl} />);
    return backend;
  }

  function expectSettingsPageOpen() {
    const settings = within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '设置' });
    expect(settings).toHaveAttribute('aria-current', 'page');
  }

  it('opens the settings page from the 环境就绪 status when yt-dlp, ffmpeg and DeepSeek are ready', async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(await screen.findByRole('button', { name: '环境就绪' }));

    expectSettingsPageOpen();
    expect(await screen.findByRole('button', { name: '保存设置' })).toBeInTheDocument();
  });

  it('shows 翻译未配置 instead of 环境就绪 when no DeepSeek API Key is saved, and opens settings on click', async () => {
    const user = userEvent.setup();
    await renderApp({ withDeepSeekKey: false });

    await user.click(await screen.findByRole('button', { name: '翻译未配置' }));

    expectSettingsPageOpen();
    expect(screen.queryByRole('button', { name: '环境就绪' })).not.toBeInTheDocument();
  });

  it('flips the badge to 环境就绪 after saving a DeepSeek API Key and back to 翻译未配置 after clearing it', async () => {
    const user = userEvent.setup();
    await renderApp({ withDeepSeekKey: false });
    await user.click(await screen.findByRole('button', { name: '翻译未配置' }));

    await user.type(await screen.findByLabelText('DeepSeek API Key'), 'sk-saved-from-settings');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByRole('button', { name: '环境就绪' })).toBeInTheDocument();

    await clickWhenEnabled(user, await screen.findByRole('button', { name: '清除' }));
    await clickWhenEnabled(user, screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByRole('button', { name: '翻译未配置' })).toBeInTheDocument();
  });

  async function openEnvironmentCheckCard(badge: HTMLElement): Promise<HTMLElement> {
    const user = userEvent.setup();
    await user.hover(badge);
    return screen.findByRole('region', { name: '环境检查详情' });
  }

  it('shows the checked tools and current configuration when hovering the 环境就绪 badge', async () => {
    const backend = await renderApp();

    const card = await openEnvironmentCheckCard(await screen.findByRole('button', { name: '环境就绪' }));

    const ytDlp = within(card).getByRole('listitem', { name: 'yt-dlp' });
    expect(ytDlp).toHaveTextContent('✓');
    expect(ytDlp).toHaveTextContent('2026.08.19');
    expect(ytDlp).toHaveTextContent('yt-dlp');
    const ffmpeg = within(card).getByRole('listitem', { name: 'ffmpeg' });
    expect(ffmpeg).toHaveTextContent('✓');
    expect(ffmpeg).toHaveTextContent('7.1.1');
    const deepseek = within(card).getByRole('listitem', { name: 'DeepSeek' });
    expect(deepseek).toHaveTextContent('✓');
    expect(deepseek).toHaveTextContent('deepseek-flash');
    expect(within(card).queryByRole('listitem', { name: '文件夹选择器' })).not.toBeInTheDocument();
    expect(within(card).getByRole('listitem', { name: '默认下载路径' })).toHaveTextContent(backend.defaultDownloadDir);
    expect(within(card).getByRole('listitem', { name: 'Cookie Source' })).toHaveTextContent('未使用');
  });

  it('opens the card when the 翻译未配置 badge gets keyboard focus, explaining that only non-Chinese translation is affected', async () => {
    const user = userEvent.setup();
    await renderApp({ withDeepSeekKey: false });
    const badge = await screen.findByRole('button', { name: '翻译未配置' });

    for (let presses = 0; presses < 10 && document.activeElement !== badge; presses += 1) {
      await user.tab();
    }
    expect(badge).toHaveFocus();

    const card = await screen.findByRole('region', { name: '环境检查详情' });
    const deepseek = within(card).getByRole('listitem', { name: 'DeepSeek' });
    expect(deepseek).toHaveTextContent('✗');
    expect(deepseek).toHaveTextContent('仅影响非中文字幕翻译');
    expect(within(card).getByRole('listitem', { name: 'yt-dlp' })).toHaveTextContent('✓');
  });

  it('marks a missing yt-dlp with ✗ and points to the settings page in the 环境待配置 card', async () => {
    const backend = await createTestApp({
      hostPlatform: createFakeHostPlatform('linux'),
      binaries: { ytDlp: binaryNotFound },
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);

    const card = await openEnvironmentCheckCard(await screen.findByRole('button', { name: '环境待配置' }));

    const ytDlp = within(card).getByRole('listitem', { name: 'yt-dlp' });
    expect(ytDlp).toHaveTextContent('✗');
    expect(ytDlp).toHaveTextContent('前往设置查看安装方法');
    expect(within(card).getByRole('listitem', { name: 'ffmpeg' })).toHaveTextContent('✓');
  });

  it('opens no card while the environment check is still running', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);
    const environmentCheckGate = createDeferred<void>();
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res, forward) => {
      if (req.method !== 'GET' || req.url !== '/api/environment-check') return false;
      holdUntil(environmentCheckGate.promise, res, forward);
      return true;
    });
    render(<App apiBaseUrl={proxyUrl} />);

    const pending = await screen.findByText('体检中…');
    await user.hover(pending);
    expect(screen.queryByRole('button', { name: '体检中…' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '环境检查详情' })).not.toBeInTheDocument();

    environmentCheckGate.resolve();
    const badge = await screen.findByRole('button', { name: '翻译未配置' });
    expect(screen.queryByRole('region', { name: '环境检查详情' })).not.toBeInTheDocument();
    await openEnvironmentCheckCard(badge);
  });

  it('marks the current page in the main navigation and switches pages from the keyboard', async () => {
    const user = userEvent.setup();
    await renderApp();
    expect(await screen.findByText('环境就绪')).toBeInTheDocument();

    const nav = screen.getByRole('navigation', { name: '主导航' });
    const workbench = within(nav).getByRole('button', { name: '工作台' });
    const settings = within(nav).getByRole('button', { name: '设置' });
    expect(workbench).toHaveAttribute('aria-current', 'page');
    expect(settings).not.toHaveAttribute('aria-current');

    for (let presses = 0; presses < 10 && document.activeElement !== settings; presses += 1) {
      await user.tab();
    }
    expect(settings).toHaveFocus();
    expect(settings).toBeEnabled();
    await user.keyboard('{Enter}');

    expect(settings).toHaveAttribute('aria-current', 'page');
    expect(workbench).not.toHaveAttribute('aria-current');
    expect(await screen.findByRole('button', { name: '保存设置' })).toBeInTheDocument();

    await clickWhenEnabled(user, workbench);
    expect(workbench).toHaveAttribute('aria-current', 'page');
    expect(settings).not.toHaveAttribute('aria-current');
  });

  it('keeps the workbench focused on inspecting videos and Jobs, without a runtime status block', async () => {
    await renderApp();
    expect(await screen.findByRole('button', { name: '解析' })).toBeInTheDocument();
    expect(await screen.findByLabelText('YouTube 视频链接')).toBeInTheDocument();

    const main = screen.getByRole('main');
    expect(within(main).queryByText('当前运行状态')).not.toBeInTheDocument();
    expect(within(main).queryByText('DeepSeek 翻译配置')).not.toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: '调整配置' })).not.toBeInTheDocument();
  });

  it('opens the settings page from the 环境待配置 status when a binary is missing, even with DeepSeek configured', async () => {
    const user = userEvent.setup();
    await renderApp({
      hostPlatform: createFakeHostPlatform('linux'),
      binaries: { ytDlp: binaryNotFound },
    });

    await user.click(await screen.findByRole('button', { name: '环境待配置' }));

    const settings = within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '设置' });
    expect(settings).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByRole('button', { name: '保存设置' })).toBeInTheDocument();
  });

  it('retries a failed initial load from the error banner, showing the retry as pending until it settles', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);
    const retryGate = createDeferred();
    let settingsRequests = 0;
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res, forward) => {
      if (req.method !== 'GET' || req.url !== '/api/settings') return false;
      settingsRequests += 1;
      if (settingsRequests === 1) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '配置暂不可用' }));
      } else {
        holdUntil(retryGate.promise, res, forward);
      }
      return true;
    });
    render(<App apiBaseUrl={proxyUrl} />);

    const main = screen.getByRole('main');
    const banner = await within(main).findByRole('alert');
    const retry = within(banner).getByRole('button', { name: '重试' });
    await user.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));

    retryGate.resolve();
    await waitFor(() => expect(within(main).queryByRole('alert')).not.toBeInTheDocument());
    await user.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '设置' }));
    expect(await screen.findByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir);
  });

  it('keeps settings saved while a retried initial load is in flight instead of overwriting them with the stale response', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);
    const staleResponseGate = createDeferred();
    let settingsRequests = 0;
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.method !== 'GET' || req.url !== '/api/settings') return false;
      settingsRequests += 1;
      if (settingsRequests === 1) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '配置暂不可用' }));
        return true;
      }
      void fetch(`${backend.baseUrl}/api/settings`)
        .then(async (upstream) => {
          const body = await upstream.text();
          await staleResponseGate.promise;
          res.writeHead(upstream.status, { 'content-type': 'application/json' });
          res.end(body);
        })
        .catch(() => res.destroy());
      return true;
    });
    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);

    const main = screen.getByRole('main');
    const banner = await within(main).findByRole('alert');
    await user.click(within(banner).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(settingsRequests).toBe(2));

    const savedDir = `${backend.defaultDownloadDir}-saved`;
    const downloadDir = screen.getByLabelText('默认下载路径');
    await user.clear(downloadDir);
    await user.type(downloadDir, savedDir);
    await clickWhenEnabled(user, screen.getByRole('button', { name: '保存设置' }));
    const toasts = await screen.findByRole('region', { name: '通知' });
    expect(await within(toasts).findByText('设置已保存')).toBeInTheDocument();

    staleResponseGate.resolve();
    await waitFor(() => expect(within(main).queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByLabelText('默认下载路径')).toHaveValue(savedDir);
  });

  it('offers a retry even without an error message and confirms a completed recheck with a missing tool', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({ binaries: { ytDlp: binaryNotFound } });
    harnesses.push(backend);
    let failed = false;
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (failed || req.url !== '/api/environment-check') return false;
      failed = true;
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: '' }));
      return true;
    });
    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);
    await waitFor(() => expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir));
    await user.click(await screen.findByRole('button', { name: '重试体检' }));
    await screen.findByRole('button', { name: '环境待配置' });
    expect(screen.queryByRole('button', { name: '重试体检' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重新检测' }));
    expect(await screen.findByText('已重新检测')).toBeInTheDocument();
  });

  it('keeps environment check refreshed by 重新检测 while an initial load is in flight', async () => {
    const user = userEvent.setup();
    let ytDlpAvailable = false;
    const backend = await createTestApp({
      hostPlatform: createFakeHostPlatform('linux'),
      binaries: {
        async ytDlp(command) {
          if (!ytDlpAvailable) return binaryNotFound(command);
          return ytDlpReporting('2026.08.19')(command);
        },
      },
    });
    harnesses.push(backend);

    const staleInitialGate = createDeferred();
    let initialEnvHeld = false;
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.method !== 'GET' || req.url !== '/api/environment-check' || initialEnvHeld) return false;
      initialEnvHeld = true;
      void fetch(`${backend.baseUrl}${req.url}`)
        .then(async (upstream) => {
          const body = await upstream.text();
          await staleInitialGate.promise;
          res.writeHead(upstream.status, { 'content-type': 'application/json' });
          res.end(body);
        })
        .catch(() => res.destroy());
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);
    await waitFor(() => {
      expect(initialEnvHeld).toBe(true);
      expect(backend.binaryProbes.ytDlpPaths).toHaveLength(1);
    });

    ytDlpAvailable = true;
    await user.click(screen.getByRole('button', { name: '重新检测' }));
    expect(await screen.findByText('2026.08.19')).toBeInTheDocument();

    staleInitialGate.resolve();
    await waitFor(() => expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir));

    expect(screen.getByText('2026.08.19')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '环境待配置' })).not.toBeInTheDocument();
  });

  it('ignores in-flight 重新检测 responses from a superseded apiBaseUrl', async () => {
    const user = userEvent.setup();
    const backend1 = await createTestApp({
      hostPlatform: createFakeHostPlatform('linux'),
      binaries: { ytDlp: binaryNotFound },
    });
    const backend2 = await createTestApp({
      hostPlatform: createFakeHostPlatform('linux'),
      binaries: { ytDlp: ytDlpReporting('2026.09.15') },
    });
    harnesses.push(backend1, backend2);

    const staleRefreshGate = createDeferred();
    let heldRefreshEnv = false;
    const staleEnvSent = createDeferred();
    const proxy1Url = await startGatedProxy(rawServers, backend1.baseUrl, (req, res, forward) => {
      if (req.method !== 'GET' || req.url !== '/api/environment-check?refresh=1') return false;
      heldRefreshEnv = true;
      res.on('finish', () => staleEnvSent.resolve());
      holdUntil(staleRefreshGate.promise, res, forward);
      return true;
    });

    const { rerender } = render(<App apiBaseUrl={proxy1Url} initialTab="settings" />);
    await waitFor(() => expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend1.defaultDownloadDir));

    await user.click(screen.getByRole('button', { name: '重新检测' }));
    await waitFor(() => expect(heldRefreshEnv).toBe(true));

    rerender(<App apiBaseUrl={backend2.baseUrl} initialTab="settings" />);
    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend2.defaultDownloadDir);
      expect(screen.getByText('2026.09.15')).toBeInTheDocument();
    });

    staleRefreshGate.resolve();
    await staleEnvSent.promise;
    await fetch(`${backend2.baseUrl}/api/settings`);

    expect(screen.getByText('2026.09.15')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '环境待配置' })).not.toBeInTheDocument();
  });

  it('resets page-local state when apiBaseUrl changes to another backend', async () => {
    const user = userEvent.setup();
    const backend1 = await createTestApp();
    const backend2 = await createTestApp();
    harnesses.push(backend1, backend2);

    const { rerender } = render(<App apiBaseUrl={backend1.baseUrl} />);
    await screen.findByRole('button', { name: '翻译未配置' });
    await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://www.youtube.com/watch?v=jNQXAC9IVRw');

    const nav = screen.getByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('button', { name: '设置' }));
    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend1.defaultDownloadDir);
    });
    await user.type(screen.getByLabelText('DeepSeek API Key'), 'sk-backend1-draft');

    rerender(<App apiBaseUrl={backend2.baseUrl} />);
    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend2.defaultDownloadDir);
    });
    expect(screen.getByLabelText('DeepSeek API Key')).toHaveValue('');

    await user.click(
      within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '工作台' }),
    );
    expect(screen.getByLabelText('YouTube 视频链接')).toHaveValue('');
  });
});
