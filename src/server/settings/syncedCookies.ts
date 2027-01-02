import fs from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '../../shared/guards.js';
import type { SyncedCookiesStatus } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import { CodedError } from '../codedError.js';
import { isoNow } from '../clock.js';
import { ensurePrivateDir, type PrivateFileModes } from './filePermissions.js';
import { atomicWriteText } from '../atomicWrite.js';

const COMPANION_EXTENSION_ID = 'ighlflclkcpokiapafflhbhplbljbghk';
export const COMPANION_EXTENSION_ORIGIN = `chrome-extension://${COMPANION_EXTENSION_ID}`;

export function resolveCompanionExtensionDir(): string {
  return path.resolve(import.meta.dirname, '../../../extension');
}

export const COMPANION_EXTENSION_IDENTITY = { app: 'BiReel', protocol: 1 } as const;

export interface PushedCookie {
  domain: string;
  path: string;
  name: string;
  value: string;
  secure: boolean;
  httpOnly: boolean;
  expirationDate?: number;
}

class SyncedCookiesInputError extends CodedError<'INVALID_COOKIE_PUSH'> {
  constructor(message: string) {
    super('INVALID_COOKIE_PUSH', message);
  }
}

class CookiePushOriginError extends CodedError<'UNTRUSTED_COOKIE_PUSH_ORIGIN'> {
  constructor() {
    super('UNTRUSTED_COOKIE_PUSH_ORIGIN', '只接受来自 BiReel 配套扩展的 Cookies 推送');
  }
}

const FIELD_SEPARATORS = /[\t\r\n]/;

function isCookieText(value: unknown): value is string {
  return typeof value === 'string' && !FIELD_SEPARATORS.test(value);
}

function parsePushedCookie(input: unknown): PushedCookie {
  if (!isRecord(input)) {
    throw new SyncedCookiesInputError('Cookie 条目格式无效');
  }
  const { domain, path: cookiePath, name, value, secure, httpOnly, expirationDate } = input;
  if (
    !isCookieText(domain) ||
    domain.length === 0 ||
    !isCookieText(cookiePath) ||
    !isCookieText(name) ||
    !isCookieText(value) ||
    typeof secure !== 'boolean' ||
    typeof httpOnly !== 'boolean' ||
    (expirationDate !== undefined && (typeof expirationDate !== 'number' || !Number.isFinite(expirationDate)))
  ) {
    throw new SyncedCookiesInputError('Cookie 条目字段无效');
  }
  return {
    domain,
    path: cookiePath || '/',
    name,
    value,
    secure,
    httpOnly,
    ...(expirationDate === undefined ? {} : { expirationDate }),
  };
}

function parseCookiePush(body: unknown): PushedCookie[] {
  if (!body || typeof body !== 'object' || !('cookies' in body) || !Array.isArray(body.cookies)) {
    throw new SyncedCookiesInputError('请求体需要包含 cookies 数组');
  }
  const entries: unknown[] = body.cookies;
  return entries.map(parsePushedCookie);
}

function isYouTubeCookie(cookie: PushedCookie): boolean {
  const host = cookie.domain.replace(/^\./, '').toLowerCase();
  return host === 'youtube.com' || host.endsWith('.youtube.com');
}

function toNetscapeLine(cookie: PushedCookie): string {
  const domainField = cookie.httpOnly ? `#HttpOnly_${cookie.domain}` : cookie.domain;
  const expiry = cookie.expirationDate === undefined ? 0 : Math.floor(cookie.expirationDate);
  return [
    domainField,
    cookie.domain.startsWith('.') ? 'TRUE' : 'FALSE',
    cookie.path,
    cookie.secure ? 'TRUE' : 'FALSE',
    String(expiry),
    cookie.name,
    cookie.value,
  ].join('\t');
}

function parseStatus(raw: string): SyncedCookiesStatus | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const { syncedAt, cookieCount } = parsed;
  if (typeof syncedAt !== 'string' || typeof cookieCount !== 'number') {
    return null;
  }
  return { syncedAt, cookieCount };
}

interface SyncedCookiesStoreOptions {
  dataDir: string;
  privateModes: PrivateFileModes | null;
  clock: Clock;
}

export class SyncedCookiesStore {
  private readonly filePath: string;
  private readonly statusPath: string;
  private readonly options: SyncedCookiesStoreOptions;
  private saveChain: Promise<void> = Promise.resolve();

  constructor(options: SyncedCookiesStoreOptions) {
    this.options = options;
    this.filePath = path.join(options.dataDir, 'synced-cookies.txt');
    this.statusPath = path.join(options.dataDir, 'synced-cookies.json');
  }

  async receivePush(origin: string | undefined, body: unknown): Promise<SyncedCookiesStatus> {
    if (origin !== COMPANION_EXTENSION_ORIGIN) {
      throw new CookiePushOriginError();
    }
    return this.save(parseCookiePush(body));
  }

  private async save(cookies: PushedCookie[]): Promise<SyncedCookiesStatus> {
    const run = this.saveChain.then(() => this.write(cookies));
    this.saveChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async status(): Promise<SyncedCookiesStatus | null> {
    if (!(await this.isSynced())) {
      return null;
    }
    try {
      return parseStatus(await fs.readFile(this.statusPath, 'utf8'));
    } catch {
      return null;
    }
  }

  async fileIfSynced(): Promise<string | null> {
    return (await this.isSynced()) ? this.filePath : null;
  }

  private async isSynced(): Promise<boolean> {
    try {
      await fs.access(this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  private async write(cookies: PushedCookie[]): Promise<SyncedCookiesStatus> {
    const kept = cookies.filter(isYouTubeCookie);
    const content = ['# Netscape HTTP Cookie File', ...kept.map(toNetscapeLine), ''].join('\n');
    const status: SyncedCookiesStatus = {
      syncedAt: isoNow(this.options.clock),
      cookieCount: kept.length,
    };
    const writeOptions = { mode: this.options.privateModes?.file };
    await ensurePrivateDir(this.options.dataDir, this.options.privateModes);
    await atomicWriteText(this.filePath, content, writeOptions);
    await atomicWriteText(this.statusPath, JSON.stringify(status, null, 2), writeOptions);
    return status;
  }
}
