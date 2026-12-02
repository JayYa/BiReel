import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { toast } from '@ui-sdk/react/toast';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('App shell', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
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
});
