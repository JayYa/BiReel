import http from 'node:http';
import { boundPort, listenOnFetchSafePort } from './ports.js';

export type ProxyIntercept = (req: http.IncomingMessage, res: http.ServerResponse, forward: () => void) => boolean;

export async function startGatedProxy(
  rawServers: http.Server[],
  targetBaseUrl: string,
  intercept: ProxyIntercept,
): Promise<string> {
  const target = new URL(targetBaseUrl);
  const proxy = http.createServer((req, res) => {
    const forward = () => {
      const upstream = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: target.host },
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      upstream.on('error', () => res.destroy());
      req.pipe(upstream);
    };
    if (!intercept(req, res, forward)) forward();
  });
  rawServers.push(proxy);
  await listenOnFetchSafePort(proxy);
  return `http://127.0.0.1:${boundPort(proxy)}`;
}

export function holdUntil(gate: Promise<unknown>, res: http.ServerResponse, forward: () => void): void {
  gate.then(forward, () => res.destroy());
}
