import crypto from 'node:crypto';
import type { Response } from 'express';
import type {
  AppConfig,
  CreateJobRequest,
  DeleteJobResponse,
  Job,
  JobSseEvent,
  JobsListResponse,
} from '../shared/types.js';
import {
  beginDownloadTransition,
  beginTranslationTransition,
  cancelTransition,
  createJobTransition,
  deleteTransition,
  isActiveJob,
  downloadOutcomeTransition,
  downloadProgressTransition,
  openVideoFolderTransition,
  retryDownloadTransition,
  retryTranslationTransition,
  translationOutcomeTransition,
  translationProgressTransition,
  type DownloadFacts,
  type JobTransition,
  type TranslationFacts,
} from '../shared/jobLifecycle.js';
import { runDownloadJob } from './downloadJobRunner.js';
import { isoNow, type Clock } from './clock.js';
import type { HostAdapter } from './hostAdapter.js';
import type { YtDlp } from './ytDlp/index.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { JobEventStream } from './jobEventStream.js';
import { jobLifecycleError, videoFolderJobError } from './jobErrors.js';
import type { JobStore } from './jobStore.js';
import {
  JobValidationError,
  checkDefaultDownloadDir,
  validateCreateJobInput,
} from './jobValidation.js';
import { SerialJobQueue, waitBounded } from './serialJobQueue.js';
import { createStageRun, type StageRun, type StageRunOptions } from './stageRun.js';
import { isTranslationConfigured, type SettingsStore } from './settingsStore.js';
import type { TranslationPipelineOptions } from './subtitleTranslator.js';
import { runTranslationJob } from './translationJobRunner.js';
import {
  invalidVideoFolderPathError,
  isSameVideoFolderPath,
  VideoFolderError,
  type VideoFolders,
} from './videoFolder/index.js';

export { JobValidationError } from './jobValidation.js';

export type JobQueuedForTranslationHandler = (job: Job) => void | Promise<void>;

export interface JobOrchestratorOptions {
  jobStore: JobStore;
  settingsStore: SettingsStore;
  hostAdapter: HostAdapter;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  hostPlatform?: HostPlatform;
  onJobQueuedForTranslation?: JobQueuedForTranslationHandler;
  translationOptions?: TranslationPipelineOptions;
}

function translationFactsOf(config: AppConfig): TranslationFacts {
  return { translationConfigured: isTranslationConfigured(config) };
}

async function downloadFactsOf(config: AppConfig): Promise<DownloadFacts> {
  return {
    ...translationFactsOf(config),
    downloadDir: await checkDefaultDownloadDir(config.defaultDownloadDir),
  };
}

function jobNotFoundError(): JobValidationError {
  return new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
}

export class JobOrchestrator {
  private readonly jobStore: JobStore;
  private readonly settingsStore: SettingsStore;
  private readonly hostAdapter: HostAdapter;
  private readonly ytDlp: YtDlp;
  private readonly videoFolders: VideoFolders;
  private readonly hostPlatform: HostPlatform;
  private readonly translationOptions: TranslationPipelineOptions;
  private translationHandler: JobQueuedForTranslationHandler | null;

  private readonly downloadQueue: SerialJobQueue;
  private readonly translationQueue: SerialJobQueue;

  private shuttingDown = false;

  private readonly clock: Clock;
  private readonly events: JobEventStream;

  constructor(options: JobOrchestratorOptions) {
    this.jobStore = options.jobStore;
    this.settingsStore = options.settingsStore;
    this.hostAdapter = options.hostAdapter;
    this.ytDlp = options.ytDlp;
    this.videoFolders = options.videoFolders;
    this.hostPlatform = options.hostPlatform ?? currentHostPlatform();
    this.clock = this.hostPlatform.clock;
    this.events = new JobEventStream(this.clock);
    this.translationOptions = options.translationOptions ?? {};
    this.translationHandler = options.onJobQueuedForTranslation ?? null;

    this.downloadQueue = new SerialJobQueue({
      isShuttingDown: () => this.shuttingDown,
      loadJob: (jobId) => this.jobStore.getById(jobId),
      runJob: (job, signal) =>
        runDownloadJob(
          {
            settingsStore: this.settingsStore,
            ytDlp: this.ytDlp,
            clock: this.clock,
            videoFolders: this.videoFolders,
          },
          job,
          this.stageRun(job.id, signal, {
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
          }),
        ),
    });

    this.translationQueue = new SerialJobQueue({
      isShuttingDown: () => this.shuttingDown,
      loadJob: (jobId) => this.jobStore.getById(jobId),
      runJob: (job, signal) =>
        runTranslationJob(
          {
            settingsStore: this.settingsStore,
            clock: this.clock,
            videoFolders: this.videoFolders,
            translationOptions: this.translationOptions,
          },
          job,
          this.stageRun(job.id, signal, {
            transitions: {
              begin: beginTranslationTransition,
              progress: translationProgressTransition,
              settle: translationOutcomeTransition,
            },
            onSettled: () => {},
          }),
        ),
    });
  }

  private stageRun<BeginArgs extends unknown[], Progress, Outcome>(
    jobId: string,
    signal: AbortSignal,
    stage: Pick<StageRunOptions<BeginArgs, Progress, Outcome>, 'transitions' | 'onSettled'>,
  ): StageRun<BeginArgs, Progress, Outcome> {
    return createStageRun({
      ...stage,
      jobId,
      signal,
      isShuttingDown: () => this.shuttingDown,
      clock: this.clock,
      commit: (id, isStopped, transition) => this.commitStageWrite(id, isStopped, transition),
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
    await this.events.attach(res, () => this.jobStore.snapshot());
  }

  broadcast(event: JobSseEvent): void {
    this.events.broadcast(event);
  }

  async listJobs(): Promise<JobsListResponse> {
    return this.jobStore.snapshot();
  }

  async getJob(id: string): Promise<Job | null> {
    return this.jobStore.getById(id);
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
    const facts = await downloadFactsOf(await this.settingsStore.getConfig());
    const created = createJobTransition({
      id: crypto.randomUUID(),
      now: isoNow(this.clock),
      request: input,
      facts,
      resolveLayout: (downloadDir) => this.videoFolders.locate(downloadDir, input.video),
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

    const activeDownloadToAwait = this.downloadQueue.getActivePromise(jobId);
    const activeTranslationToAwait = this.translationQueue.getActivePromise(jobId);

    this.abortActiveDownload(jobId);
    this.abortActiveTranslation(jobId);

    await Promise.all([
      waitBounded(this.clock, activeDownloadToAwait, 2000),
      waitBounded(this.clock, activeTranslationToAwait, 2000),
    ]);

    if (existing.output.videoFolder) {
      await this.videoFolders.at(existing.output).cleanupPartials();
    }

    return this.transitionJob(jobId, (current) => {
      const cancelled = cancelTransition(current);
      if (cancelled.ok) {
        this.abortActiveDownload(jobId);
        this.abortActiveTranslation(jobId);
      }
      return cancelled;
    });
  }

  async retryDownloadJob(jobId: string): Promise<Job> {
    await this.requireJob(jobId);
    const facts = await downloadFactsOf(await this.settingsStore.getConfig());
    const updated = await this.transitionJob(jobId, (current) =>
      retryDownloadTransition(current, facts, (downloadDir) =>
        this.videoFolders.locate(downloadDir, current),
      ),
    );
    this.enqueueDownload(updated.id);
    return updated;
  }

  async retryTranslationJob(jobId: string): Promise<Job> {
    const snapshot = await this.requireJob(jobId);
    const checkedPath = snapshot.output.sourceSubtitlePath;
    const checkedOnDisk = snapshot.output.videoFolder
      ? await this.videoFolders.at(snapshot.output).hasSourceSubtitle()
      : false;
    const translationFacts = translationFactsOf(await this.settingsStore.getConfig());

    const updated = await this.transitionJob(jobId, (current) =>
      retryTranslationTransition(current, {
        ...translationFacts,
        sourceSubtitleOnDisk: checkedOnDisk && current.output.sourceSubtitlePath === checkedPath,
      }),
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
      await this.assertVideoFolderNotInUse(job);
      const config = await this.settingsStore.getConfig();
      try {
        if (!job.output.videoFolder) {
          throw invalidVideoFolderPathError();
        }
        deletedFiles = await this.videoFolders
          .at(job.output)
          .remove({ defaultDownloadDir: config.defaultDownloadDir, videoId: job.videoId });
      } catch (err) {
        throw err instanceof VideoFolderError ? videoFolderJobError(err) : err;
      }
    }

    await this.jobStore.remove(jobId);
    this.broadcast({ type: 'job_deleted', jobId });
    return {
      ok: true,
      jobId,
      deletedFiles,
    };
  }

  private async assertVideoFolderNotInUse(job: Job): Promise<void> {
    const folder = job.output.videoFolder.trim();
    if (!folder) {
      return;
    }
    const others = await this.jobStore.list();
    const inUse = others.some((other) => {
      const otherFolder = other.output.videoFolder.trim();
      return (
        other.id !== job.id &&
        isActiveJob(other) &&
        otherFolder.length > 0 &&
        isSameVideoFolderPath(otherFolder, folder)
      );
    });
    if (inUse) {
      throw new JobValidationError(
        '该本地文件夹正被另一个进行中的任务使用，请先取消该任务后再删除文件夹。',
        409,
        'VIDEO_FOLDER_IN_USE',
      );
    }
  }

  async openVideoFolder(jobId: string): Promise<string> {
    const job = await this.requireJob(jobId);
    const opened = openVideoFolderTransition(job, {
      videoFolderOnDisk: job.output.videoFolder
        ? await this.videoFolders.at(job.output).exists()
        : false,
    });
    if (!opened.ok) {
      throw jobLifecycleError(opened);
    }
    const folderPath = opened.job.output.videoFolder;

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
