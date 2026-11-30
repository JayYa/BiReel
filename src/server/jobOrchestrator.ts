import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { Response } from 'express';
import type {
  CreateJobRequest,
  DeleteJobResponse,
  Job,
  JobSseEvent,
} from '../shared/types.js';
import {
  cancelTransition,
  deleteTransition,
  isActiveJob,
  type JobTransition,
  createJobTransition,
  retryDownloadTransition,
} from '../shared/jobLifecycle.js';
import { runDownloadJob } from './downloadJobRunner.js';
import { isoNow, type Clock } from './clock.js';
import type { HostAdapter } from './hostAdapter.js';
import type { YtDlp } from './ytDlp/index.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { JobEventStream } from './jobEventStream.js';
import { jobLifecycleError } from './jobErrors.js';
import { deleteJobVideoFolder } from './jobFolderDeletion.js';
import type { JobStore } from './jobStore.js';
import {
  JobValidationError,
  validateCreateJobInput,
  validateDefaultDownloadDir,
  validateSourceSubtitleFile,
} from './jobValidation.js';
import { cleanupPartFiles, resolveVideoFolderLayout } from './mediaFiles.js';
import { SerialJobQueue, waitBounded } from './serialJobQueue.js';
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
            ...this.runContext(),
            ytDlp: this.ytDlp,
            handOffToTranslation: (queued) => this.handOffToTranslation(queued),
          },
          job,
          signal,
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
      translationConfigured: Boolean(config.deepseek.apiKey.trim()),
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
    const downloadDir = await validateDefaultDownloadDir(config.defaultDownloadDir);
    const retryOptions = {
      layout: resolveVideoFolderLayout(downloadDir, job.title, job.videoId, job.subtitleTrack),
      translationConfigured: Boolean(config.deepseek.apiKey.trim()),
    };
    const preflight = retryDownloadTransition(job, retryOptions);
    if (!preflight.ok) {
      throw jobLifecycleError(preflight);
    }

    const updated = await this.transitionJob(jobId, (current) =>
      retryDownloadTransition(current, retryOptions),
    );
    this.enqueueDownload(updated.id);
    return updated;
  }

  async retryTranslationJob(jobId: string): Promise<Job> {
    const job = await this.requireJob(jobId);
    if (isActiveJob(job)) {
      throw new JobValidationError(
        '任务正在进行中，无法重试翻译。',
        409,
        'JOB_IS_ACTIVE',
      );
    }
    if (!job.subtitleTrack || job.subtitleTrack.isChinese) {
      throw new JobValidationError(
        '该任务未选择非中文字幕，无需执行翻译。',
        400,
        'TRANSLATION_NOT_APPLICABLE',
      );
    }

    const config = await this.settingsStore.getConfig();
    if (!config.deepseek.apiKey.trim()) {
      throw new JobValidationError(
        '尚未配置 DeepSeek API Key，无法重试翻译。请先前往「设置」页填写并保存 DeepSeek API Key。',
        400,
        'MISSING_DEEPSEEK_API_KEY',
      );
    }

    await validateSourceSubtitleFile(job.output.sourceSubtitlePath);

    const { job: updated, updated: transitioned } = await this.updateJobIf(
      jobId,
      (current) => !isActiveJob(current),
      (current) => ({
        ...current,
        status: 'queued_translation',
        errorMessage: null,
        completedAt: null,
        translationProgress: null,
      }),
    );
    if (!updated) {
      throw jobNotFoundError();
    }
    if (!transitioned) {
      throw new JobValidationError(
        '任务正在进行中，无法重试翻译。',
        409,
        'JOB_IS_ACTIVE',
      );
    }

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

  async openJobFolder(jobId: string): Promise<string> {
    const job = await this.requireJob(jobId);
    const folderPath = job.output.videoFolder;
    if (!folderPath) {
      throw new JobValidationError('该任务尚未生成本地文件夹。', 404, 'VIDEO_FOLDER_NOT_FOUND');
    }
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
