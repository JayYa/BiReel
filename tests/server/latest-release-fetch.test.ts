import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createSystemHostAdapter } from '../../src/server/hostAdapter.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { listenOnFetchSafePort } from '../helpers/ports.js';

describe('system HostAdapter fetchLatestYtDlpRelease', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop();
      server?.closeAllConnections();
      await new Promise<void>((resolve) => server?.close(() => resolve()));
    }
  });

  async function releaseServer(handler: RequestListener): Promise<string> {
    const server = createServer(handler);
    servers.push(server);
    const port = await listenOnFetchSafePort(server);
    return `http://127.0.0.1:${port}/releases/latest`;
  }

  function adapterFor(url: string, timeoutMs?: number) {
    return createSystemHostAdapter({
      hostPlatform: createFakeHostPlatform('linux'),
      ytDlpLatestRelease: { url, timeoutMs },
    });
  }

  it('reads the tag of the latest release', async () => {
    const url = await releaseServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ tag_name: '2025.11.12' }));
    });

    await expect(adapterFor(url).fetchLatestYtDlpRelease()).resolves.toBe('2025.11.12');
  });

  it('treats a response it cannot parse as a failed query', async () => {
    const url = await releaseServer((_req, res) => {
      res.end('<html>rate limited</html>');
    });

    await expect(adapterFor(url).fetchLatestYtDlpRelease()).resolves.toBeNull();
  });

  it('treats a non-2xx response as a failed query', async () => {
    const url = await releaseServer((_req, res) => {
      res.statusCode = 403;
      res.end(JSON.stringify({ tag_name: '2025.11.12' }));
    });

    await expect(adapterFor(url).fetchLatestYtDlpRelease()).resolves.toBeNull();
  });

  it('gives up on a release server that never answers and treats it as a failed query', async () => {
    const abandoned = Promise.withResolvers<'closed'>();
    const url = await releaseServer((_req, res) => {
      res.on('close', () => abandoned.resolve('closed'));
    });

    await expect(adapterFor(url, 50).fetchLatestYtDlpRelease()).resolves.toBeNull();
    await expect(abandoned.promise).resolves.toBe('closed');
  });
});
