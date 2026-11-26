import fs from 'node:fs/promises';
import path from 'node:path';
import type { Job, JobStatus } from '../shared/types.js';

interface PersistedJobsFile {
  version: 1;
  jobs: Job[];
}

const IN_FLIGHT_DOWNLOAD_STATUSES = new Set<JobStatus>(['queued_download', 'downloading']);
const IN_FLIGHT_TRANSLATION_STATUSES = new Set<JobStatus>(['queued_translation', 'translating']);

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(payload, null, 2), 'utf8');

  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.rename(tempFile, filePath);
      return;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        lastError = err;
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
        continue;
      }
      await fs.rm(tempFile, { force: true }).catch(() => {});
      throw err;
    }
  }
  await fs.rm(tempFile, { force: true }).catch(() => {});
  throw lastError;
}

export class JobStore {
  readonly dataDir: string;
  readonly jobsFilePath: string;
  private jobs: Job[] = [];
  private loaded = false;
  private loadPromise: Promise<Job[]> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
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
        const now = new Date().toISOString();

        this.jobs = rawJobs
          .filter((item): item is Job => Boolean(item) && typeof item === 'object' && typeof item.id === 'string')
          .map((job) => {
            if (IN_FLIGHT_DOWNLOAD_STATUSES.has(job.status)) {
              recoveredAny = true;
              return {
                ...job,
                status: 'download_failed' as const,
                errorMessage: '服务重启导致下载中断，可重试下载',
                updatedAt: now,
              };
            }
            if (IN_FLIGHT_TRANSLATION_STATUSES.has(job.status)) {
              recoveredAny = true;
              return {
                ...job,
                status: 'translation_failed' as const,
                errorMessage: '服务重启导致翻译中断，可仅重试翻译',
                updatedAt: now,
              };
            }
            return job;
          });
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        if (code !== 'ENOENT') {
          throw err;
        }
        this.jobs = [];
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

  async getById(id: string): Promise<Job | null> {
    await this.ensureLoaded();
    const found = this.jobs.find((job) => job.id === id);
    return found ? structuredClone(found) : null;
  }

  async add(job: Job): Promise<Job> {
    await this.ensureLoaded();
    const copy = structuredClone(job);
    this.jobs.unshift(copy);
    await this.persist();
    return structuredClone(copy);
  }

  async update(id: string, updater: (current: Job) => Job): Promise<Job | null> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    if (index === -1) {
      return null;
    }
    const next = structuredClone(updater(structuredClone(this.jobs[index]!)));
    this.jobs[index] = next;
    await this.persist();
    return structuredClone(next);
  }

  async remove(id: string): Promise<Job | null> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    if (index === -1) {
      return null;
    }
    const [removed] = this.jobs.splice(index, 1);
    await this.persist();
    return removed ? structuredClone(removed) : null;
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }

  private async persist(): Promise<void> {
    const snapshot: PersistedJobsFile = {
      version: 1,
      jobs: structuredClone(this.jobs),
    };
    const nextWrite = this.writeChain.then(() => atomicWriteJson(this.jobsFilePath, snapshot));
    this.writeChain = nextWrite.catch(() => {});
    await nextWrite;
  }
}
