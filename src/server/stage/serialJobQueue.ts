import type { Job } from '../../shared/types.js';
import type { Clock } from '../clock.js';

export const CANCEL_WAIT_MS = 2000;

export function waitBounded(clock: Clock, promise: Promise<unknown> | null, timeoutMs: number): Promise<void> {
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

interface QueuedRun<RunOptions> {
  jobId: string;
  options: RunOptions;
}

export class SerialJobQueue<RunOptions> {
  private readonly queue: QueuedRun<RunOptions>[] = [];
  private pumping = false;
  private activeJobId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private activePromise: Promise<void> | null = null;

  constructor(
    private readonly options: {
      isShuttingDown: () => boolean;
      loadJob: (jobId: string) => Promise<Job | null>;
      runJob: (job: Job, options: RunOptions, signal: AbortSignal) => Promise<void>;
      onRunError: (jobId: string, err: unknown) => void;
    },
  ) {}

  enqueue(jobId: string, options: RunOptions): void {
    if (this.options.isShuttingDown()) {
      return;
    }
    const isActivelyRunning = this.activeJobId === jobId && !this.activeAbortController?.signal.aborted;
    const queued = this.queue.find((run) => run.jobId === jobId);
    if (queued) {
      queued.options = options;
    } else if (!isActivelyRunning) {
      this.queue.push({ jobId, options });
    }
    this.pump().catch(() => undefined);
  }

  getActivePromise(jobId: string): Promise<void> | null {
    return this.activeJobId === jobId ? this.activePromise : null;
  }

  abort(jobId: string): void {
    if (this.activeJobId === jobId && this.activeAbortController) {
      this.activeAbortController.abort();
      return;
    }
    const queuedIdx = this.queue.findIndex((run) => run.jobId === jobId);
    if (queuedIdx !== -1) {
      this.queue.splice(queuedIdx, 1);
    }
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
      let next: QueuedRun<RunOptions> | undefined;
      while (!this.options.isShuttingDown() && (next = this.queue.shift()) !== undefined) {
        const abortController = new AbortController();
        this.activeJobId = next.jobId;
        this.activeAbortController = abortController;

        const runPromise = this.executeOne(next, abortController.signal).finally(() => {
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
        this.pump().catch(() => undefined);
      }
    }
  }

  private async executeOne(run: QueuedRun<RunOptions>, signal: AbortSignal): Promise<void> {
    try {
      const job = await this.options.loadJob(run.jobId);
      if (this.options.isShuttingDown() || signal.aborted || !job) {
        return;
      }
      await this.options.runJob(job, run.options, signal);
    } catch (err) {
      this.options.onRunError(run.jobId, err);
    }
  }
}
