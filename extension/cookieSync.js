export const FIRST_PORT = 3179;
export const LAST_PORT = 3199;
export const PROBE_TIMEOUT_MS = 2_000;
export const SYNC_RECORD_KEY = 'lastSync';
export const LAST_PORT_KEY = 'lastPort';
export const ALARM_NAME = 'bireel-cookie-sync';
export const ALARM_PERIOD_MINUTES = 30;
export const CHANGE_DEBOUNCE_MS = 5_000;
export const SYNC_NOW_MESSAGE = 'bireel-sync-now';

const YOUTUBE_DOMAIN = 'youtube.com';
const LOGIN_COOKIE_NAMES = new Set(['SID', '__Secure-1PSID', '__Secure-3PSID']);
const NOT_RUNNING = '未找到正在运行的 BiReel';

function isYouTubeDomain(domain) {
  const host = domain.replace(/^\./, '');
  return host === YOUTUBE_DOMAIN || host.endsWith(`.${YOUTUBE_DOMAIN}`);
}

export function createCookieSync({ cookies, alarms, storage, runtime, fetch, clock }) {
  async function request(url, init) {
    const controller = new AbortController();
    const timer = clock.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      timer.cancel();
    }
  }

  async function isBiReel(port) {
    try {
      const res = await request(`http://127.0.0.1:${port}/api/extension/identity`, { method: 'GET' });
      if (!res.ok) {
        return false;
      }
      const body = await res.json();
      return body?.app === 'BiReel' && body?.protocol === 1;
    } catch {
      return false;
    }
  }

  async function findPort() {
    const stored = await storage.get(LAST_PORT_KEY);
    const lastPort = stored[LAST_PORT_KEY];
    const candidates = [];
    if (typeof lastPort === 'number') {
      candidates.push(lastPort);
    }
    for (let port = FIRST_PORT; port <= LAST_PORT; port += 1) {
      if (port !== lastPort) {
        candidates.push(port);
      }
    }
    for (const port of candidates) {
      if (await isBiReel(port)) {
        return port;
      }
    }
    return null;
  }

  async function readCookies() {
    const all = await cookies.getAll({ domain: YOUTUBE_DOMAIN });
    if (!all.some((cookie) => LOGIN_COOKIE_NAMES.has(cookie.name))) {
      return [];
    }
    return all.map((cookie) => ({
      domain: cookie.domain,
      path: cookie.path,
      name: cookie.name,
      value: cookie.value,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    }));
  }

  async function push() {
    const port = await findPort();
    if (port === null) {
      return { ok: false, error: NOT_RUNNING };
    }
    await storage.set({ [LAST_PORT_KEY]: port });
    const res = await request(`http://127.0.0.1:${port}/api/extension/cookies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookies: await readCookies() }),
    });
    const body = await res.json();
    if (!res.ok || typeof body?.cookieCount !== 'number') {
      return { ok: false, error: typeof body?.error === 'string' ? body.error : `BiReel 返回 ${res.status}` };
    }
    return { ok: true, cookieCount: body.cookieCount };
  }

  async function runSync() {
    let outcome;
    try {
      outcome = await push();
    } catch {
      outcome = { ok: false, error: NOT_RUNNING };
    }
    const record = { at: new Date(clock.now()).toISOString(), ...outcome };
    await storage.set({ [SYNC_RECORD_KEY]: record }).catch(() => undefined);
    return record;
  }

  let queue = Promise.resolve();

  function sync() {
    const next = queue.then(runSync);
    queue = next;
    return next;
  }

  let pendingChange = null;

  function onCookieChanged({ cookie }) {
    if (!isYouTubeDomain(cookie.domain)) {
      return;
    }
    pendingChange?.cancel();
    pendingChange = clock.setTimeout(() => {
      pendingChange = null;
      sync().catch(() => undefined);
    }, CHANGE_DEBOUNCE_MS);
  }

  function onMessage(message, _sender, sendResponse) {
    if (message?.type !== SYNC_NOW_MESSAGE) {
      return false;
    }
    sync()
      .then(sendResponse)
      .catch(() => undefined);
    return true;
  }

  async function ensureAlarm() {
    try {
      if (!(await alarms.get(ALARM_NAME))) {
        await alarms.create(ALARM_NAME, { periodInMinutes: ALARM_PERIOD_MINUTES });
      }
    } catch {
      return;
    }
  }

  return {
    start() {
      runtime.onStartup.addListener(() => {
        sync().catch(() => undefined);
      });
      runtime.onInstalled.addListener(() => {
        sync().catch(() => undefined);
      });
      runtime.onMessage.addListener(onMessage);
      cookies.onChanged.addListener(onCookieChanged);
      alarms.onAlarm.addListener((alarm) => {
        if (alarm.name === ALARM_NAME) {
          sync().catch(() => undefined);
        }
      });
      return ensureAlarm();
    },
    sync,
  };
}
