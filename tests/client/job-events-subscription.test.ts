import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient } from '../../src/client/api.js';
import { type AppStore, createAppStore } from '../../src/client/appStore/index.js';
import { createGatedApi, makeJob } from '../helpers/fakeAppStoreApi.js';
import { listenOnFetchSafePort } from '../helpers/ports.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('job events subscription', () => {
  let backend: TestAppHarness | null = null;
  let store: AppStore | null = null;
  let stubServer: http.Server | null = null;

  afterEach(async () => {
    store?.dispose();
    store = null;
    await backend?.cleanup();
    backend = null;
    const server = stubServer;
    stubServer = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('delivers the snapshot event from the server', async () => {
    const app = await createTestApp();
    backend = app;
    const api = createGatedApi();
    store = createAppStore({
      api: {
        ...api.client,
        getEventsUrl: () => createApiClient(app.baseUrl).getEventsUrl(),
      },
    });
    store.start();

    await expect.poll(() => store?.getSnapshot().jobsLoaded).toBe(true);
    expect(store.getSnapshot().jobs).toEqual([]);
  });

  it('skips an event whose Job is malformed and keeps delivering later events', async () => {
    const validJob = makeJob('job-2', 'queued_download', 1);
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(`event: job_updated\ndata: ${JSON.stringify({ type: 'job_updated', job: { id: 'job-1' } })}\n\n`);
      res.write(`event: job_updated\ndata: ${JSON.stringify({ type: 'job_updated', job: validJob })}\n\n`);
    });
    stubServer = server;
    const port = await listenOnFetchSafePort(server);
    const api = createGatedApi();
    store = createAppStore({
      api: {
        ...api.client,
        getEventsUrl: () => `http://127.0.0.1:${port}/api/events`,
      },
    });
    store.start();

    await expect.poll(() => store?.getSnapshot().jobs).toEqual([validJob]);
  });
});
