import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/client/App.js';
import { trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { clickWhenEnabled } from '../helpers/uiActions.js';

const CONFLICT_MESSAGE = '术语表已被预分析更新，请刷新后重新修改';

describe('设置页 Custom Terms 表格', () => {
  const { harnesses } = trackLifecycleResources();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  async function seedTerms(backend: TestAppHarness): Promise<void> {
    await fs.writeFile(
      path.join(backend.dataDir, 'custom-terms.json'),
      JSON.stringify({
        version: 2,
        entries: [
          { id: 't1', source: 'Transformer', target: '变换器', note: '机器学习', origin: 'manual' },
          {
            id: 't2',
            source: 'Jensen Huang',
            target: '',
            note: '',
            origin: 'preAnalysis',
            originVideoTitle: 'GTC Keynote',
          },
        ],
      }),
    );
    await backend.restart();
  }

  async function renderSettings(seed = false): Promise<TestAppHarness> {
    const backend = await createTestApp();
    harnesses.push(backend);
    if (seed) await seedTerms(backend);
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await screen.findByRole('table', { name: 'Custom Terms' });
    return backend;
  }

  const table = () => screen.getByRole('table', { name: 'Custom Terms' });
  const bodyRows = () => within(table()).getAllByRole('row').slice(1);
  const rowFor = (source: string) => {
    const row = bodyRows().find((item) => within(item).queryByText(source));
    if (!row) throw new Error(`no row for ${source}`);
    return row;
  };

  it('lists terms with a read-only origin column and filters by source', async () => {
    const user = userEvent.setup();
    await renderSettings(true);

    await waitFor(() => {
      expect(bodyRows()).toHaveLength(2);
    });
    expect(
      within(table())
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['原文', '译文', '适用场景', '来源', '操作']);
    const cells = (source: string) =>
      within(rowFor(source))
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
    expect(cells('Transformer').slice(0, 4)).toEqual(['Transformer', '变换器', '机器学习', '手动']);
    expect(cells('Jensen Huang').slice(0, 4)).toEqual(['Jensen Huang', '（保留原文）', '', '预分析 · GTC Keynote']);
    expect(within(table()).queryByRole('textbox')).toBeNull();

    await user.type(screen.getByLabelText('按原文搜索'), 'jensen');
    await waitFor(() => {
      expect(bodyRows()).toHaveLength(1);
    });
    expect(rowFor('Jensen Huang')).toBeInTheDocument();
  });

  it('adds, edits and deletes terms one at a time and persists each change', async () => {
    const user = userEvent.setup();
    const backend = await renderSettings();

    await user.type(screen.getByLabelText('新术语原文'), 'Transformer');
    await user.type(screen.getByLabelText('新术语译文'), '变压器');
    await user.type(screen.getByLabelText('新术语适用场景'), '电力');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '添加术语' }));

    await waitFor(() => {
      expect(within(rowFor('Transformer')).getByText('变压器')).toBeInTheDocument();
    });
    expect(screen.getByLabelText('新术语原文')).toHaveValue('');

    await user.click(within(rowFor('Transformer')).getByRole('button', { name: '编辑 Transformer' }));
    const target = screen.getByLabelText('编辑译文');
    await user.clear(target);
    await user.type(target, '变换器');
    await user.click(screen.getByRole('button', { name: '保存术语' }));

    await waitFor(() => {
      expect(within(rowFor('Transformer')).getByText('变换器')).toBeInTheDocument();
    });
    expect((await backend.app.customTermsStore.list()).entries).toMatchObject([
      { source: 'Transformer', target: '变换器', note: '电力', origin: 'manual' },
    ]);

    await user.click(within(rowFor('Transformer')).getByRole('button', { name: '删除 Transformer' }));
    await waitFor(() => {
      expect(bodyRows()).toHaveLength(0);
    });
    expect((await backend.app.customTermsStore.list()).entries).toEqual([]);
  });

  it('shows the conflict notice and keeps the unsaved input when the table changed since it was loaded', async () => {
    const user = userEvent.setup();
    const backend = await renderSettings();

    await backend.app.customTermsStore.add(0, { source: 'CUDA', target: '', note: '' });

    await user.type(screen.getByLabelText('新术语原文'), 'GPU');
    await user.type(screen.getByLabelText('新术语译文'), '图形处理器');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '添加术语' }));

    expect(await screen.findByText(CONFLICT_MESSAGE)).toBeInTheDocument();
    expect(screen.getByLabelText('新术语原文')).toHaveValue('GPU');
    expect(screen.getByLabelText('新术语译文')).toHaveValue('图形处理器');

    await user.click(screen.getByRole('button', { name: '刷新术语表' }));
    await waitFor(() => {
      expect(rowFor('CUDA')).toBeInTheDocument();
    });
    expect(screen.queryByText(CONFLICT_MESSAGE)).toBeNull();
    expect(screen.getByLabelText('新术语原文')).toHaveValue('GPU');

    await clickWhenEnabled(user, screen.getByRole('button', { name: '添加术语' }));
    await waitFor(() => {
      expect(rowFor('GPU')).toBeInTheDocument();
    });
  });
});
