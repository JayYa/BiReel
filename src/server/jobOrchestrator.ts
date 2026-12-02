import crypto from 'node:crypto';
import type { Response } from 'express';
import type { AppConfig, DeleteJobResponse, Job, JobsListResponse } from '../shared/types.js';
import {
  cancelTransition,
  createJobTransition,
  deleteTransition,
  isActiveJob,
  openVideoFolderTransition,
  retryDownloadTransition,
  retryTranslationTransition,
  type DownloadFacts,
  type JobLifecycleRejection,
  type JobTransition,
  type TranslationFacts,
} from '../shared/jobLifecycle.js';
import { isoNow, type Clock } from './clock.js';
import type { HostAdapter } from './hostAdapter.js';
import type { YtDlp } from './ytDlp/index.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { jobLifecycleError, videoFolderJobError } from './jobErrors.js';
import type { JobLedger, JobLedgerWrite } from './jobLedger.js';
import { JobValidationError, checkDefaultDownloadDir, validateCreateJobInput } from './jobValidation.js';
import {
  createDownloadStage,
  createTranslationStage,
  type DownloadStage,
  type TranslationStage,
} from './stage/index.js';
import { isTranslationConfigured, type SettingsStore } from './settingsStore.js';
import type { TranslationPipelineOptions } from './subtitleTranslator.js';
import {
  invalidVideoFolderPathError,
  isSameVideoFolderPath,
  VideoFolderError,
  type VideoFolders,
} from './videoFolder/index.js';

export { JobValidationError } from './jobValidation.js';

export interface JobOrchestratorOptions {
  jobLedger: JobLedger;
  settingsStore: SettingsStore;
  hostAdapter: HostAdapter;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  hostPlatform?: HostPlatform;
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
  private readonly videoFolders: VideoFolders;
  private readonly hostPlatform: HostPlatform;
  private readonly clock: Clock;
  private readonly downloadStage: DownloadStage;
  private readonly translationStage: TranslationStage;

  constructor(options: JobOrchestratorOptions) {
    this.jobLedger = options.jobLedger;
    this.settingsStore = options.settingsStore;
    this.hostAdapter = options.hostAdapter;
    this.videoFolders = options.videoFolders;
    this.hostPlatform = options.hostPlatform ?? currentHostPlatform();
    this.clock = this.hostPlatform.clock;
    this.translationStage = createTranslationStage({
      jobLedger: this.jobLedger,
      settingsStore: this.settingsStore,
      videoFolders: this.videoFolders,
      clock: this.clock,
      translationOptions: options.translationOptions ?? {},
    });
    this.downloadStage = createDownloadStage({
      jobLedger: this.jobLedger,
      settingsStore: this.settingsStore,
      ytDlp: options.ytDlp,
      videoFolders: this.videoFolders,
      clock: this.clock,
      translationStage: this.translationStage,
    });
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

  private async transitionJob(jobId: string, transition: (current: Job) => JobTransition): Promise<Job> {
    return appliedJob(await this.jobLedger.transition(jobId, transition));
  }

  async createJob(rawInput: unknown): Promise<Job> {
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
    this.downloadStage.enqueue(persisted.id, { mayUseInspectionSnapshot: true });
    return persisted;
  }

  async cancelJob(jobId: string): Promise<Job> {
    const existing = await this.requireJob(jobId);

    await Promise.all([this.downloadStage.cancel(existing), this.translationStage.cancel(existing)]);

    const cancelled = await this.transitionJob(jobId, cancelTransition);
    this.downloadStage.abort(jobId);
    this.translationStage.abort(jobId);
    return cancelled;
  }

  async retryDownloadJob(jobId: string): Promise<Job> {
    await this.requireJob(jobId);
    const facts = await downloadFactsOf(await this.settingsStore.getConfig());
    const updated = await this.transitionJob(jobId, (current) =>
      retryDownloadTransition(current, facts, (downloadDir) => this.videoFolders.locate(downloadDir, current)),
    );
    this.downloadStage.enqueue(updated.id, { mayUseInspectionSnapshot: false });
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

    this.translationStage.enqueue(updated.id);

    return updated;
  }

  async deleteJob(jobId: string, options: { deleteFiles?: boolean } = {}): Promise<DeleteJobResponse> {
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
      videoFolderOnDisk: job.output.videoFolder ? await this.videoFolders.at(job.output).exists() : false,
    });
    if (!opened.ok) {
      throw jobLifecycleError(opened);
    }
    const folderPath = opened.job.output.videoFolder;

    await this.hostAdapter.openFolder(folderPath);
    return folderPath;
  }

  async shutdown(): Promise<void> {
    this.jobLedger.stopHeartbeat();

    await Promise.all([this.downloadStage.shutdown(), this.translationStage.shutdown()]);

    this.jobLedger.closeSseClients();

    await this.jobLedger.flush();
  }
}
