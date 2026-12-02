import http from 'node:http';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { toast } from '@ui-sdk/react/toast';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createDeferred, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { createTestApp } from '../helpers/testEnv.js';

const missing = async (customPath?: string) => ({
  available: false,
  version: null,
  resolvedPath: customPath || 'missing',
  error: '未找到可执行文件（ENOENT）',
});

async function startFlakySettingsProxy(rawServers: http.Server[], targetBaseUrl: string, retryGate: Promise<void>) {
  const target = new URL(targetBaseUrl);
  let settingsRequests = 0;
  const proxy = http.createServer((req, res) => {
    const forward = () => {
      const upstream = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: target.host },
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      req.pipe(upstream);
    };
    if (req.method === 'GET' && req.url === '/api/settings') {
      settingsRequests += 1;
      if (settingsRequests === 1) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '配置暂不可用' }));
        return;
      }
      retryGate.then(forward, () => res.destroy());
      return;
    }
    forward();
  });
  rawServers.push(proxy);
  await listenOnFetchSafePort(proxy);
  return `http://127.0.0.1:${boundPort(proxy)}`;
}

describe('App shell', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  async function renderApp() {
    const backend = await createTestApp();
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
  }

  it('marks the current page in the main navigation and switches pages from the keyboard', async () => {
    const user = userEvent.setup();
    await renderApp();

    const nav = screen.getByRole('navigation', { name: '主导航' });
    const workbench = within(nav).getByRole('button', { name: '工作台' });
    const settings = within(nav).getByRole('button', { name: '设置' });
    expect(workbench).toHaveAttribute('aria-current', 'page');
    expect(settings).not.toHaveAttribute('aria-current');

    for (let presses = 0; presses < 10 && document.activeElement !== settings; presses += 1) {
      await user.tab();
    }
    expect(settings).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(settings).toHaveAttribute('aria-current', 'page');
    expect(workbench).not.toHaveAttribute('aria-current');
    expect(await screen.findByRole('button', { name: '保存设置' })).toBeInTheDocument();

    await user.click(workbench);
    expect(workbench).toHaveAttribute('aria-current', 'page');
    expect(settings).not.toHaveAttribute('aria-current');
  });

  it('shows toasts in a 通知 region', async () => {
    await renderApp();

    act(() => {
      toast('测试通知');
    });

    const region = await screen.findByRole('region', { name: '通知' });
    expect(within(region).getByText('测试通知')).toBeInTheDocument();
  });

  it('opens the settings page from the 环境待配置 status when a binary is missing', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      hostPlatform: createFakeHostPlatform('linux'),
      hostOverrides: { checkYtDlp: missing },
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);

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
    const proxyUrl = await startFlakySettingsProxy(rawServers, backend.baseUrl, retryGate.promise);
    render(<App apiBaseUrl={proxyUrl} />);

    const main = screen.getByRole('main');
    const banner = await within(main).findByRole('alert');
    const retry = within(banner).getByRole('button', { name: '重试' });
    await user.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));

    retryGate.resolve();
    await waitFor(() => expect(within(main).queryByRole('alert')).not.toBeInTheDocument());
    expect(await within(main).findByText(backend.defaultDownloadDir)).toBeInTheDocument();
  });
});
