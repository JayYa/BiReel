import type { Job } from '../shared/types.js';
import type { Clock } from './clock.js';

export function waitBounded(
  clock: Clock,
  promise: Promise<unknown> | null,
  timeoutMs: number,
): Promise<void> {
  if (!promise) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = clock.setTimeout(resolve, timeoutMs);
    timer.unref();
    const settle = () => {
      timer.cancel();
      resolve();
    };
    promise.then(settle, settle);
  });
}

export class SerialJobQueue {
  private readonly queue: string[] = [];
  private pumping = false;
  private activeJobId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private activePromise: Promise<void> | null = null;

  constructor(
    private readonly options: {
      isShuttingDown: () => boolean;
      loadJob: (jobId: string) => Promise<Job | null>;
      runJob: (job: Job, signal: AbortSignal) => Promise<void>;
    },
  ) {}

  enqueue(jobId: string): void {
    if (this.options.isShuttingDown()) {
      return;
    }
    const isActivelyRunning =
      this.activeJobId === jobId && !this.activeAbortController?.signal.aborted;
    if (!this.queue.includes(jobId) && !isActivelyRunning) {
      this.queue.push(jobId);
    }
    void this.pump();
  }

  isActive(jobId: string): boolean {
    return this.activeJobId === jobId;
  }

  getActivePromise(jobId: string): Promise<void> | null {
    return this.activeJobId === jobId ? this.activePromise : null;
  }

  abort(jobId: string): boolean {
    if (this.activeJobId === jobId && this.activeAbortController) {
      this.activeAbortController.abort();
      return true;
    }
    const queuedIdx = this.queue.indexOf(jobId);
    if (queuedIdx !== -1) {
      this.queue.splice(queuedIdx, 1);
      return true;
    }
    return false;
  }

  shutdown(): Promise<void> | null {
    this.queue.length = 0;
    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    return this.activePromise;
  }

  private async pump(): Promise<void> {
    if (this.options.isShuttingDown() || this.pumping) {
      return;
    }
    this.pumping = true;
    try {
      let nextJobId: string | undefined;
      while (!this.options.isShuttingDown() && (nextJobId = this.queue.shift()) !== undefined) {
        const abortController = new AbortController();
        this.activeJobId = nextJobId;
        this.activeAbortController = abortController;

        const runPromise = this.executeOne(nextJobId, abortController.signal).finally(() => {
          if (this.activeAbortController === abortController) {
            this.activeJobId = null;
            this.activeAbortController = null;
            this.activePromise = null;
          }
        });
        this.activePromise = runPromise;

        await runPromise;
      }
    } finally {
      this.pumping = false;
      if (!this.options.isShuttingDown() && this.queue.length > 0) {
        void this.pump();
      }
    }
  }

  private async executeOne(jobId: string, signal: AbortSignal): Promise<void> {
    const job = await this.options.loadJob(jobId);
    if (this.options.isShuttingDown() || signal.aborted || !job) {
      return;
    }
    await this.options.runJob(job, signal);
  }
}
