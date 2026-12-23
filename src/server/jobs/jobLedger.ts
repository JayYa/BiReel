import fs from 'node:fs/promises';
import path from 'node:path';
import type { Response } from 'express';
import { isRecord } from '../../shared/guards.js';
import {
  interruptedRecoveryTransition,
  isActiveJob,
  type InspectionDecision,
  type JobCommandRejection,
} from '../../shared/jobLifecycle.js';
import { isJob } from '../../shared/payloadGuards.js';
import type { Job, JobSseEvent, JobsListResponse } from '../../shared/types.js';
import { atomicWriteJson } from '../atomicWrite.js';
import { isoNow, type Clock, type ClockTimer } from '../clock.js';
import { isSameVideoFolderPath, removeExport } from '../videoFolder/index.js';
import { JobLifecycleError } from './jobErrors.js';
import { isErrnoCode } from '../errno.js';

export type JobLedgerOutcome<Rejection extends { ok: false }> = { ok: true; job: Job } | Rejection;

export type JobLedgerWrite<Rejection extends { ok: false }> =
  | { kind: 'applied'; job: Job }
  | { kind: 'rejected'; rejection: Rejection }
  | { kind: 'not_found' };

const revisionOrZero = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function storedJob(item: unknown): Job | null {
  if (!isRecord(item)) return null;
  const tp = item.translationProgress;
  const candidate = {
    ...item,
    revision: revisionOrZero(item.revision),
    translationProgress: isRecord(tp) && tp.phase === undefined ? { ...tp, phase: 'translating' } : tp,
    orientation: item.orientation ?? 'landscape',
  };
  return isJob(candidate) ? candidate : null;
}

export class JobLedger {
  readonly dataDir: string;
  readonly jobsFilePath: string;
  private readonly sseClients = new Set<Response>();
  private readonly heartbeatTimer: ClockTimer;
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
    this.heartbeatTimer = clock.setInterval(() => {
      for (const client of this.sseClients) {
        if (!client.writableEnded) client.write(': keepalive\n\n');
      }
    }, 25_000);
    this.heartbeatTimer.unref();
  }

  async ensureLoaded(): Promise<Job[]> {
    if (this.loaded) return this.jobs;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      let recoveredAny = false;
      try {
        const parsed: unknown = JSON.parse(await fs.readFile(this.jobsFilePath, 'utf8'));
        const file = isRecord(parsed) ? parsed : {};
        const rawJobs: unknown[] = Array.isArray(file.jobs) ? file.jobs : [];
        const now = isoNow(this.clock);
        const storedJobs: Job[] = [];
        const unreadable: unknown[] = [];
        for (const item of rawJobs) {
          const job = storedJob(item);
          if (job === null) unreadable.push(item);
          else storedJobs.push(job);
        }
        if (unreadable.length > 0) {
          console.warn(
            `[BiReel] 任务记录中有 ${unreadable.length} 条格式无法识别，已跳过但仍保留在文件中：${this.jobsFilePath}`,
          );
        }
        this.unreadableEntries = unreadable;
        this.revision = storedJobs.reduce((max, job) => Math.max(max, job.revision), revisionOrZero(file.revision));
        this.jobs = storedJobs.map((job) => {
          const recovered = interruptedRecoveryTransition(job);
          if (recovered === null) return job;
          recoveredAny = true;
          return { ...recovered, revision: ++this.revision, updatedAt: now };
        });
      } catch (err) {
        if (!isErrnoCode(err, 'ENOENT')) throw err;
        this.jobs = [];
        this.revision = 0;
      }
      this.loaded = true;
      if (recoveredAny) await this.persist();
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

  async create(
    decide: (jobs: readonly Job[]) => InspectionDecision,
  ): Promise<JobLedgerWrite<JobCommandRejection> | { kind: 'existing'; job: Job }> {
    await this.ensureLoaded();
    const result = decide(structuredClone(this.jobs));
    if (result.kind === 'existing') return { kind: 'existing', job: structuredClone(result.job) };
    if (result.kind === 'rejected') return result;
    const saved = this.stamp(result.job);
    if (result.kind === 'create') this.jobs.unshift(saved);
    else {
      const index = this.jobs.findIndex((job) => job.id === saved.id);
      if (index < 0) return { kind: 'not_found' };
      this.jobs[index] = saved;
    }
    return this.commit(saved);
  }

  async transition<Rejection extends { ok: false }>(
    id: string,
    transition: (current: Job) => JobLedgerOutcome<Rejection>,
  ): Promise<JobLedgerWrite<Rejection>> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    const current = this.jobs[index];
    if (current === undefined) return { kind: 'not_found' };
    const outcome = transition(structuredClone(current));
    if (!outcome.ok) return { kind: 'rejected', rejection: outcome };
    const invalidated = this.invalidateExports(current, outcome.job);
    const saved = this.stamp(outcome.job);
    this.jobs[index] = saved;
    return this.commit(saved, invalidated);
  }

  private invalidateExports(current: Job, next: Job): Job[] {
    if (
      next.status === current.status ||
      !['queued_download', 'queued_translation', 'queued_export'].includes(next.status)
    )
      return [];
    const folders = [next.output];
    if (current.output.videoFolder && !isSameVideoFolderPath(current.output.videoFolder, next.output.videoFolder))
      folders.push(current.output);
    const others = this.jobs.filter(
      (job) =>
        job.id !== next.id &&
        job.output.videoFolder &&
        folders.some((folder) => isSameVideoFolderPath(folder.videoFolder, job.output.videoFolder)),
    );
    if (others.some(isActiveJob))
      throw new JobLifecycleError({
        ok: false,
        code: 'JOB_IS_ACTIVE',
        message: '同一视频文件夹中有任务正在进行，请稍后重试。',
      });
    if (next.status === 'queued_export') return [];
    for (const folder of folders) removeExport(folder, next.videoId);
    const changed: Job[] = [];
    for (const other of others) {
      if (!other.output.exportVideoPath) continue;
      const saved = this.stamp({ ...other, output: { ...other.output, exportVideoPath: null } });
      this.jobs[this.jobs.indexOf(other)] = saved;
      changed.push(saved);
    }
    return changed;
  }

  async remove<Rejection extends { ok: false }>(
    id: string,
    deletion: (current: Job) => JobLedgerOutcome<Rejection>,
  ): Promise<JobLedgerWrite<Rejection>> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    const current = this.jobs[index];
    if (current === undefined) return { kind: 'not_found' };
    const outcome = deletion(structuredClone(current));
    if (!outcome.ok) return { kind: 'rejected', rejection: outcome };
    const snapshot = structuredClone(current);
    this.jobs.splice(index, 1);
    this.revision += 1;
    await this.persist();
    this.emit({ type: 'job_deleted', jobId: id });
    return { kind: 'applied', job: snapshot };
  }

  async attachSseClient(res: Response): Promise<void> {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    this.sseClients.add(res);
    res.on('close', () => this.sseClients.delete(res));
    const { jobs, revision } = await this.snapshot();
    this.writeSse(res, { type: 'snapshot', jobs, revision });
  }

  async close(): Promise<void> {
    this.heartbeatTimer.cancel();
    for (const client of this.sseClients) {
      if (!client.writableEnded) client.end();
    }
    this.sseClients.clear();
    await this.flush();
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }

  private stamp(job: Job): Job {
    return { ...structuredClone(job), updatedAt: isoNow(this.clock), revision: ++this.revision };
  }

  private async commit(saved: Job, invalidated: Job[] = []): Promise<{ kind: 'applied'; job: Job }> {
    const snapshot = structuredClone(saved);
    await this.persist();
    for (const job of invalidated) this.emit({ type: 'job_updated', job: structuredClone(job) });
    this.emit({ type: 'job_updated', job: structuredClone(snapshot) });
    return { kind: 'applied', job: snapshot };
  }

  private writeSse(res: Response, event: JobSseEvent): void {
    if (!res.writableEnded) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  private emit(event: JobSseEvent): void {
    for (const client of this.sseClients) {
      if (client.writableEnded) this.sseClients.delete(client);
      else this.writeSse(client, event);
    }
  }

  private async persist(): Promise<void> {
    const snapshot = {
      version: 1,
      revision: this.revision,
      jobs: [...structuredClone(this.jobs), ...structuredClone(this.unreadableEntries)],
    };
    const nextWrite = this.writeChain.then(() => atomicWriteJson(this.jobsFilePath, snapshot));
    this.writeChain = nextWrite.catch(() => {});
    await nextWrite;
  }
}
