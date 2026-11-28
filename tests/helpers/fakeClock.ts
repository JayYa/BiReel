import type { Clock, ClockTimer } from '../../src/server/clock.js';

export interface FakeClock extends Clock {
  advance(ms: number): Promise<void>;
  waitForTimer(delayMs: number): Promise<void>;
}

interface ScheduledTimer {
  id: number;
  dueAt: number;
  delayMs: number;
  intervalMs: number | null;
  callback: () => void;
}

export const FAKE_CLOCK_START_MS = Date.UTC(2026, 0, 1);

function settleCallbacks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function createFakeClock(startMs = FAKE_CLOCK_START_MS): FakeClock {
  let nowMs = startMs;
  let nextId = 1;
  const timers = new Map<number, ScheduledTimer>();
  const waiters: Array<{ delayMs: number; resolve: () => void }> = [];

  const schedule = (callback: () => void, delayMs: number, intervalMs: number | null): ClockTimer => {
    const id = nextId;
    nextId += 1;
    timers.set(id, { id, dueAt: nowMs + delayMs, delayMs, intervalMs, callback });
    for (const waiter of waiters.filter((w) => w.delayMs === delayMs)) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    return { cancel: () => void timers.delete(id), unref: () => {} };
  };

  const nextDue = (until: number): ScheduledTimer | undefined =>
    [...timers.values()]
      .filter((timer) => timer.dueAt <= until)
      .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id)[0];

  return {
    now: () => nowMs,
    setTimeout: (callback, delayMs) => schedule(callback, delayMs, null),
    setInterval: (callback, intervalMs) => schedule(callback, intervalMs, Math.max(1, intervalMs)),
    async advance(ms) {
      const target = nowMs + ms;
      for (let timer = nextDue(target); timer; timer = nextDue(target)) {
        nowMs = timer.dueAt;
        if (timer.intervalMs === null) {
          timers.delete(timer.id);
        } else {
          timer.dueAt += timer.intervalMs;
        }
        timer.callback();
        await settleCallbacks();
      }
      nowMs = target;
      await settleCallbacks();
    },
    waitForTimer(delayMs) {
      if ([...timers.values()].some((timer) => timer.delayMs === delayMs)) {
        return Promise.resolve();
      }
      return new Promise((resolve) => waiters.push({ delayMs, resolve }));
    },
  };
}
