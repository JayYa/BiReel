import fs from 'node:fs/promises';
import path from 'node:path';
import type { Job, JobsListResponse, JobStatus } from '../shared/types.js';
import { atomicWriteJson } from './atomicWrite.js';
import { isoNow, type Clock } from './clock.js';
import { isErrnoCode } from './errno.js';

interface PersistedJobsFile {
  version: 1;
  revision?: number;
  jobs: Job[];
}

function revisionOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

const IN_FLIGHT_DOWNLOAD_STATUSES = new Set<JobStatus>(['queued_download', 'downloading']);
const IN_FLIGHT_TRANSLATION_STATUSES = new Set<JobStatus>(['queued_translation', 'translating']);

export class JobStore {
  readonly dataDir: string;
  readonly jobsFilePath: string;
  private jobs: Job[] = [];
  private revision = 0;
  private loaded = false;
  private loadPromise: Promise<Job[]> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    dataDir: string,
    private readonly clock: Clock,
  ) {
    this.dataDir = path.resolve(dataDir);
    this.jobsFilePath = path.join(this.dataDir, 'jobs.json');
  }

  async ensureLoaded(): Promise<Job[]> {
    if (this.loaded) {
      return this.jobs;
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    this.loadPromise = (async () => {
      let recoveredAny = false;
      try {
        const raw = await fs.readFile(this.jobsFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedJobsFile>;
        const rawJobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
        const now = isoNow(this.clock);
        const storedJobs = rawJobs
          .filter((item): item is Job => Boolean(item) && typeof item === 'object' && typeof item.id === 'string')
          .map((stored): Job => ({ ...stored, revision: revisionOrZero(stored.revision) }));
        this.revision = storedJobs.reduce(
          (max, job) => Math.max(max, job.revision),
          revisionOrZero(parsed.revision),
        );

        this.jobs = storedJobs.map((job) => {
          if (IN_FLIGHT_DOWNLOAD_STATUSES.has(job.status)) {
            recoveredAny = true;
            return {
              ...job,
              revision: this.nextRevision(),
              status: 'download_failed' as const,
              errorMessage: '服务重启导致下载中断，可重试下载',
              updatedAt: now,
            };
          }
          if (IN_FLIGHT_TRANSLATION_STATUSES.has(job.status)) {
            recoveredAny = true;
            return {
              ...job,
              revision: this.nextRevision(),
              status: 'translation_failed' as const,
              errorMessage: '服务重启导致翻译中断，可仅重试翻译',
              updatedAt: now,
            };
          }
          return job;
        });
      } catch (err) {
        if (!isErrnoCode(err, 'ENOENT')) {
          throw err;
        }
        this.jobs = [];
        this.revision = 0;
      }

      this.loaded = true;
      if (recoveredAny) {
        await this.persist();
      }
      return this.jobs;
    })();

    try {
      return await this.loadPromise;
    } finally {
      this.loadPromise = null;
    }
  }

  async list(): Promise<Job[]> {
    await this.ensureLoaded();
    return structuredClone(this.jobs);
  }

  async snapshot(): Promise<JobsListResponse> {
    await this.ensureLoaded();
    return { jobs: structuredClone(this.jobs), revision: this.revision };
  }

  async getById(id: string): Promise<Job | null> {
    await this.ensureLoaded();
    const found = this.jobs.find((job) => job.id === id);
    return found ? structuredClone(found) : null;
  }

  async add(job: Job): Promise<Job> {
    await this.ensureLoaded();
    const copy: Job = { ...structuredClone(job), revision: this.nextRevision() };
    this.jobs.unshift(copy);
    await this.persist();
    return structuredClone(copy);
  }

  async update(id: string, updater: (current: Job) => Job): Promise<Job | null> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    const current = this.jobs[index];
    if (current === undefined) {
      return null;
    }
    const currentCopy = structuredClone(current);
    const next = updater(currentCopy);
    if (next === currentCopy) {
      return structuredClone(current);
    }
    const saved: Job = { ...structuredClone(next), revision: this.nextRevision() };
    this.jobs[index] = saved;
    await this.persist();
    return structuredClone(saved);
  }

  async remove(id: string): Promise<Job | null> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    if (index === -1) {
      return null;
    }
    const [removed] = this.jobs.splice(index, 1);
    this.advanceListCutoff();
    await this.persist();
    return removed ? structuredClone(removed) : null;
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }

  private nextRevision(): number {
    this.revision += 1;
    return this.revision;
  }

  private advanceListCutoff(): void {
    this.revision += 1;
  }

  private async persist(): Promise<void> {
    const snapshot: PersistedJobsFile = {
      version: 1,
      revision: this.revision,
      jobs: structuredClone(this.jobs),
    };
    const nextWrite = this.writeChain.then(() =>
      atomicWriteJson(this.jobsFilePath, snapshot, { clock: this.clock }),
    );
    this.writeChain = nextWrite.catch(() => {});
    await nextWrite;
  }
}
