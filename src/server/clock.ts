import {
  clearInterval as nodeClearInterval,
  clearTimeout as nodeClearTimeout,
  setInterval as nodeSetInterval,
  setTimeout as nodeSetTimeout,
} from 'node:timers';

export interface ClockTimer {
  cancel(): void;
  unref(): void;
}

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): ClockTimer;
  setInterval(callback: () => void, intervalMs: number): ClockTimer;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(callback, delayMs) {
    const handle = nodeSetTimeout(callback, delayMs);
    return { cancel: () => nodeClearTimeout(handle), unref: () => void handle.unref() };
  },
  setInterval(callback, intervalMs) {
    const handle = nodeSetInterval(callback, intervalMs);
    return { cancel: () => nodeClearInterval(handle), unref: () => void handle.unref() };
  },
};

export function isoNow(clock: Clock): string {
  return new Date(clock.now()).toISOString();
}

export function sleep(clock: Clock, delayMs: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = clock.setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, delayMs);
    function abort() {
      timer.cancel();
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}
