import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/client/App.js';
import type { CustomTermInput } from '../../src/shared/types.js';
import { trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { clickWhenEnabled } from '../helpers/uiActions.js';

const LOCKED_NOTICE = '正在预分析《GTC Keynote》，完成后可编辑';
const REFRESH_INTERVAL_MS = 2000;

describe('设置页 Custom Terms 预分析锁定', () => {
  const { harnesses } = trackLifecycleResources();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  async function startBackend(): Promise<TestAppHarness> {
    const backend = await createTestApp();
    harnesses.push(backend);
    await backend.app.customTermsStore.add(0, { source: 'Transformer', target: '变换器', note: '' });
    return backend;
  }

  function holdPreAnalysis(backend: TestAppHarness, additions: CustomTermInput[]) {
    const released = Promise.withResolvers<void>();
    const holding = Promise.withResolvers<void>();
    const run = backend.app.customTermsStore.readThenAppend(
      { jobId: 'job-gtc', videoTitle: 'GTC Keynote' },
      async () => {
        holding.resolve();
        await released.promise;
        return additions;
      },
    );
    return { holding: holding.promise, release: () => released.resolve(), run };
  }

  function refreshTick() {
    act(() => {
      vi.advanceTimersByTime(REFRESH_INTERVAL_MS);
    });
  }

  const table = () => screen.getByRole('table', { name: 'Custom Terms' });

  it('is read-only with a notice while Pre-analysis runs, then refreshes and unlocks by itself', async () => {
    const backend = await startBackend();
    const analysis = holdPreAnalysis(backend, [{ source: 'CUDA', target: '', note: '' }]);
    await analysis.holding;

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    expect(await screen.findByText(LOCKED_NOTICE)).toBeInTheDocument();
    expect(within(table()).getByRole('button', { name: '编辑 Transformer' })).toBeDisabled();
    expect(within(table()).getByRole('button', { name: '删除 Transformer' })).toBeDisabled();
    expect(screen.getByLabelText('新术语原文')).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: '添加术语' })).toBeDisabled();

    analysis.release();
    await analysis.run;
    refreshTick();

    expect(await within(table()).findByText('CUDA')).toBeInTheDocument();
    expect(screen.queryByText(LOCKED_NOTICE)).toBeNull();
    expect(within(table()).getByRole('button', { name: '编辑 Transformer' })).toBeEnabled();
    expect(screen.getByLabelText('新术语原文')).not.toHaveAttribute('readonly');
  });

  it('locks a page opened before Pre-analysis starts, keeps the unsaved input, and saves it after the write-back', async () => {
    const user = userEvent.setup();
    const backend = await startBackend();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await within(await screen.findByRole('table', { name: 'Custom Terms' })).findByText('Transformer');
    await user.type(screen.getByLabelText('新术语原文'), 'GPU');

    const analysis = holdPreAnalysis(backend, [{ source: 'CUDA', target: '', note: '' }]);
    await analysis.holding;
    refreshTick();

    expect(await screen.findByText(LOCKED_NOTICE)).toBeInTheDocument();
    expect(screen.getByLabelText('新术语原文')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('新术语原文')).toHaveValue('GPU');
    expect(screen.getByRole('button', { name: '添加术语' })).toBeDisabled();
    expect(within(table()).getByRole('button', { name: '编辑 Transformer' })).toBeDisabled();

    analysis.release();
    await analysis.run;
    refreshTick();

    expect(await within(table()).findByText('CUDA')).toBeInTheDocument();
    expect(screen.queryByText(LOCKED_NOTICE)).toBeNull();
    expect(screen.getByLabelText('新术语原文')).toHaveValue('GPU');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '添加术语' }));
    expect(await within(table()).findByText('GPU')).toBeInTheDocument();
    expect((await backend.app.customTermsStore.list()).entries.map((entry) => entry.source)).toEqual([
      'Transformer',
      'CUDA',
      'GPU',
    ]);
  });

  it('switches to read-only and keeps the unsaved input when a save hits the lock', async () => {
    const user = userEvent.setup();
    const backend = await startBackend();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await within(await screen.findByRole('table', { name: 'Custom Terms' })).findByText('Transformer');

    await user.type(screen.getByLabelText('新术语原文'), 'GPU');
    const analysis = holdPreAnalysis(backend, []);
    await analysis.holding;
    await clickWhenEnabled(user, screen.getByRole('button', { name: '添加术语' }));

    expect(await screen.findByText(LOCKED_NOTICE)).toBeInTheDocument();
    expect(screen.getByLabelText('新术语原文')).toHaveValue('GPU');
    expect(screen.getByRole('button', { name: '添加术语' })).toBeDisabled();

    analysis.release();
    await analysis.run;
    refreshTick();
    await waitFor(() => {
      expect(screen.queryByText(LOCKED_NOTICE)).toBeNull();
    });
    await clickWhenEnabled(user, screen.getByRole('button', { name: '添加术语' }));
    expect(await within(table()).findByText('GPU')).toBeInTheDocument();
  });
});
