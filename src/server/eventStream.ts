import type { Clock } from './clock.js';

interface StreamClient {
  readonly writableEnded: boolean;
  readonly destroyed: boolean;
  status(code: number): void;
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  once(event: 'close', listener: () => void): void;
  write(frame: string): void;
  end(): void;
}

interface StreamEvent {
  type: string;
}
interface EventSource<E> {
  snapshot(): E;
  subscribe(listener: (event: E) => void): () => void;
}

function frame(event: StreamEvent) {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function createEventStream<E extends StreamEvent>(clock: Clock, sources: EventSource<E>[]) {
  const clients = new Set<StreamClient>();
  let closed = false;
  function broadcast(data: string) {
    for (const client of clients) {
      if (client.writableEnded || client.destroyed) clients.delete(client);
      else client.write(data);
    }
  }
  const unsubscribe = sources.map((source) =>
    source.subscribe((event) => {
      if (clients.size) broadcast(frame(event));
    }),
  );
  const heartbeat = clock.setInterval(() => broadcast(': keepalive\n\n'), 25_000);
  heartbeat.unref();
  return {
    attach(res: StreamClient) {
      if (res.destroyed || res.writableEnded) return;
      if (closed) {
        res.end();
        return;
      }
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      res.once('close', () => clients.delete(res));
      for (const source of sources) res.write(frame(source.snapshot()));
      clients.add(res);
    },
    close() {
      if (closed) return;
      closed = true;
      heartbeat.cancel();
      for (const stop of unsubscribe) stop();
      for (const client of clients) if (!client.writableEnded && !client.destroyed) client.end();
      clients.clear();
    },
  };
}
