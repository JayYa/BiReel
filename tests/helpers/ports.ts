import { createServer, type AddressInfo, type Server } from 'node:net';
import type { BiReelApp } from '../../src/server/app.js';

/**
 * Ports Node's fetch refuses to connect to ("fetch failed: bad port"), from the WHATWG
 * Fetch "bad port" list. An OS-assigned listen(0) port can land on one of them (seen on
 * Windows), so test servers re-listen until they get a port fetch accepts.
 */
const FETCH_BAD_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101,
  102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427,
  465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990,
  993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667,
  6668, 6669, 6679, 6697, 10080,
]);

const HOST = '127.0.0.1';

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

async function retryUntilFetchSafe<T extends { port: number }>(
  listen: () => Promise<T>,
  close: () => Promise<void>,
): Promise<T> {
  for (;;) {
    const bound = await listen();
    if (!FETCH_BAD_PORTS.has(bound.port)) return bound;
    await close();
  }
}

/** Listens on an OS-assigned 127.0.0.1 port that fetch can reach; returns the port. */
export async function listenOnFetchSafePort(server: Server): Promise<number> {
  const bound = await retryUntilFetchSafe(
    () =>
      new Promise<{ port: number }>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, HOST, () => {
          server.off('error', reject);
          resolve({ port: (server.address() as AddressInfo).port });
        });
      }),
    () => closeServer(server),
  );
  return bound.port;
}

/** Starts a BiReel app on an OS-assigned 127.0.0.1 port that fetch can reach. */
export function startAppOnFetchSafePort(app: BiReelApp): Promise<{ url: string; port: number }> {
  return retryUntilFetchSafe(
    () => app.start(0, HOST),
    () => closeServer(app.server),
  );
}

/**
 * Picks a free port that fetch can reach, for APIs that take a fixed port number
 * (e.g. startBiReelServer). The port is released before returning.
 */
export async function freeFetchSafePort(): Promise<number> {
  const server = createServer();
  const port = await listenOnFetchSafePort(server);
  await closeServer(server);
  return port;
}
