import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { AppStoreProvider, createAppStore, useAppStore, useAppStoreSnapshot } from '../../src/client/appStore/index.js';
import { createFakeJobEvents, createGatedApi, makeEnvironmentCheck, makeSettings } from '../helpers/fakeAppStoreApi.js';

function DownloadRoot() {
  const { settings } = useAppStoreSnapshot();
  const store = useAppStore();
  return (
    <div>
      <p>{settings ? settings.defaultDownloadDir : '加载中'}</p>
      <button type="button" onClick={() => void store.saveSettings({ defaultDownloadDir: '/saved' })}>
        保存
      </button>
    </div>
  );
}

describe('appStore React adapter', () => {
  afterEach(() => {
    cleanup();
  });

  it('re-renders readers when the store publishes and routes commands to the provided store', async () => {
    const api = createGatedApi();
    const store = createAppStore({ api: api.client, subscribeToJobEvents: createFakeJobEvents().subscribe });
    render(
      <AppStoreProvider store={store}>
        <DownloadRoot />
      </AppStoreProvider>,
    );
    expect(screen.getByText('加载中')).toBeInTheDocument();

    const loading = store.loadInitialData();
    api.fetchSettings.last().resolve(makeSettings({ defaultDownloadDir: '/downloads' }));
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    api.fetchJobs.last().resolve({ jobs: [], revision: 0 });
    await loading;
    expect(await screen.findByText('/downloads')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    api.updateSettings.last().resolve(makeSettings({ defaultDownloadDir: '/saved' }));

    expect(await screen.findByText('/saved')).toBeInTheDocument();
    expect(api.updateSettings.last().args).toEqual([{ defaultDownloadDir: '/saved' }]);
  });

  it('refuses to read the store outside a provider', () => {
    expect(() => render(<DownloadRoot />)).toThrow(/AppStoreProvider/);
  });
});
