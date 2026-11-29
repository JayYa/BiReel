export declare const FIRST_PORT: number;
export declare const LAST_PORT: number;
export declare const PROBE_TIMEOUT_MS: number;
export declare const SYNC_RECORD_KEY: 'lastSync';
export declare const LAST_PORT_KEY: 'lastPort';
export declare const ALARM_NAME: string;
export declare const ALARM_PERIOD_MINUTES: number;
export declare const CHANGE_DEBOUNCE_MS: number;
export declare const SYNC_NOW_MESSAGE: string;

export interface BrowserCookie {
  domain: string;
  path: string;
  name: string;
  value: string;
  secure: boolean;
  httpOnly: boolean;
  expirationDate?: number;
}

export interface ListenerEvent<Listener> {
  addListener(listener: Listener): void;
}

export interface CookieSyncTimer {
  cancel(): void;
}

export interface CookieSyncClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): CookieSyncTimer;
}

export interface CookieSyncRecord {
  at: string;
  ok: boolean;
  cookieCount?: number;
  error?: string;
}

export interface CookieSyncDeps {
  cookies: {
    getAll(details: { domain: string }): Promise<BrowserCookie[]>;
    onChanged: ListenerEvent<(change: { cookie: BrowserCookie; removed: boolean }) => void>;
  };
  alarms: {
    get(name: string): Promise<unknown>;
    create(name: string, info: { periodInMinutes: number }): Promise<void>;
    onAlarm: ListenerEvent<(alarm: { name: string }) => void>;
  };
  storage: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  runtime: {
    onStartup: ListenerEvent<() => void>;
    onInstalled: ListenerEvent<() => void>;
    onMessage: ListenerEvent<(message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean>;
  };
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  clock: CookieSyncClock;
}

export interface CookieSync {
  start(): Promise<void>;
  sync(): Promise<CookieSyncRecord>;
}

export declare function createCookieSync(deps: CookieSyncDeps): CookieSync;
