import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { isPublicSettings } from '../../src/shared/payloadGuards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { instanceOf, readJson } from '../helpers/narrow.js';

describe('SettingsPage Cookie Source UI integration (against real backend)', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('offers none, extension sync, and Firefox only, points browser failures to extension sync, and persists Firefox', async () => {
    const user = userEvent.setup();
    const ytDlp = createFakeYtDlp({
      cookieTest: () => ({ stderr: 'ERROR: database is locked\n', exitCode: 1 }),
    });
    const backend = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(backend);

    const { unmount } = render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
    });
    const modes = within(screen.getByRole('radiogroup', { name: /Cookie Source/ }));
    expect(modes.getAllByRole('radio').map((radio) => instanceOf(radio, HTMLInputElement).value)).toEqual([
      'none',
      'extension',
      'browser',
    ]);
    expect(document.body.textContent).not.toMatch(/cookies\.txt|代理服务器|HTTP 代理|SOCKS/i);

    await user.click(screen.getByRole('radio', { name: /Firefox/ }));
    const browserSelect = instanceOf(screen.getByLabelText('选择浏览器'), HTMLSelectElement);
    expect([...browserSelect.options].map((option) => option.value)).toEqual(['firefox']);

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
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Firefox/ })).toBeChecked();
    });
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
    const notice = await screen.findByRole('note', { name: 'Cookie Source 已迁移' });
    expect(notice).toHaveTextContent('配套扩展');
    expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();

    await waitFor(async () => {
      const settings = await readJson(await fetch(`${backend.baseUrl}/api/settings`), isPublicSettings);
      expect(settings.cookieMigrationNotice).toBe(false);
    });
    unmount();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
    });
    expect(screen.queryByRole('note', { name: 'Cookie Source 已迁移' })).not.toBeInTheDocument();
  });
});
