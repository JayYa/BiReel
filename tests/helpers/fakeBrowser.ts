import type { PushedCookie } from '../../src/server/companionExtension.js';

type Listener<Args extends unknown[]> = (...args: Args) => unknown;

export interface FakeEvent<Args extends unknown[]> {
  addListener(listener: Listener<Args>): void;
  fire(...args: Args): unknown[];
}

function createFakeEvent<Args extends unknown[]>(): FakeEvent<Args> {
  const listeners: Array<Listener<Args>> = [];
  return {
    addListener: (listener) => void listeners.push(listener),
    fire: (...args) => listeners.map((listener) => listener(...args)),
  };
}

export interface FakeCookieChange {
  cookie: PushedCookie;
  removed: boolean;
  cause: string;
}

export interface SyncRecord {
  at: string;
  ok: boolean;
  cookieCount?: number;
  error?: string;
}

interface Waiter {
  key: string;
  resolve: (value: unknown) => void;
}

export interface NetworkCall {
  url: string;
  method: string;
}

export interface FakeBrowser {
  chrome: {
    cookies: {
      getAll(details: { domain: string }): Promise<PushedCookie[]>;
      onChanged: FakeEvent<[FakeCookieChange]>;
    };
    alarms: {
      get(name: string): Promise<{ name: string; periodInMinutes?: number } | undefined>;
      create(name: string, info: { periodInMinutes: number }): Promise<void>;
      onAlarm: FakeEvent<[{ name: string }]>;
    };
    storage: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
    runtime: {
      onStartup: FakeEvent<[]>;
      onInstalled: FakeEvent<[{ reason: string }]>;
      onMessage: FakeEvent<[unknown, unknown, (response: unknown) => void]>;
    };
  };
  fetch: typeof fetch;
  networkCalls: NetworkCall[];
  alarmPeriods(): Map<string, number | undefined>;
  setCookie(cookie: PushedCookie): void;
  removeCookie(cookie: PushedCookie): void;
  listenOn(port: number, baseUrl: string | null): void;
  nextSyncRecord(): Promise<SyncRecord>;
  stored(key: string): unknown;
}

function isSyncRecord(value: unknown): value is SyncRecord {
  return Boolean(value) && typeof value === 'object' && value !== null && 'ok' in value && 'at' in value;
}

function cookieKey(cookie: PushedCookie): string {
  return `${cookie.domain}|${cookie.path}|${cookie.name}`;
}

function domainMatches(cookieDomain: string, domain: string): boolean {
  const host = cookieDomain.replace(/^\./, '');
  return host === domain || host.endsWith(`.${domain}`);
}

export function createFakeBrowser(options: { extensionOrigin: string }): FakeBrowser {
  const jar = new Map<string, PushedCookie>();
  const alarms = new Map<string, number | undefined>();
  const storage = new Map<string, unknown>();
  const waiters: Waiter[] = [];
  const ports = new Map<number, string>();
  const networkCalls: NetworkCall[] = [];
  const onChanged = createFakeEvent<[FakeCookieChange]>();

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? 'GET';
    networkCalls.push({ url: url.href, method });
    const baseUrl = url.hostname === '127.0.0.1' ? ports.get(Number(url.port)) : undefined;
    if (!baseUrl) {
      throw new TypeError('Failed to fetch');
    }
    const headers = new Headers(init?.headers);
    if (method !== 'GET') {
      headers.set('Origin', options.extensionOrigin);
    }
    return fetch(`${baseUrl}${url.pathname}${url.search}`, { ...init, headers });
  };

  return {
    chrome: {
      cookies: {
        getAll: async ({ domain }) =>
          [...jar.values()].filter((cookie) => domainMatches(cookie.domain, domain)).map((cookie) => ({ ...cookie })),
        onChanged,
      },
      alarms: {
        get: async (name) => (alarms.has(name) ? { name, periodInMinutes: alarms.get(name) } : undefined),
        create: async (name, info) => void alarms.set(name, info.periodInMinutes),
        onAlarm: createFakeEvent(),
      },
      storage: {
        get: async (key) => (storage.has(key) ? { [key]: structuredClone(storage.get(key)) } : {}),
        set: async (items) => {
          for (const [key, value] of Object.entries(items)) {
            storage.set(key, structuredClone(value));
            for (const waiter of waiters.filter((w) => w.key === key)) {
              waiters.splice(waiters.indexOf(waiter), 1);
              waiter.resolve(structuredClone(value));
            }
          }
        },
      },
      runtime: {
        onStartup: createFakeEvent(),
        onInstalled: createFakeEvent(),
        onMessage: createFakeEvent(),
      },
    },
    fetch: fakeFetch,
    networkCalls,
    alarmPeriods: () => new Map(alarms),
    setCookie(cookie) {
      jar.set(cookieKey(cookie), { ...cookie });
      onChanged.fire({ cookie: { ...cookie }, removed: false, cause: 'explicit' });
    },
    removeCookie(cookie) {
      jar.delete(cookieKey(cookie));
      onChanged.fire({ cookie: { ...cookie }, removed: true, cause: 'explicit' });
    },
    listenOn(port, baseUrl) {
      if (baseUrl === null) {
        ports.delete(port);
      } else {
        ports.set(port, baseUrl);
      }
    },
    nextSyncRecord() {
      return new Promise((resolve, reject) => {
        waiters.push({
          key: 'lastSync',
          resolve: (value) =>
            isSyncRecord(value) ? resolve(value) : reject(new Error('lastSync is not a sync record')),
        });
      });
    },
    stored: (key) => structuredClone(storage.get(key)),
  };
}
