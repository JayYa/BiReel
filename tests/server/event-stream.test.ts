import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { createEventStream } from '../../src/server/eventStream.js';
import { createFakeClock } from '../helpers/fakeClock.js';

class Client extends EventEmitter {
  frames: string[] = [];
  writableEnded = false;
  destroyed = false;
  status() {}
  setHeader() {}
  flushHeaders() {}
  write(frame: string) {
    this.frames.push(frame);
  }
  end() {
    this.writableEnded = true;
  }
}

it('replays sources in order before live events and stops heartbeats on disconnect or shutdown', async () => {
  const clock = createFakeClock();
  const events = new EventEmitter();
  const stream = createEventStream(
    clock,
    ['first', 'second'].map((type) => ({
      snapshot: () => ({ type }),
      subscribe(listener: (event: { type: string }) => void) {
        events.on(type, listener);
        return () => events.off(type, listener);
      },
    })),
  );
  const client = new Client();
  const other = new Client();
  stream.attach(client);
  stream.attach(other);
  events.emit('second', { type: 'changed' });
  client.emit('close');
  await clock.advance(25000);
  const frames = ['first', 'second', 'changed'].map(
    (type) => 'event: ' + type + '\ndata: ' + JSON.stringify({ type }) + '\n\n',
  );
  expect(client.frames).toEqual(frames);
  expect(other.frames).toEqual([...frames, ': keepalive\n\n']);
  stream.close();
  expect(other.writableEnded).toBe(true);
  expect(events.listenerCount('second')).toBe(0);
});
