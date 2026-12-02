import crypto from 'node:crypto';
import type { Response } from 'express';
import type {
  AppConfig,
  CreateJobRequest,
  DeleteJobResponse,
  Job,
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
  type JobLifecycleRejection,
  type JobTransition,
  type TranslationFacts,
} from '../shared/jobLifecycle.js';
import { runDownloadJob } from './downloadJobRunner.js';
import { isoNow, type Clock } from './clock.js';
import type { HostAdapter } from './hostAdapter.js';
import type { YtDlp } from './ytDlp/index.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { jobLifecycleError, videoFolderJobError } from './jobErrors.js';
import type { JobLedger, JobLedgerWrite } from './jobLedger.js';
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
  jobLedger: JobLedger;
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

interface StageStopped {
  ok: false;
  stopped: true;
}

const STAGE_STOPPED: StageStopped = { ok: false, stopped: true };

function appliedJob(written: JobLedgerWrite<JobLifecycleRejection>): Job {
  if (written.kind === 'not_found') {
    throw jobNotFoundError();
  }
  if (written.kind === 'rejected') {
    throw jobLifecycleError(written.rejection);
  }
  return written.job;
}

export class JobOrchestrator {
  private readonly jobLedger: JobLedger;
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

  private readonly manualDownloadRetries = new Set<string>();

  private readonly clock: Clock;

  constructor(options: JobOrchestratorOptions) {
    this.jobLedger = options.jobLedger;
    this.settingsStore = options.settingsStore;
    this.hostAdapter = options.hostAdapter;
    this.ytDlp = options.ytDlp;
    this.videoFolders = options.videoFolders;
    this.hostPlatform = options.hostPlatform ?? currentHostPlatform();
    this.clock = this.hostPlatform.clock;
    this.translationOptions = options.translationOptions ?? {};
    this.translationHandler = options.onJobQueuedForTranslation ?? null;

    this.downloadQueue = new SerialJobQueue({
      isShuttingDown: () => this.shuttingDown,
      loadJob: (jobId) => this.jobLedger.getById(jobId),
      runJob: (job, signal) => {
        const isManualRetry = this.manualDownloadRetries.delete(job.id);
        return runDownloadJob(
          {
            settingsStore: this.settingsStore,
            ytDlp: this.ytDlp,
            clock: this.clock,
            videoFolders: this.videoFolders,
            mayUseInspectionSnapshot: !isManualRetry,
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
        );
      },
    });

    this.translationQueue = new SerialJobQueue({
      isShuttingDown: () => this.shuttingDown,
      loadJob: (jobId) => this.jobLedger.getById(jobId),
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
    const written = await this.jobLedger.transition<JobLifecycleRejection | StageStopped>(
      jobId,
      (current) => (isStopped() ? STAGE_STOPPED : transition(current)),
    );
    return written.kind === 'applied' ? written.job : null;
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
    await this.jobLedger.attachSseClient(res);
  }

  async listJobs(): Promise<JobsListResponse> {
    return this.jobLedger.snapshot();
  }

  async getJob(id: string): Promise<Job | null> {
    return this.jobLedger.getById(id);
  }

  private async requireJob(jobId: string): Promise<Job> {
    const job = await this.jobLedger.getById(jobId);
    if (!job) {
      throw jobNotFoundError();
    }
    return job;
  }

  private async transitionJob(
    jobId: string,
    transition: (current: Job) => JobTransition,
  ): Promise<Job> {
    return appliedJob(await this.jobLedger.transition(jobId, transition));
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
    const persisted = appliedJob(await this.jobLedger.create(created));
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

    const cancelled = await this.transitionJob(jobId, cancelTransition);
    this.abortActiveDownload(jobId);
    this.abortActiveTranslation(jobId);
    return cancelled;
  }

  async retryDownloadJob(jobId: string): Promise<Job> {
    await this.requireJob(jobId);
    const facts = await downloadFactsOf(await this.settingsStore.getConfig());
    const updated = await this.transitionJob(jobId, (current) =>
      retryDownloadTransition(current, facts, (downloadDir) =>
        this.videoFolders.locate(downloadDir, current),
      ),
    );
    this.manualDownloadRetries.add(updated.id);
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

    appliedJob(await this.jobLedger.remove(jobId));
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
    const others = await this.jobLedger.list();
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
    this.jobLedger.stopHeartbeat();

    const activeDownload = this.downloadQueue.shutdown();
    const activeTranslation = this.translationQueue.shutdown();
    await Promise.all([
      activeDownload?.catch(() => {}),
      activeTranslation?.catch(() => {}),
    ]);

    this.jobLedger.closeSseClients();

    await this.jobLedger.flush();
  }
}
