import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { expandSettingsChecklist } from '../helpers/uiActions.js';
import { App } from '../../src/client/App.js';
import { companionExtensionOrigin, pushCookies } from '../helpers/companionExtension.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('Settings page Companion Extension install guidance (against real backend)', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('shows the load-unpacked steps in extension mode and opens the extension folder', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /不使用/ })).toBeEnabled();
    });
    await user.click(screen.getByRole('radio', { name: /扩展同步/ }));

    const steps = screen.getByRole('list', { name: '安装配套扩展' });
    expect(within(steps).getByText(/Edge、Chrome 或 Brave/)).toBeInTheDocument();
    expect(within(steps).getByText(/开发者模式/)).toBeInTheDocument();
    expect(within(steps).getByText(/加载已解压的扩展程序/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '打开扩展文件夹' }));

    await waitFor(() => {
      expect(backend.desktopShellCalls.openedFolders).toEqual([path.resolve('extension')]);
    });
  });

  it('defaults a fresh install to the recommended extension sync Cookie Source', async () => {
    const backend = await createTestApp({ freshInstall: true });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /扩展同步/ })).toBeChecked();
    });
    expect(screen.getByRole('radio', { name: /扩展同步/ })).toHaveAccessibleName(/推荐/);
    expect(screen.getByRole('radio', { name: /不使用/ })).not.toHaveAccessibleName(/推荐/);
    expect(screen.getByRole('list', { name: '安装配套扩展' })).toBeInTheDocument();
  });

  it('tells a logged-out sync apart from never having synced', async () => {
    const backend = await createTestApp({ freshInstall: true });
    harnesses.push(backend);
    expect((await pushCookies(backend.baseUrl, [], await companionExtensionOrigin())).status).toBe(200);

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await expandSettingsChecklist(userEvent.setup());

    await waitFor(() => {
      expect(screen.getByText(/浏览器中未登录 YouTube/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/尚未收到配套扩展同步的 Cookies/)).not.toBeInTheDocument();
  });
});
