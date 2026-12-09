import { afterEach, describe, expect, it } from 'vitest';
import { createCookieSync } from '../../extension/cookieSync.js';
import { isPublicSettings } from '../../src/shared/payloadGuards.js';
import { companionExtensionOrigin, LOGIN_COOKIES } from '../helpers/companionExtension.js';
import { readJson } from '../helpers/narrow.js';
import type { PushedCookie } from '../../src/server/companionExtension.js';
import { createFakeBrowser, type FakeBrowser } from '../helpers/fakeBrowser.js';
import { createFakeClock, type FakeClock } from '../helpers/fakeClock.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('Companion Extension cookie sync', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function startApp(): Promise<TestAppHarness> {
    const harness = await createTestApp();
    harnesses.push(harness);
    return harness;
  }

  async function loggedInBrowser(): Promise<FakeBrowser> {
    const browser = createFakeBrowser({ extensionOrigin: await companionExtensionOrigin() });
    for (const cookie of LOGIN_COOKIES) {
      browser.setCookie(cookie);
    }
    return browser;
  }

  function startExtension(browser: FakeBrowser, clock: FakeClock): Promise<void> {
    return createCookieSync({ ...browser.chrome, fetch: browser.fetch, clock }).start();
  }

  async function syncedCookieCount(app: TestAppHarness): Promise<number | null> {
    const settings = await readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
    return settings.syncedCookies?.cookieCount ?? null;
  }

  function probedPorts(browser: FakeBrowser): number[] {
    return browser.networkCalls
      .filter((call) => call.url.endsWith('/api/extension/identity'))
      .map((call) => Number(new URL(call.url).port));
  }

  it('finds BiReel on a fallback port when the browser starts and pushes the YouTube login', async () => {
    const app = await startApp();
    const browser = await loggedInBrowser();
    browser.listenOn(3185, app.baseUrl);
    await startExtension(browser, createFakeClock());

    const synced = browser.nextSyncRecord();
    browser.chrome.runtime.onStartup.fire();

    expect(await synced).toMatchObject({ ok: true, cookieCount: 3 });
    expect(await syncedCookieCount(app)).toBe(3);
    expect(probedPorts(browser)).toEqual([3179, 3180, 3181, 3182, 3183, 3184, 3185]);
  });

  it('tries the port of the last successful sync first, then probes again when BiReel has moved', async () => {
    const app = await startApp();
    const browser = await loggedInBrowser();
    browser.listenOn(3185, app.baseUrl);
    const clock = createFakeClock();
    await startExtension(browser, clock);
    const first = browser.nextSyncRecord();
    browser.chrome.runtime.onStartup.fire();
    await first;
    browser.networkCalls.length = 0;

    const second = browser.nextSyncRecord();
    browser.chrome.alarms.onAlarm.fire({ name: 'bireel-cookie-sync' });
    await second;
    expect(probedPorts(browser)).toEqual([3185]);

    browser.listenOn(3185, null);
    browser.listenOn(3181, app.baseUrl);
    browser.networkCalls.length = 0;
    const third = browser.nextSyncRecord();
    browser.chrome.alarms.onAlarm.fire({ name: 'bireel-cookie-sync' });

    expect(await third).toMatchObject({ ok: true });
    expect(probedPorts(browser)).toEqual([3185, 3179, 3180, 3181]);
  });

  it('syncs every 30 minutes through a recurring alarm that survives service worker restarts', async () => {
    const app = await startApp();
    const browser = await loggedInBrowser();
    browser.listenOn(3179, app.baseUrl);
    const clock = createFakeClock();
    await startExtension(browser, clock);
    expect(browser.alarmPeriods()).toEqual(new Map([['bireel-cookie-sync', 30]]));

    const synced = browser.nextSyncRecord();
    browser.chrome.alarms.onAlarm.fire({ name: 'something-else' });
    browser.chrome.alarms.onAlarm.fire({ name: 'bireel-cookie-sync' });

    expect(await synced).toMatchObject({ ok: true, cookieCount: 3 });
    expect(await syncedCookieCount(app)).toBe(3);
    expect(pushCount(browser)).toBe(1);
  });

  it('merges a burst of YouTube cookie changes into one push 5 seconds after the last change', async () => {
    const app = await startApp();
    const browser = await loggedInBrowser();
    browser.listenOn(3179, app.baseUrl);
    const clock = createFakeClock();
    await startExtension(browser, clock);

    browser.setCookie({ ...loginCookie('SID'), value: 'sid-v2' });
    await clock.advance(3_000);
    browser.setCookie({ domain: '.google.com', path: '/', name: 'NID', value: 'n', secure: true, httpOnly: true });
    browser.setCookie({ domain: 'www.youtube.com', path: '/', name: 'YSC', value: 'y', secure: true, httpOnly: true });
    await clock.advance(4_999);
    expect(pushCount(browser)).toBe(0);

    const synced = browser.nextSyncRecord();
    await clock.advance(1);

    expect(await synced).toMatchObject({ ok: true, cookieCount: 4 });
    expect(pushCount(browser)).toBe(1);
    expect(await syncedCookieCount(app)).toBe(4);
  });

  it('ignores cookie changes outside youtube.com', async () => {
    const app = await startApp();
    const browser = await loggedInBrowser();
    browser.listenOn(3179, app.baseUrl);
    const clock = createFakeClock();
    await startExtension(browser, clock);

    browser.setCookie({ domain: '.google.com', path: '/', name: 'NID', value: 'n', secure: true, httpOnly: true });
    browser.setCookie({ domain: 'notyoutube.com', path: '/', name: 'X', value: 'x', secure: false, httpOnly: false });
    await clock.advance(60_000);

    expect(pushCount(browser)).toBe(0);
  });

  it('pushes an empty set when the user logs out of YouTube, clearing the Synced Cookies', async () => {
    const app = await startApp();
    const browser = await loggedInBrowser();
    browser.listenOn(3179, app.baseUrl);
    const clock = createFakeClock();
    await startExtension(browser, clock);
    const loggedIn = browser.nextSyncRecord();
    browser.chrome.runtime.onStartup.fire();
    await loggedIn;
    expect(await syncedCookieCount(app)).toBe(3);

    browser.removeCookie(loginCookie('SID'));
    browser.removeCookie(loginCookie('HSID'));
    const loggedOut = browser.nextSyncRecord();
    await clock.advance(5_000);

    expect(await loggedOut).toMatchObject({ ok: true, cookieCount: 0 });
    expect(await syncedCookieCount(app)).toBe(0);
  });

  it('fails quietly while BiReel is not running and succeeds on the next trigger', async () => {
    const app = await startApp();
    const browser = await loggedInBrowser();
    const clock = createFakeClock(Date.UTC(2026, 10, 29, 9, 0));
    await startExtension(browser, clock);

    const failed = browser.nextSyncRecord();
    browser.chrome.runtime.onStartup.fire();
    expect(await failed).toEqual({ at: '2026-11-29T09:00:00.000Z', ok: false, error: '未找到正在运行的 BiReel' });
    expect(probedPorts(browser)).toHaveLength(21);

    browser.listenOn(3190, app.baseUrl);
    await clock.advance(60_000);
    const retried = browser.nextSyncRecord();
    browser.chrome.alarms.onAlarm.fire({ name: 'bireel-cookie-sync' });

    expect(await retried).toMatchObject({ at: '2026-11-29T09:01:00.000Z', ok: true, cookieCount: 3 });
    expect(await syncedCookieCount(app)).toBe(3);
  });

  it('syncs on install and on demand from the popup, answering with the sync result', async () => {
    const app = await startApp();
    const browser = await loggedInBrowser();
    browser.listenOn(3179, app.baseUrl);
    await startExtension(browser, createFakeClock());

    const installed = browser.nextSyncRecord();
    browser.chrome.runtime.onInstalled.fire({ reason: 'install' });
    await installed;

    const response = new Promise((resolve) => {
      const keepsChannelOpen = browser.chrome.runtime.onMessage.fire({ type: 'bireel-sync-now' }, {}, resolve);
      expect(keepsChannelOpen).toContain(true);
    });
    expect(await response).toMatchObject({ ok: true, cookieCount: 3 });
    expect(pushCount(browser)).toBe(2);
  });
});

function loginCookie(name: string): PushedCookie {
  const cookie = LOGIN_COOKIES.find((candidate) => candidate.name === name);
  if (!cookie) {
    throw new Error(`no login cookie named ${name}`);
  }
  return cookie;
}

function pushCount(browser: FakeBrowser): number {
  return browser.networkCalls.filter((call) => call.url.endsWith('/api/extension/cookies')).length;
}
