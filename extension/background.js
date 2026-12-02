import { createCookieSync } from './cookieSync.js';

const browserClock = {
  now: () => Date.now(),
  setTimeout(callback, delayMs) {
    const handle = setTimeout(() => callback(), delayMs);
    return { cancel: () => clearTimeout(handle) };
  },
};

createCookieSync({
  cookies: chrome.cookies,
  alarms: chrome.alarms,
  storage: chrome.storage.local,
  runtime: chrome.runtime,
  fetch: (input, init) => fetch(input, init),
  clock: browserClock,
})
  .start()
  .catch(() => undefined);
