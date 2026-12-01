import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { Response } from 'express';
import type {
  AppConfig,
  CreateJobRequest,
  DeleteJobResponse,
  Job,
  JobSseEvent,
} from '../shared/types.js';
import {
  beginDownloadTransition,
  cancelTransition,
  createJobTransition,
  deleteTransition,
  downloadOutcomeTransition,
  downloadProgressTransition,
  openVideoFolderTransition,
  retryDownloadCheck,
  retryDownloadTransition,
  retryTranslationTransition,
  translationKeyCheck,
  type JobTransition,
  type TranslationFacts,
} from '../shared/jobLifecycle.js';
import { runDownloadJob, type DownloadStageRun } from './downloadJobRunner.js';
import { isoNow, type Clock } from './clock.js';
import type { HostAdapter } from './hostAdapter.js';
import type { YtDlp } from './ytDlp/index.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { JobEventStream } from './jobEventStream.js';
import { jobLifecycleError } from './jobErrors.js';
import { deleteJobVideoFolder } from './videoFolderDeletion.js';
import type { JobStore } from './jobStore.js';
import {
  JobValidationError,
  validateCreateJobInput,
  validateDefaultDownloadDir,
  validateSourceSubtitleFile,
} from './jobValidation.js';
import { cleanupPartFiles, resolveVideoFolderLayout } from './mediaFiles.js';
import { SerialJobQueue, waitBounded } from './serialJobQueue.js';
import { createStageRun } from './stageRun.js';
import type { SettingsStore } from './settingsStore.js';
import type { TranslationPipelineOptions } from './subtitleTranslator.js';
import { runTranslationJob } from './translationJobRunner.js';

export { JobValidationError } from './jobValidation.js';

export type JobQueuedForTranslationHandler = (job: Job) => void | Promise<void>;

export interface JobOrchestratorOptions {
  jobStore: JobStore;
  settingsStore: SettingsStore;
  hostAdapter: HostAdapter;
  ytDlp: YtDlp;
  hostPlatform?: HostPlatform;
  onJobQueuedForTranslation?: JobQueuedForTranslationHandler;
  translationOptions?: TranslationPipelineOptions;
}

function translationFactsOf(config: AppConfig): TranslationFacts {
  return { translationConfigured: Boolean(config.deepseek.apiKey.trim()) };
}

function jobNotFoundError(): JobValidationError {
  return new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
}

export class JobOrchestrator {
  private readonly jobStore: JobStore;
  private readonly settingsStore: SettingsStore;
  private readonly hostAdapter: HostAdapter;
  private readonly ytDlp: YtDlp;
  private readonly hostPlatform: HostPlatform;
  private readonly translationOptions: TranslationPipelineOptions;
  private translationHandler: JobQueuedForTranslationHandler | null;

  private readonly downloadQueue: SerialJobQueue;
  private readonly translationQueue: SerialJobQueue;
  private readonly cancellingJobIds = new Set<string>();

  private shuttingDown = false;

  private readonly clock: Clock;
  private readonly events: JobEventStream;

  constructor(options: JobOrchestratorOptions) {
    this.jobStore = options.jobStore;
    this.settingsStore = options.settingsStore;
    this.hostAdapter = options.hostAdapter;
    this.ytDlp = options.ytDlp;
    this.hostPlatform = options.hostPlatform ?? currentHostPlatform();
    this.clock = this.hostPlatform.clock;
    this.events = new JobEventStream(this.clock);
    this.translationOptions = options.translationOptions ?? {};
    this.translationHandler = options.onJobQueuedForTranslation ?? null;

    this.downloadQueue = new SerialJobQueue({
      isShuttingDown: () => this.shuttingDown,
      expectedStatus: 'queued_download',
      loadJob: (jobId) => this.jobStore.getById(jobId),
      runJob: (job, signal) =>
        runDownloadJob(
          {
            settingsStore: this.settingsStore,
            ytDlp: this.ytDlp,
            clock: this.clock,
            isShuttingDown: () => this.shuttingDown,
          },
          job,
          signal,
          this.downloadStageRun(job.id, signal),
        ),
    });

    this.translationQueue = new SerialJobQueue({
      isShuttingDown: () => this.shuttingDown,
      expectedStatus: 'queued_translation',
      loadJob: (jobId) => this.jobStore.getById(jobId),
      runJob: (job, signal) =>
        runTranslationJob(
          { ...this.runContext(), translationOptions: this.translationOptions },
          job,
          signal,
        ),
    });
  }

  private runContext() {
    return {
      settingsStore: this.settingsStore,
      updateJobIf: (
        jobId: string,
        predicate: (current: Job) => boolean,
        updater: (current: Job) => Job,
      ) => this.updateJobIf(jobId, predicate, updater),
      isShuttingDown: () => this.shuttingDown,
      clock: this.clock,
    };
  }

  private downloadStageRun(jobId: string, signal: AbortSignal): DownloadStageRun {
    return createStageRun({
      jobId,
      signal,
      isShuttingDown: () => this.shuttingDown,
      clock: this.clock,
      commit: (id, isStopped, transition) => this.commitStageWrite(id, isStopped, transition),
      transitions: {
        begin: beginDownloadTransition,
        progress: downloadProgressTransition,
        settle: downloadOutcomeTransition,
      },
      onSettled: (settled) => {
        if (settled.status === 'queued_translation' && !this.shuttingDown) {
          this.handOffToTranslation(settled);
        }
      },
    });
  }

  private async commitStageWrite(
    jobId: string,
    isStopped: () => boolean,
    transition: (current: Job) => JobTransition,
  ): Promise<Job | null> {
    let committed = false;
    const job = await this.jobStore.update(jobId, (current) => {
      if (isStopped()) {
        return current;
      }
      const outcome = transition(current);
      if (!outcome.ok) {
        return current;
      }
      committed = true;
      return { ...outcome.job, updatedAt: isoNow(this.clock) };
    });
    if (!job || !committed) {
      return null;
    }
    this.broadcast({ type: 'job_updated', job });
    return job;
  }

  private handOffToTranslation(job: Job): void {
    if (this.translationHandler) {
      const handler = this.translationHandler;
      queueMicrotask(() => {
        void Promise.resolve(handler(job)).catch(() => {});
      });
    } else {
      queueMicrotask(() => {
        this.enqueueTranslation(job.id);
      });
    }
  }

  registerTranslationHandler(handler: JobQueuedForTranslationHandler | null): void {
    this.translationHandler = handler;
  }

  async attachSseClient(res: Response): Promise<void> {
    await this.events.attach(res, () => this.jobStore.list());
  }

  broadcast(event: JobSseEvent): void {
    this.events.broadcast(event);
  }

  async listJobs(): Promise<Job[]> {
    return this.jobStore.list();
  }

  async getJob(id: string): Promise<Job | null> {
    return this.jobStore.getById(id);
  }

  async updateJob(jobId: string, updater: (current: Job) => Job): Promise<Job | null> {
    const updated = await this.jobStore.update(jobId, (current) => ({
      ...updater(current),
      updatedAt: isoNow(this.clock),
    }));
    if (updated) {
      this.broadcast({ type: 'job_updated', job: updated });
    }
    return updated;
  }

  private async updateJobIf(
    jobId: string,
    predicate: (current: Job) => boolean,
    updater: (current: Job) => Job,
  ): Promise<{ job: Job | null; updated: boolean }> {
    let didUpdate = false;
    const job = await this.jobStore.update(jobId, (current) => {
      if (this.cancellingJobIds.has(jobId)) {
        return current;
      }
      if (!predicate(current)) {
        return current;
      }
      didUpdate = true;
      return {
        ...updater(current),
        updatedAt: isoNow(this.clock),
      };
    });
    if (job && didUpdate) {
      this.broadcast({ type: 'job_updated', job });
    }
    return { job, updated: didUpdate };
  }

  private async requireJob(jobId: string): Promise<Job> {
    const job = await this.jobStore.getById(jobId);
    if (!job) {
      throw jobNotFoundError();
    }
    return job;
  }

  private async transitionJob(
    jobId: string,
    transition: (current: Job) => JobTransition,
  ): Promise<Job> {
    const result: { outcome: JobTransition | null } = { outcome: null };
    const stored = await this.jobStore.update(jobId, (current) => {
      const outcome = transition(current);
      result.outcome = outcome;
      return outcome.ok ? { ...outcome.job, updatedAt: isoNow(this.clock) } : current;
    });
    const { outcome } = result;
    if (!stored || !outcome) {
      throw jobNotFoundError();
    }
    if (!outcome.ok) {
      throw jobLifecycleError(outcome);
    }
    this.broadcast({ type: 'job_updated', job: stored });
    return stored;
  }

  async createJob(rawInput: Partial<CreateJobRequest>): Promise<Job> {
    const input = validateCreateJobInput(rawInput);
    const config = await this.settingsStore.getConfig();
    const facts = translationFactsOf(config);
    const missingKey = translationKeyCheck(input.subtitleTrack, facts.translationConfigured);
    if (missingKey) {
      throw jobLifecycleError(missingKey);
    }
    const downloadDir = await validateDefaultDownloadDir(config.defaultDownloadDir);
    const created = createJobTransition({
      id: crypto.randomUUID(),
      now: isoNow(this.clock),
      request: input,
      layout: resolveVideoFolderLayout(
        downloadDir,
        input.video.title,
        input.video.videoId,
        input.subtitleTrack,
      ),
      translationConfigured: facts.translationConfigured,
    });
    if (!created.ok) {
      throw jobLifecycleError(created);
    }
    const { job } = created;

    const persisted = await this.jobStore.add(job);
    this.broadcast({ type: 'job_updated', job: persisted });
    this.enqueueDownload(persisted.id);
    return persisted;
  }

  enqueueDownload(jobId: string): void {
    this.downloadQueue.enqueue(jobId);
  }

  abortActiveDownload(jobId: string): boolean {
    return this.downloadQueue.abort(jobId);
  }

  enqueueTranslation(jobId: string): void {
    this.translationQueue.enqueue(jobId);
  }

  abortActiveTranslation(jobId: string): boolean {
    return this.translationQueue.abort(jobId);
  }

  async cancelJob(jobId: string): Promise<Job> {
    const existing = await this.requireJob(jobId);
    const preflight = cancelTransition(existing);
    if (!preflight.ok) {
      throw jobLifecycleError(preflight);
    }

    this.cancellingJobIds.add(jobId);
    try {
      const activeDownloadToAwait = this.downloadQueue.getActivePromise(jobId);
      const activeTranslationToAwait = this.translationQueue.getActivePromise(jobId);

      this.abortActiveDownload(jobId);
      this.abortActiveTranslation(jobId);

      await Promise.all([
        waitBounded(this.clock, activeDownloadToAwait, 2000),
        waitBounded(this.clock, activeTranslationToAwait, 2000),
      ]);

      if (existing.output.videoFolder) {
        await cleanupPartFiles(existing.output.videoFolder, this.clock);
      }

      return await this.transitionJob(jobId, cancelTransition);
    } finally {
      this.cancellingJobIds.delete(jobId);
    }
  }

  async retryDownloadJob(jobId: string): Promise<Job> {
    const job = await this.requireJob(jobId);
    const config = await this.settingsStore.getConfig();
    const facts = translationFactsOf(config);
    const preflight = retryDownloadCheck(job, facts);
    if (!preflight.ok) {
      throw jobLifecycleError(preflight);
    }
    const downloadDir = await validateDefaultDownloadDir(config.defaultDownloadDir);
    const layout = resolveVideoFolderLayout(downloadDir, job.title, job.videoId, job.subtitleTrack);

    const updated = await this.transitionJob(jobId, (current) =>
      retryDownloadTransition(current, facts, layout),
    );
    this.enqueueDownload(updated.id);
    return updated;
  }

  async retryTranslationJob(jobId: string): Promise<Job> {
    const job = await this.requireJob(jobId);
    const config = await this.settingsStore.getConfig();
    const facts = translationFactsOf(config);
    const preflight = retryTranslationTransition(job, facts);
    if (!preflight.ok) {
      throw jobLifecycleError(preflight);
    }

    const { sourceSubtitlePath } = job.output;
    if (sourceSubtitlePath) {
      await validateSourceSubtitleFile(sourceSubtitlePath);
    }

    const updated = await this.transitionJob(jobId, (current) =>
      retryTranslationTransition(current, facts),
    );

    if (!this.shuttingDown) {
      this.handOffToTranslation(updated);
    }

    return updated;
  }

  async deleteJob(
    jobId: string,
    options: { deleteFiles?: boolean } = {},
  ): Promise<DeleteJobResponse> {
    const job = await this.requireJob(jobId);
    const deletion = deleteTransition(job);
    if (!deletion.ok) {
      throw jobLifecycleError(deletion);
    }

    let deletedFiles = false;
    if (options.deleteFiles) {
      const config = await this.settingsStore.getConfig();
      deletedFiles = await deleteJobVideoFolder({
        job,
        loadAllJobs: () => this.jobStore.list(),
        defaultDownloadDir: config.defaultDownloadDir,
        dataDir: this.jobStore.dataDir,
        hostPlatform: this.hostPlatform,
      });
    }

    await this.jobStore.remove(jobId);
    this.broadcast({ type: 'job_deleted', jobId });
    return {
      ok: true,
      jobId,
      deletedFiles,
    };
  }

  async openVideoFolder(jobId: string): Promise<string> {
    const opened = openVideoFolderTransition(await this.requireJob(jobId));
    if (!opened.ok) {
      throw jobLifecycleError(opened);
    }
    const folderPath = opened.job.output.videoFolder;
    try {
      const stat = await fs.stat(folderPath);
      if (!stat.isDirectory()) {
        throw new Error('Not a directory');
      }
    } catch {
      throw new JobValidationError(
        `对应的本地文件夹不存在或已被移除（${folderPath}）。`,
        404,
        'VIDEO_FOLDER_NOT_FOUND',
      );
    }

    await this.hostAdapter.openFolder(folderPath);
    return folderPath;
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.events.stopHeartbeat();

    const activeDownload = this.downloadQueue.shutdown();
    const activeTranslation = this.translationQueue.shutdown();
    await Promise.all([
      activeDownload?.catch(() => {}),
      activeTranslation?.catch(() => {}),
    ]);

    this.events.closeAll();

    await this.jobStore.flush();
  }
}
