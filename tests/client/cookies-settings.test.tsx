import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { expandSettingsChecklist } from '../helpers/uiActions.js';
import { App } from '../../src/client/App.js';
import { isPublicSettings } from '../../src/shared/payloadGuards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { holdUntil, startGatedProxy } from '../helpers/gatedProxy.js';
import { createDeferred, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp } from '../helpers/testEnv.js';
import { chooseOption } from '../helpers/uiSelect.js';

describe('SettingsPage Cookie Source UI integration (against real backend)', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('offers none, extension sync, and Firefox only, points browser failures to extension sync, and persists Firefox', async () => {
    const user = userEvent.setup();
    const ytDlp = createFakeYtDlp({
      cookieTest: () => ({ stderr: 'ERROR: database is locked\n', exitCode: 1 }),
    });
    const backend = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(backend);

    const { unmount } = render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
    });
    const modes = within(screen.getByRole('radiogroup', { name: /Cookie Source/ }));
    const radios = modes.getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios[0]).toHaveAccessibleName(/^不使用/);
    expect(radios[1]).toHaveAccessibleName(/^扩展同步/);
    expect(radios[2]).toHaveAccessibleName(/^从 Firefox 读取/);
    expect(document.body.textContent).not.toMatch(/cookies\.txt|代理服务器|HTTP 代理|SOCKS/i);

    await user.click(screen.getByRole('radio', { name: /不使用/ }));
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('radio', { name: /Firefox/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /不使用/ })).not.toBeChecked();

    const browserSelect = screen.getByRole('combobox', { name: '选择浏览器' });
    expect(browserSelect).toHaveTextContent('Mozilla Firefox');
    browserSelect.focus();
    await user.keyboard('{Enter}');
    const browserList = await screen.findByRole('listbox');
    expect(
      within(browserList)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Mozilla Firefox']);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    });
    expect(browserSelect).toHaveFocus();
    await chooseOption(user, browserSelect, 'Mozilla Firefox');
    expect(browserSelect).toHaveTextContent('Mozilla Firefox');

    await user.click(screen.getByRole('button', { name: '检测 Cookies' }));
    const feedback = await within(screen.getByRole('main')).findByRole('status');
    await waitFor(() => {
      expect(feedback).toHaveTextContent(/无法读取 .*Firefox 的 Cookies/);
    });
    expect(feedback).toHaveTextContent('完全关闭该浏览器');
    expect(ytDlp.calls.at(-1)?.cookies).toEqual({ kind: 'browser', browser: 'firefox' });
    await user.click(await screen.findByRole('button', { name: /切换到扩展同步/ }));
    expect(screen.getByRole('radio', { name: /扩展同步/ })).toBeChecked();

    await user.click(screen.getByRole('radio', { name: /Firefox/ }));
    await user.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => {
      expect(screen.getByText(/设置已保存/)).toBeInTheDocument();
    });

    unmount();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Firefox/ })).toBeChecked();
    });
  });

  it('keeps 检测 Cookies pending while the check runs and ignores repeated presses', async () => {
    const user = userEvent.setup();
    const gate = createDeferred();
    const ytDlp = createFakeYtDlp({
      cookieTest: async () => {
        await gate.promise;
        return { stdout: 'jNQXAC9IVRw\n' };
      },
    });
    const backend = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
    });
    await user.click(screen.getByRole('radio', { name: /Firefox/ }));
    const testButton = screen.getByRole('button', { name: '检测 Cookies' });
    expect(testButton).toBeEnabled();

    await user.click(testButton);
    await waitFor(() => {
      expect(ytDlp.calls.filter((call) => call.action === 'cookieTest')).toHaveLength(1);
    });
    expect(testButton).toHaveAttribute('aria-busy', 'true');
    await user.click(testButton);
    gate.resolve();

    await waitFor(() => {
      expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent(/耗时 \d+ ms/);
    });
    await waitFor(() => {
      expect(testButton).not.toHaveAttribute('aria-busy');
    });
    expect(ytDlp.calls.filter((call) => call.action === 'cookieTest')).toHaveLength(1);
  });

  it('shows the migration notice recommending the Companion Extension only once', async () => {
    const backend = await createTestApp();
    harnesses.push(backend);
    await fs.writeFile(
      path.join(backend.dataDir, 'settings.json'),
      JSON.stringify({ version: 1, cookieSource: { mode: 'file', fileName: 'cookies.txt', uploadedAt: '' } }),
      'utf8',
    );
    await backend.restart();

    const { unmount } = render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    const notice = await screen.findByRole('note', { name: 'Cookie Source 已迁移' });
    expect(notice).toHaveTextContent('配套扩展');
    expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();

    await waitFor(async () => {
      const settings = await readJson(await fetch(`${backend.baseUrl}/api/settings`), isPublicSettings);
      expect(settings.cookieMigrationNotice).toBe(false);
    });
    unmount();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
    });
    expect(screen.queryByRole('note', { name: 'Cookie Source 已迁移' })).not.toBeInTheDocument();
  });

  it('does not show the migration notice again after switching to the workbench and back', async () => {
    const backend = await createTestApp();
    harnesses.push(backend);
    await fs.writeFile(
      path.join(backend.dataDir, 'settings.json'),
      JSON.stringify({ version: 1, cookieSource: { mode: 'file', fileName: 'cookies.txt', uploadedAt: '' } }),
      'utf8',
    );
    await backend.restart();
    const ackSent = createDeferred();
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.method !== 'POST' || req.url !== '/api/settings/cookie-migration-notice/seen') return false;
      res.on('finish', () => ackSent.resolve());
      return false;
    });
    const user = userEvent.setup();

    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await screen.findByRole('note', { name: 'Cookie Source 已迁移' });
    await ackSent.promise;
    const persisted = await readJson(await fetch(`${proxyUrl}/api/settings`), isPublicSettings);
    expect(persisted.cookieMigrationNotice).toBe(false);

    const nav = screen.getByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('button', { name: '工作台' }));
    await user.click(within(nav).getByRole('button', { name: '设置' }));
    await expandSettingsChecklist(userEvent.setup());

    expect(await screen.findByRole('radio', { name: /不使用/ })).toBeChecked();
    expect(screen.queryByRole('note', { name: 'Cookie Source 已迁移' })).not.toBeInTheDocument();
  });

  it('keeps unsaved settings edits when the migration notice acknowledgement settles', async () => {
    const backend = await createTestApp();
    harnesses.push(backend);
    await fs.writeFile(
      path.join(backend.dataDir, 'settings.json'),
      JSON.stringify({ version: 1, cookieSource: { mode: 'file', fileName: 'cookies.txt', uploadedAt: '' } }),
      'utf8',
    );
    await backend.restart();

    const ackGate = createDeferred();
    const ackSent = createDeferred();
    let ackHeld = false;
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res, forward) => {
      if (req.method !== 'POST' || req.url !== '/api/settings/cookie-migration-notice/seen') return false;
      ackHeld = true;
      res.on('finish', () => ackSent.resolve());
      holdUntil(ackGate.promise, res, forward);
      return true;
    });
    const user = userEvent.setup();

    render(<App apiBaseUrl={proxyUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await screen.findByRole('note', { name: 'Cookie Source 已迁移' });
    await waitFor(() => {
      expect(screen.getByLabelText('默认下载路径')).toHaveValue(backend.defaultDownloadDir);
      expect(ackHeld).toBe(true);
    });

    const draftDownloadDir = `${backend.defaultDownloadDir}-draft`;
    const downloadDir = screen.getByLabelText('默认下载路径');
    await user.clear(downloadDir);
    await user.type(downloadDir, draftDownloadDir);
    const apiKey = screen.getByLabelText('DeepSeek API Key');
    await user.type(apiKey, 'sk-unsaved-draft');

    ackGate.resolve();
    await ackSent.promise;
    await readJson(await fetch(`${proxyUrl}/api/settings`), isPublicSettings);

    expect(downloadDir).toHaveValue(draftDownloadDir);
    expect(apiKey).toHaveValue('sk-unsaved-draft');

    const nav = screen.getByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('button', { name: '工作台' }));
    await user.click(within(nav).getByRole('button', { name: '设置' }));
    await expandSettingsChecklist(userEvent.setup());

    expect(await screen.findByRole('radio', { name: /不使用/ })).toBeChecked();
    expect(screen.queryByRole('note', { name: 'Cookie Source 已迁移' })).not.toBeInTheDocument();
  });
});
