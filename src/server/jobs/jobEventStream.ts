import type { Response } from 'express';
import type { JobSseEvent, JobsListResponse } from '../../shared/types.js';
import type { Clock, ClockTimer } from '../clock.js';

export class JobEventStream {
  private readonly clients = new Set<Response>();
  private readonly heartbeatTimer: ClockTimer;

  constructor(clock: Clock) {
    this.heartbeatTimer = clock.setInterval(() => {
      for (const client of this.clients) {
        if (!client.writableEnded) {
          client.write(': keepalive\n\n');
        }
      }
    }, 25_000);
    this.heartbeatTimer.unref();
  }

  async attach(res: Response, loadSnapshot: () => Promise<JobsListResponse>): Promise<void> {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    this.clients.add(res);
    res.on('close', () => {
      this.clients.delete(res);
    });

    const { jobs, revision } = await loadSnapshot();
    this.write(res, { type: 'snapshot', jobs, revision });
  }

  broadcast(event: JobSseEvent): void {
    for (const client of this.clients) {
      if (client.writableEnded) {
        this.clients.delete(client);
        continue;
      }
      this.write(client, event);
    }
  }

  stopHeartbeat(): void {
    this.heartbeatTimer.cancel();
  }

  closeAll(): void {
    for (const client of this.clients) {
      if (!client.writableEnded) {
        client.end();
      }
    }
    this.clients.clear();
  }

  private write(res: Response, event: JobSseEvent): void {
    if (res.writableEnded) {
      return;
    }
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
}
