import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createHostPlatform } from '../../src/server/hostPlatform.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

interface RawEventStream {
  text: () => string;
  waitFor: (predicate: (text: string) => boolean) => Promise<void>;
  close: () => void;
}

function openRawEventStream(url: string): RawEventStream {
  let received = '';
  const waiters: Array<{ predicate: (text: string) => boolean; resolve: () => void }> = [];
  const req = http.get(url, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      received += chunk;
      for (const waiter of waiters.filter((w) => w.predicate(received))) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    });
  });
  req.on('error', () => {});
  return {
    text: () => received,
    waitFor: (predicate) =>
      predicate(received)
        ? Promise.resolve()
        : new Promise((resolve) => waiters.push({ predicate, resolve })),
    close: () => req.destroy(),
  };
}

const keepalives = (text: string): number => text.split(': keepalive').length - 1;

describe('job event stream heartbeat', () => {
  const harnesses: TestAppHarness[] = [];
  const streams: RawEventStream[] = [];

  afterEach(async () => {
    for (const stream of streams.splice(0)) {
      stream.close();
    }
    for (const harness of harnesses.splice(0)) {
      await harness.cleanup();
    }
  });

  it('an idle event stream receives a keepalive comment every 25 seconds', async () => {
    const clock = createFakeClock();
    const harness = await createTestApp({ hostPlatform: createHostPlatform({ platform: 'linux', clock }) });
    harnesses.push(harness);
    const stream = openRawEventStream(`${harness.baseUrl}/api/events`);
    streams.push(stream);
    await stream.waitFor((text) => text.includes('event: snapshot'));

    await clock.advance(24_999);
    expect(keepalives(stream.text())).toBe(0);

    await clock.advance(1);
    await stream.waitFor((text) => keepalives(text) === 1);

    await clock.advance(25_000);
    await stream.waitFor((text) => keepalives(text) === 2);
  });
});
