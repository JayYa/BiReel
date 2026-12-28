import { isSameVideoFolderPath, type VideoFolders } from '../videoFolder/index.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '../../shared/guards.js';
import {
  interruptedRecoveryTransition,
  beginDownloadTransition,
  isActiveJob,
  type JobCommandRejection,
} from '../../shared/jobLifecycle.js';
import { isJob } from '../../shared/payloadGuards.js';
import type { Job, JobOutputFiles, JobSseEvent, JobsListResponse } from '../../shared/types.js';
import { atomicWriteJson } from '../atomicWrite.js';
import { isoNow, type Clock } from '../clock.js';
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
    exportProgress: item.exportProgress ?? null,
    output: isRecord(item.output)
      ? { ...item.output, exportVideoPath: item.output.exportVideoPath ?? null }
      : item.output,
    orientation: item.orientation ?? 'landscape',
  };
  return isJob(candidate) ? candidate : null;
}

export type InspectionDecision =
  | { kind: 'create' | 'existing' | 'retry'; job: Job }
  | { kind: 'rejected'; rejection: JobCommandRejection };

export class JobLedger {
  readonly dataDir: string;
  readonly jobsFilePath: string;
  private readonly clock: Clock;
  private readonly videoFolders: Pick<VideoFolders, 'at'>;
  private readonly listeners = new Set<(event: JobSseEvent) => void>();
  private jobs: Job[] = [];
  private unreadableEntries: unknown[] = [];
  private revision = 0;
  private loaded = false;
  private loadPromise: Promise<Job[]> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataDir: string, clock: Clock, videoFolders: Pick<VideoFolders, 'at'>) {
    this.dataDir = path.resolve(dataDir);
    this.jobsFilePath = path.join(this.dataDir, 'jobs.json');
    this.clock = clock;
    this.videoFolders = videoFolders;
  }
  async isVideoFolderInUse(job: Job): Promise<boolean> {
    await this.ensureLoaded();
    return otherJobsInFolders(this.jobs, job.id, [job.output]).some(isActiveJob);
  }

  private async removeStaleExports(folders: readonly JobOutputFiles[], videoId: string): Promise<void> {
    for (const folder of folders) {
      try {
        await this.videoFolders.at(folder, videoId).removeExportedVideo();
      } catch (error) {
        console.warn('[BiReel] 清理已失效的导出视频失败：', error);
      }
    }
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
    return this.currentSnapshot();
  }
  currentSnapshot(): JobsListResponse {
    if (!this.loaded) throw new Error('Job Ledger has not loaded');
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
  ): Promise<JobLedgerWrite<Rejection | JobCommandRejection>> {
    await this.ensureLoaded();
    const index = this.jobs.findIndex((job) => job.id === id);
    const current = this.jobs[index];
    if (current === undefined) return { kind: 'not_found' };
    const outcome = transition(structuredClone(current));
    if (!outcome.ok) return { kind: 'rejected', rejection: outcome };
    const decision = coordinateVideoFolders(this.jobs, current, outcome.job);
    if (!decision.ok) return { kind: 'rejected', rejection: decision };
    const invalidatedJobs = decision.invalidatedJobs.map((job) => this.stamp(job));
    if (invalidatedJobs.length) {
      const updates = new Map(invalidatedJobs.map((job) => [job.id, job]));
      this.jobs = this.jobs.map((job) => updates.get(job.id) ?? job);
    }
    const saved = this.stamp(decision.job);
    this.jobs[index] = saved;
    return this.commit(saved, invalidatedJobs, decision.foldersWithStaleExports);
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

  subscribe(listener: (event: JobSseEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async flush(): Promise<void> {
    await this.writeChain;
  }

  private stamp(job: Job): Job {
    return { ...structuredClone(job), updatedAt: isoNow(this.clock), revision: ++this.revision };
  }

  private async commit(
    saved: Job,
    invalidatedJobs: Job[] = [],
    foldersWithStaleExports: Job['output'][] = [],
  ): Promise<{ kind: 'applied'; job: Job }> {
    const snapshot = structuredClone(saved);
    const updates = structuredClone(invalidatedJobs);
    await this.persist(() => this.removeStaleExports(foldersWithStaleExports, saved.videoId));
    for (const job of updates) this.emit({ type: 'job_updated', job });
    this.emit({ type: 'job_updated', job: structuredClone(snapshot) });
    return { kind: 'applied', job: snapshot };
  }

  private emit(event: JobSseEvent) {
    for (const listener of this.listeners) listener(event);
  }
  private async persist(afterWrite?: () => Promise<void>): Promise<void> {
    const snapshot = {
      version: 1,
      revision: this.revision,
      jobs: [...structuredClone(this.jobs), ...structuredClone(this.unreadableEntries)],
    };
    const nextWrite = this.writeChain.then(async () => {
      await atomicWriteJson(this.jobsFilePath, snapshot);
      await afterWrite?.();
    });
    this.writeChain = nextWrite.catch(() => {});
    await nextWrite;
  }
}

function invalidateExport(job: Job): Job {
  return { ...job, output: { ...job.output, exportVideoPath: null } };
}

function otherJobsInFolders(jobs: readonly Job[], id: string, folders: readonly JobOutputFiles[]) {
  return jobs.filter(
    (job) =>
      job.id !== id &&
      job.output.videoFolder.trim() &&
      folders.some(
        (folder) => folder.videoFolder.trim() && isSameVideoFolderPath(folder.videoFolder, job.output.videoFolder),
      ),
  );
}

type VideoFolderDecision =
  | JobCommandRejection
  | { ok: true; job: Job; invalidatedJobs: Job[]; foldersWithStaleExports: JobOutputFiles[] };
function coordinateVideoFolders(jobs: readonly Job[], current: Job, next: Job): VideoFolderDecision {
  const changedFolder =
    !!current.output.videoFolder && !isSameVideoFolderPath(current.output.videoFolder, next.output.videoFolder);
  const relocated = next.status === 'downloading' && changedFolder;
  const startsWork =
    next.status !== current.status &&
    (next.status === 'queued_download' ||
      next.status === 'queued_export' ||
      (next.status === 'queued_translation' && current.status !== 'downloading'));
  const invalidatedJobs: Job[] = [];
  const foldersWithStaleExports: JobOutputFiles[] = [];
  if (startsWork || relocated) {
    const folders = [next.output];
    if (changedFolder && !relocated) folders.push(current.output);
    const others = otherJobsInFolders(jobs, current.id, folders);
    if (others.some(isActiveJob)) {
      const message = '同一视频文件夹中有任务正在进行，请稍后重试。';

      if (relocated) {
        const failure = beginDownloadTransition(current, { unavailable: message }, () => current.output);
        if (failure.ok) return { ...failure, invalidatedJobs, foldersWithStaleExports };
      }
      return { ok: false, code: 'JOB_IS_ACTIVE', message };
    }
    if (next.status !== 'queued_export') {
      foldersWithStaleExports.push(...folders);
      for (const other of others) if (other.output.exportVideoPath) invalidatedJobs.push(invalidateExport(other));
    }
  }
  return { ok: true, job: next, invalidatedJobs, foldersWithStaleExports };
}
