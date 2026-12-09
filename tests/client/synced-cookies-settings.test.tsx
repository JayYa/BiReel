import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { expandSettingsChecklist } from '../helpers/uiActions.js';
import { App } from '../../src/client/App.js';
import { companionExtensionOrigin, LOGIN_COOKIES, pushCookies } from '../helpers/companionExtension.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('Settings page extension sync Cookie Source (against real backend)', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('switches to extension sync, persists it, and shows the Synced Cookies status', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);

    const { unmount } = render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
    });

    await user.click(screen.getByRole('radio', { name: /扩展同步/ }));
    expect(screen.getByText(/尚未收到配套扩展同步的 Cookies/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByText(/设置已保存/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
    });
    unmount();

    expect((await pushCookies(backend.baseUrl, LOGIN_COOKIES, await companionExtensionOrigin())).status).toBe(200);
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await expandSettingsChecklist(userEvent.setup());

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /扩展同步/ })).toBeChecked();
      expect(screen.getByText(/最近同步：.+，共 3 个 Cookies/)).toBeInTheDocument();
    });
  });

  it('tests the Synced Cookies and explains what to do before the first sync', async () => {
    const user = userEvent.setup();
    const ytDlp = createFakeYtDlp();
    const backend = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
    });
    await user.click(screen.getByRole('radio', { name: /扩展同步/ }));

    await user.click(screen.getByRole('button', { name: '检测 Cookies' }));

    await waitFor(() => {
      expect(screen.getByText(/尚未从配套扩展同步 YouTube Cookies/)).toBeInTheDocument();
    });
    expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('立即同步');
    expect(ytDlp.calls.filter((call) => call.action === 'cookieTest')).toHaveLength(0);
  });
});
