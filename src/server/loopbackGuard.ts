import type { NextFunction, Request, Response } from 'express';
import { COMPANION_EXTENSION_ORIGIN } from './syncedCookies.js';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

function parseHttpAuthority(value: string): URL | null {
  try {
    return new URL(`http://${value}`);
  } catch {
    return null;
  }
}

function portOf(url: URL): string {
  return url.port || '80';
}

function isLoopbackHost(hostHeader: string | undefined, localPort: number | undefined): boolean {
  if (!hostHeader || localPort === undefined) {
    return false;
  }
  const parsed = parseHttpAuthority(hostHeader);
  return parsed !== null && LOOPBACK_HOSTNAMES.has(parsed.hostname) && portOf(parsed) === String(localPort);
}

function isTrustedOrigin(originHeader: string | undefined): boolean {
  if (originHeader === undefined) {
    return true;
  }
  if (originHeader === COMPANION_EXTENSION_ORIGIN) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  return parsed.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(parsed.hostname);
}

export class LoopbackGuardError extends Error {
  readonly code: 'NON_LOOPBACK_HOST' | 'CROSS_SITE_REQUEST';

  constructor(code: LoopbackGuardError['code'], message: string) {
    super(message);
    this.name = 'LoopbackGuardError';
    this.code = code;
  }
}

export function loopbackGuard(req: Request, _res: Response, next: NextFunction): void {
  if (!isLoopbackHost(req.get('host'), req.socket.localPort)) {
    next(new LoopbackGuardError('NON_LOOPBACK_HOST', '只接受通过 127.0.0.1 或 localhost 访问 BiReel 的请求'));
    return;
  }
  if (!isTrustedOrigin(req.get('origin'))) {
    next(new LoopbackGuardError('CROSS_SITE_REQUEST', '拒绝来自其他网站的跨站请求'));
    return;
  }
  next();
}
