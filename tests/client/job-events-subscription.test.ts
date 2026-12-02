import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { subscribeToJobEvents } from '../../src/client/sse.js';
import type { JobSseEvent } from '../../src/shared/types.js';
import { listenOnFetchSafePort } from '../helpers/ports.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('job events subscription', () => {
  let backend: TestAppHarness | null = null;
  let unsubscribe: (() => void) | null = null;
  let stubServer: http.Server | null = null;

  afterEach(async () => {
    unsubscribe?.();
    unsubscribe = null;
    await backend?.cleanup();
    backend = null;
    const server = stubServer;
    stubServer = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('runs on a global EventSource like a browser does', () => {
    expect(typeof EventSource).toBe('function');
  });

  it('delivers the snapshot event from the server', async () => {
    const app = await createTestApp();
    backend = app;
    const firstEvent = new Promise<JobSseEvent>((resolve) => {
      unsubscribe = subscribeToJobEvents(`${app.baseUrl}/api/events`, resolve);
    });

    await expect(firstEvent).resolves.toEqual({ type: 'snapshot', jobs: [], revision: 0 });
  });

  it('skips an event whose Job is malformed and keeps delivering later events', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(`event: job_updated\ndata: ${JSON.stringify({ type: 'job_updated', job: { id: 'job-1' } })}\n\n`);
      res.write(`event: job_deleted\ndata: ${JSON.stringify({ type: 'job_deleted', jobId: 'job-1' })}\n\n`);
    });
    stubServer = server;
    const port = await listenOnFetchSafePort(server);
    const firstEvent = new Promise<JobSseEvent>((resolve) => {
      unsubscribe = subscribeToJobEvents(`http://127.0.0.1:${port}/api/events`, resolve);
    });

    await expect(firstEvent).resolves.toEqual({ type: 'job_deleted', jobId: 'job-1' });
  });
});
