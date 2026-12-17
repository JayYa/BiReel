import fs from 'node:fs/promises';
import path from 'node:path';
import type { Response } from 'express';
import {
  interruptedRecoveryTransition,
  retryInspectionTransition,
  type JobCommandRejection,
} from '../../shared/jobLifecycle.js';
import { isRecord } from '../../shared/guards.js';
import { isJob } from '../../shared/payloadGuards.js';
import type { Job, JobSseEvent, JobsListResponse } from '../../shared/types.js';
import { atomicWriteJson } from '../atomicWrite.js';
import { isoNow, type Clock } from '../clock.js';
import { isErrnoCode } from '../errno.js';
import { JobEventStream } from './jobEventStream.js';

export type JobLedgerOutcome<Rejection extends { ok: false }> = { ok: true; job: Job } | Rejection;

export type JobLedgerWrite<Rejection extends { ok: false }> =
  | { kind: 'applied'; job: Job }
  | { kind: 'rejected'; rejection: Rejection }
  | { kind: 'not_found' };

interface PersistedJobsFile {
  version: 1;
  revision?: number;
  jobs: unknown[];
}

function revisionOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function translationProgressWithPhase(value: unknown): unknown {
  return isRecord(value) && value.phase === undefined ? { ...value, phase: 'translating' } : value;
}

function storedJob(item: unknown): Job | null {
  if (!isRecord(item)) {
    return null;
  }
  const candidate = {
    ...item,
    revision: revisionOrZero(item.revision),
    translationProgress: translationProgressWithPhase(item.translationProgress),
    orientation: item.orientation ?? 'landscape',
  };
  return isJob(candidate) ? candidate : null;
}

export class JobLedger {
  readonly dataDir: string;
  readonly jobsFilePath: string;
  private readonly events: JobEventStream;
  private jobs: Job[] = [];
  private unreadableEntries: unknown[] = [];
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
    this.events = new JobEventStream(clock);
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
        const parsed: unknown = JSON.parse(raw);
        const file = typeof parsed === 'object' && parsed !== null ? parsed : {};
        const rawJobs: unknown[] = 'jobs' in file && Array.isArray(file.jobs) ? file.jobs : [];
        const fileRevision = 'revision' in file ? file.revision : undefined;
        const now = isoNow(this.clock);
        const storedJobs: Job[] = [];
        const unreadable: unknown[] = [];
        for (const item of rawJobs) {
          const job = storedJob(item);
          if (job === null) {
            unreadable.push(item);
          } else {
            storedJobs.push(job);
          }
        }
        if (unreadable.length > 0) {
          console.warn(
            `[BiReel] 任务记录中有 ${unreadable.length} 条格式无法识别，已跳过但仍保留在文件中：${this.jobsFilePath}`,
          );
        }
        this.unreadableEntries = unreadable;
        this.revision = storedJobs.reduce((max, job) => Math.max(max, job.revision), revisionOrZero(fileRevision));

        this.jobs = storedJobs.map((job) => {
          const recovered = interruptedRecoveryTransition(job);
          if (recovered === null) {
            return job;
          }
          recoveredAny = true;
          return { ...recovered, revision: this.nextRevision(), updatedAt: now };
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

  async createInspection(job: Job): Promise<JobLedgerWrite<JobCommandRejection> | { kind: 'existing'; job: Job }> {
    await this.ensureLoaded();
    const existing = this.jobs.find(
      (candidate) =>
        candidate.videoId === job.videoId &&
        (candidate.status === 'queued_inspection' ||
          candidate.status === 'inspecting' ||
          candidate.status === 'inspected'),
    );
    if (existing) return { kind: 'existing', job: structuredClone(existing) };
    const failed = this.jobs.findIndex(
      (candidate) => candidate.videoId === job.videoId && candidate.status === 'inspection_failed',
    );
    const previous = this.jobs[failed];
    if (previous) {
      const retry = retryInspectionTransition(previous);
      if (!retry.ok) return { kind: 'rejected', rejection: retry };
      const saved = this.stamp(retry.job);
      this.jobs[failed] = saved;
      return this.commit(saved);
    }
    const saved = this.stamp(job);
    this.jobs.unshift(saved);
    return this.commit(saved);
  }

  async transition<Rejection extends { ok: false }>(
    id: string,
    transition: (current: Job) => JobLedgerOutcome<Rejection>,
  ): Promise<JobLedgerWrite<Rejection>> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    const current = this.jobs[index];
    if (current === undefined) {
      return { kind: 'not_found' };
    }
    const outcome = transition(structuredClone(current));
    if (!outcome.ok) {
      return { kind: 'rejected', rejection: outcome };
    }
    const saved = this.stamp(outcome.job);
    this.jobs[index] = saved;
    return this.commit(saved);
  }

  async remove<Rejection extends { ok: false }>(
    id: string,
    deletion: (current: Job) => JobLedgerOutcome<Rejection>,
  ): Promise<JobLedgerWrite<Rejection>> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    const current = this.jobs[index];
    if (current === undefined) {
      return { kind: 'not_found' };
    }
    const outcome = deletion(structuredClone(current));
    if (!outcome.ok) {
      return { kind: 'rejected', rejection: outcome };
    }
    const snapshot = structuredClone(current);
    this.jobs.splice(index, 1);
    this.advanceListCutoff();
    await this.persist();
    this.emit({ type: 'job_deleted', jobId: id });
    return { kind: 'applied', job: snapshot };
  }

  async attachSseClient(res: Response): Promise<void> {
    await this.events.attach(res, () => this.snapshot());
  }

  async close(): Promise<void> {
    this.events.stopHeartbeat();
    this.events.closeAll();
    await this.flush();
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }

  private stamp(job: Job): Job {
    return { ...structuredClone(job), updatedAt: isoNow(this.clock), revision: this.nextRevision() };
  }

  private async commit(saved: Job): Promise<{ kind: 'applied'; job: Job }> {
    const snapshot = structuredClone(saved);
    await this.persist();
    this.emit({ type: 'job_updated', job: structuredClone(snapshot) });
    return { kind: 'applied', job: snapshot };
  }

  private emit(event: JobSseEvent): void {
    this.events.broadcast(event);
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
      jobs: [...structuredClone(this.jobs), ...structuredClone(this.unreadableEntries)],
    };
    const nextWrite = this.writeChain.then(() => atomicWriteJson(this.jobsFilePath, snapshot));
    this.writeChain = nextWrite.catch(() => {});
    await nextWrite;
  }
}
