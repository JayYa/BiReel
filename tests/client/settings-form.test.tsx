import type http from 'node:http';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { App } from '../../src/client/App.js';
import { ytDlpReporting } from '../helpers/fakeManagedBinaries.js';
import { holdUntil, startGatedProxy } from '../helpers/gatedProxy.js';
import { createDeferred, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createDeepSeekStubServer, createTestApp } from '../helpers/testEnv.js';
import { clickWhenEnabled, expandSettingsChecklist } from '../helpers/uiActions.js';

describe('设置页表单', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  async function renderSettings(options?: Parameters<typeof createTestApp>[0]) {
    const backend = await createTestApp(options);
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir);
      expect(screen.getByText('2026.08.19')).toBeInTheDocument();
    });
    return backend;
  }

  const saveButton = () => screen.getByRole('button', { name: '保存设置' });

  it('describes inputs with their hints and the error that blocks saving', async () => {
    const user = userEvent.setup();
    await renderSettings();

    const downloadDir = screen.getByLabelText('默认下载路径');
    expect(downloadDir).toHaveAccessibleDescription(/应用数据目录/);

    await user.clear(downloadDir);
    await clickWhenEnabled(user, saveButton());

    await waitFor(() => {
      expect(downloadDir).toBeInvalid();
      expect(downloadDir).toHaveAccessibleDescription(/请填写默认下载路径/);
    });
  });

  it('hides the DeepSeek API Key until toggled and keeps the clear-key hint', async () => {
    const user = userEvent.setup();
    const backend = await renderSettings();
    await backend.app.settingsStore.update({ deepseek: { apiKey: 'sk-saved-secret-1234' } });
    cleanup();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await expandSettingsChecklist(userEvent.setup());
    await screen.findByText('已配置');

    const apiKey = screen.getByLabelText('DeepSeek API Key');
    expect(apiKey).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: '显示 API Key' }));
    expect(apiKey).toHaveAttribute('type', 'text');

    await user.click(screen.getByRole('button', { name: '清除' }));
    expect(screen.getByLabelText('DeepSeek API Key')).toHaveAccessibleDescription(/将清除已保存的 DeepSeek API Key/);
    await clickWhenEnabled(user, saveButton());
    await waitFor(() => {
      expect(screen.getByText('未配置')).toBeInTheDocument();
    });
  });

  it('tests the connection without the saved key once 清除 is chosen', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);
    const stub = await createDeepSeekStubServer();
    onTestFinished(() => stub.close());
    await backend.app.settingsStore.update({ deepseek: { apiKey: 'sk-saved-secret-1234', baseUrl: stub.baseUrl } });

    const sent: Array<{ route: string; body: unknown }> = [];
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      const route = `${req.method} ${req.url}`;
      if (route !== 'POST /api/settings/deepseek/test') return false;
      relayRecorded(backend.baseUrl, req, res, (body) => sent.push({ route, body })).catch(() => res.destroy());
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir);
      expect(screen.getByText('已配置')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '清除' }));
    await user.click(screen.getByRole('button', { name: '测试连通性' }));

    expect(await screen.findByText(/请先填写或保存 DeepSeek API Key/)).toBeInTheDocument();
    expect(stub.requests).toHaveLength(0);
    expect(sent).toEqual([
      {
        route: 'POST /api/settings/deepseek/test',
        body: { apiKey: '', baseUrl: stub.baseUrl, model: 'deepseek-flash', clearApiKey: true },
      },
    ]);
  });

  it('expands the advanced DeepSeek options and reports the expanded state', async () => {
    const user = userEvent.setup();
    await renderSettings();

    const toggle = screen.getByRole('button', { name: /高级选项/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('DeepSeek Base URL')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('DeepSeek Base URL')).toHaveAccessibleDescription(/兼容 \/v1 中转地址/);
    expect(screen.getByLabelText('模型名称')).toHaveValue('deepseek-flash');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('confirms a successful save with a 设置已保存 toast that goes away on its own', async () => {
    await renderSettings();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await clickWhenEnabled(user, saveButton());

    const region = await screen.findByRole('region', { name: '通知' });
    expect(await within(region).findByText('设置已保存')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(within(region).queryByText('设置已保存')).toBeNull();
  });

  it('shows a failed save inline instead of as a toast', async () => {
    const user = userEvent.setup();
    await renderSettings();

    const downloadDir = screen.getByLabelText('默认下载路径');
    await user.clear(downloadDir);
    await user.type(downloadDir, '   ');
    await clickWhenEnabled(user, saveButton());

    expect(await within(screen.getByRole('main')).findByText('默认下载路径不能为空')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '通知' })).toBeNull();
  });

  it.each([true, false])('syncs after leaving and returning to Settings, save succeeds %s', async (succeeds) => {
    const user = userEvent.setup();
    const gate = createDeferred();
    const started = createDeferred();
    const backend = await createTestApp();
    harnesses.push(backend);
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res, forward) => {
      if (req.method !== 'PUT' || req.url !== '/api/settings') return false;
      started.resolve();
      holdUntil(gate.promise, res, forward);
      return true;
    });
    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);
    await expandSettingsChecklist(user);
    const dir = screen.getByLabelText('默认下载路径');
    await waitFor(() => expect(dir).toHaveValue(backend.defaultDownloadDir));
    const changed = backend.defaultDownloadDir + '-edited';
    await user.clear(dir);
    await user.type(dir, succeeds ? changed : '   ');
    await user.click(saveButton());
    await started.promise;
    await user.click(screen.getByRole('button', { name: '工作台' }));
    await user.click(screen.getByRole('button', { name: '设置' }));
    await expandSettingsChecklist(user);
    const reopened = screen.getByLabelText('默认下载路径');
    expect(reopened).toHaveValue(backend.defaultDownloadDir);
    gate.resolve();
    if (succeeds) {
      await waitFor(() => expect(reopened).toHaveValue(changed));
    } else {
      const region = await screen.findByRole('region', { name: '通知' });
      expect(await within(region).findAllByText(/默认下载路径不能为空/)).toHaveLength(1);
      expect(within(screen.getByRole('main')).queryByText(/默认下载路径不能为空/)).toBeNull();
      expect(reopened).toHaveValue(backend.defaultDownloadDir);
    }
  });

  it('ignores repeated 保存设置 presses while a save is in flight', async () => {
    const user = userEvent.setup();
    const gate = createDeferred();
    const backend = await createTestApp();
    harnesses.push(backend);
    let saves = 0;
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res, forward) => {
      if (req.method !== 'PUT' || req.url !== '/api/settings') return false;
      saves += 1;
      holdUntil(gate.promise, res, forward);
      return true;
    });
    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);
    await expandSettingsChecklist(user);
    await waitFor(() => expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir));

    await user.click(saveButton());
    await waitFor(() => expect(saves).toBe(1));
    expect(saveButton()).toHaveAttribute('aria-busy', 'true');
    await user.click(saveButton());
    gate.resolve();

    const region = await screen.findByRole('region', { name: '通知' });
    expect(await within(region).findByText('设置已保存')).toBeInTheDocument();
    await waitFor(() => {
      expect(saveButton()).not.toHaveAttribute('aria-busy');
    });
    expect(saves).toBe(1);
    expect(within(region).getAllByText('设置已保存')).toHaveLength(1);
  });

  it('does not credit a save-triggered check to a superseded manual recheck', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);
    const gate = createDeferred();
    let manualStarted = false;
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.url !== '/api/environment-check?refresh=1') return false;
      manualStarted = true;
      holdUntil(gate.promise, res, () => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '手动检测超时' }));
      });
      return true;
    });
    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);
    await expandSettingsChecklist(user);
    await waitFor(() => expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir));
    const recheck = screen.getByRole('button', { name: '重新检测' });
    await user.click(recheck);
    await waitFor(() => expect(manualStarted).toBe(true));
    await user.type(screen.getByLabelText('DeepSeek API Key'), 'sk-test');
    await user.click(saveButton());
    await screen.findByRole('button', { name: '环境就绪' });
    gate.resolve();
    await waitFor(() => expect(recheck).not.toHaveAttribute('aria-busy'));
    expect(screen.queryByText('已重新检测')).not.toBeInTheDocument();
    expect(screen.queryByText(/手动检测超时/)).not.toBeInTheDocument();
  });

  it('shows the 设置已保存 toast as soon as saving succeeds without waiting for the follow-up Environment Check', async () => {
    const user = userEvent.setup();
    const gate = createDeferred();
    let gated = false;
    const backend = await renderSettings({
      binaries: {
        async ytDlp(command) {
          if (gated) await gate.promise;
          return ytDlpReporting('2026.08.19')(command);
        },
      },
    });
    gated = true;
    const checksBefore = backend.binaryProbes.ytDlpPaths.length;

    await clickWhenEnabled(user, saveButton());
    await waitFor(() => {
      expect(backend.binaryProbes.ytDlpPaths.length).toBe(checksBefore + 1);
    });

    const region = await screen.findByRole('region', { name: '通知' });
    expect(await within(region).findByText('设置已保存')).toBeInTheDocument();
    try {
      await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-busy'));
    } finally {
      gate.resolve();
    }
  });

  it('ignores repeated 选择文件夹 presses while the picker is open', async () => {
    const user = userEvent.setup();
    const gate = createDeferred<string | null>();
    const backend = await renderSettings({ desktopShell: { pickFolder: () => gate.promise } });

    const pick = screen.getByRole('button', { name: '选择文件夹' });
    await clickWhenEnabled(user, pick);
    await waitFor(() => {
      expect(backend.desktopShellCalls.pickFolderInitialDirs).toHaveLength(1);
    });
    await user.click(pick);
    gate.resolve('E:\\Picked');

    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue('E:\\Picked');
      expect(pick).not.toHaveAttribute('aria-busy');
    });
    expect(backend.desktopShellCalls.pickFolderInitialDirs).toHaveLength(1);
  });

  it('sends the DeepSeek draft as typed, leaving blank fields for the server to default', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);
    const sent: Array<{ route: string; body: unknown }> = [];
    let testReplyCount = 0;
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      const route = `${req.method} ${req.url}`;
      if (route !== 'POST /api/settings/deepseek/test' && route !== 'PUT /api/settings') return false;
      const stubResponse =
        route === 'POST /api/settings/deepseek/test'
          ? {
              ok: false,
              message: `stubbed test result #${++testReplyCount}`,
              model: 'm',
              baseUrl: 'http://b',
              latencyMs: 0,
            }
          : undefined;
      relayRecorded(backend.baseUrl, req, res, (body) => sent.push({ route, body }), stubResponse).catch(() =>
        res.destroy(),
      );
      return true;
    });
    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);
    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir);
      expect(screen.getByText('2026.08.19')).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText('DeepSeek API Key'), '  sk-typed-key  ');
    await user.click(screen.getByRole('button', { name: /高级选项/ }));
    await user.clear(screen.getByLabelText('DeepSeek Base URL'));
    await user.clear(screen.getByLabelText('模型名称'));
    await user.click(screen.getByRole('button', { name: '测试连通性' }));
    expect(await screen.findByText('stubbed test result #1')).toBeInTheDocument();

    await clickWhenEnabled(user, saveButton());
    const region = await screen.findByRole('region', { name: '通知' });
    expect(await within(region).findByText('设置已保存')).toBeInTheDocument();
    await waitFor(() => {
      expect(saveButton()).not.toHaveAttribute('aria-busy');
    });

    await user.click(screen.getByRole('button', { name: '清除' }));
    await user.clear(screen.getByLabelText('DeepSeek Base URL'));
    await user.clear(screen.getByLabelText('模型名称'));
    await user.click(screen.getByRole('button', { name: '测试连通性' }));
    expect(await screen.findByText('stubbed test result #2')).toBeInTheDocument();

    expect(sent.map((entry) => entry.route)).toEqual([
      'POST /api/settings/deepseek/test',
      'PUT /api/settings',
      'POST /api/settings/deepseek/test',
    ]);
    const draft = { apiKey: '  sk-typed-key  ', baseUrl: '', model: '' };
    expect(sent[0]?.body).toEqual({ ...draft, clearApiKey: false });
    expect(sent[1]?.body).toMatchObject({ deepseek: { ...draft, clearApiKey: false } });
    expect(sent[2]?.body).toEqual({ apiKey: '', baseUrl: '', model: '', clearApiKey: true });
  });
});

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function relayRecorded(
  targetBaseUrl: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  record: (body: unknown) => void,
  stubResponse?: unknown,
): Promise<void> {
  const text = await readBody(req);
  const parsed: unknown = JSON.parse(text);
  if (stubResponse !== undefined) {
    record(parsed);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(stubResponse));
    return;
  }
  const upstream = await fetch(`${targetBaseUrl}${req.url ?? ''}`, {
    method: req.method,
    headers: { 'Content-Type': 'application/json' },
    body: text,
  });
  const responseText = await upstream.text();
  record(parsed);
  res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
  res.end(responseText);
}
