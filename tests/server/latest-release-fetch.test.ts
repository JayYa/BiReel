import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchLatestYtDlpRelease } from '../../src/server/environmentCheck/index.js';
import { listenOnFetchSafePort } from '../helpers/ports.js';

describe('Environment Check built-in latest yt-dlp release query', () => {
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

  it('reads the tag of the latest release', async () => {
    const url = await releaseServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ tag_name: '2025.11.12' }));
    });

    await expect(fetchLatestYtDlpRelease({ url })).resolves.toBe('2025.11.12');
  });

  it('treats a response it cannot parse as a failed query', async () => {
    const url = await releaseServer((_req, res) => {
      res.end('<html>rate limited</html>');
    });

    await expect(fetchLatestYtDlpRelease({ url })).resolves.toBeNull();
  });

  it('treats a non-2xx response as a failed query', async () => {
    const url = await releaseServer((_req, res) => {
      res.statusCode = 403;
      res.end(JSON.stringify({ tag_name: '2025.11.12' }));
    });

    await expect(fetchLatestYtDlpRelease({ url })).resolves.toBeNull();
  });

  it('gives up on a release server that never answers and treats it as a failed query', async () => {
    const abandoned = Promise.withResolvers<'closed'>();
    const url = await releaseServer((_req, res) => {
      res.on('close', () => abandoned.resolve('closed'));
    });

    await expect(fetchLatestYtDlpRelease({ url, timeoutMs: 50 })).resolves.toBeNull();
    await expect(abandoned.promise).resolves.toBe('closed');
  });
});
