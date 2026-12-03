import crypto from 'node:crypto';
import type { Response } from 'express';
import type { DeleteJobResponse, Job, JobsListResponse } from '../shared/types.js';
import {
  deleteTransition,
  isActiveJob,
  type JobLifecycleErrorCode,
  type JobLifecycleRejection,
  type JobTransition,
} from '../shared/jobLifecycle.js';
import { isoNow, type Clock } from './clock.js';
import type { HostAdapter } from './hostAdapter.js';
import type { YtDlp } from './ytDlp/index.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import type { JobLedger, JobLedgerWrite } from './jobLedger.js';
import { createJobPreconditions, type GatheredTransition, type JobPreconditions } from './jobPreconditions.js';
import { JobValidationError, validateCreateJobInput } from './jobValidation.js';
import { createJobPipeline, type JobPipeline } from './stage/index.js';
import type { SettingsStore } from './settingsStore.js';
import {
  invalidVideoFolderPathError,
  isSameVideoFolderPath,
  VideoFolderError,
  type VideoFolderErrorKind,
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
}

const JOB_LIFECYCLE_HTTP_STATUS: Record<JobLifecycleErrorCode, number> = {
  JOB_NOT_CANCELLABLE: 409,
  JOB_IS_ACTIVE: 409,
  JOB_NOT_QUEUED_FOR_DOWNLOAD: 409,
  JOB_NOT_DOWNLOADING: 409,
  JOB_NOT_QUEUED_FOR_TRANSLATION: 409,
  JOB_NOT_TRANSLATING: 409,
  VIDEO_FOLDER_NOT_FOUND: 404,
  TRANSLATION_NOT_APPLICABLE: 400,
  MISSING_DEEPSEEK_API_KEY: 400,
  JOB_RETRY_DOWNLOAD_NOT_ALLOWED: 409,
  SOURCE_SUBTITLE_MISSING: 400,
  INVALID_DOWNLOAD_DIR: 400,
  JOB_CHANGED: 409,
};

function jobLifecycleError(rejection: JobLifecycleRejection): JobValidationError {
  return new JobValidationError(rejection.message, JOB_LIFECYCLE_HTTP_STATUS[rejection.code], rejection.code);
}

const VIDEO_FOLDER_ERROR_RESPONSE: Record<VideoFolderErrorKind, { status: number; code: string }> = {
  unsafe_path: { status: 400, code: 'UNSAFE_VIDEO_FOLDER_PATH' },
  delete_failed: { status: 500, code: 'DELETE_FILES_FAILED' },
};

function videoFolderJobError(err: VideoFolderError): JobValidationError {
  const { status, code } = VIDEO_FOLDER_ERROR_RESPONSE[err.kind];
  return new JobValidationError(err.message, status, code);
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

type JobCommand = { target: 'new'; gather: () => Promise<JobTransition> } | ExistingJobCommand;

interface ExistingJobCommand {
  target: 'existing';
  jobId: string;
  gather: (job: Job) => Promise<GatheredTransition>;
}

export class JobOrchestrator {
  private readonly jobLedger: JobLedger;
  private readonly settingsStore: SettingsStore;
  private readonly hostAdapter: HostAdapter;
  private readonly videoFolders: VideoFolders;
  private readonly hostPlatform: HostPlatform;
  private readonly clock: Clock;
  private readonly jobPipeline: JobPipeline;
  private readonly preconditions: JobPreconditions;

  constructor(options: JobOrchestratorOptions) {
    this.jobLedger = options.jobLedger;
    this.settingsStore = options.settingsStore;
    this.hostAdapter = options.hostAdapter;
    this.videoFolders = options.videoFolders;
    this.hostPlatform = options.hostPlatform ?? currentHostPlatform();
    this.clock = this.hostPlatform.clock;
    this.preconditions = createJobPreconditions({ settingsStore: this.settingsStore, videoFolders: this.videoFolders });
    this.jobPipeline = createJobPipeline({
      jobLedger: this.jobLedger,
      settingsStore: this.settingsStore,
      preconditions: this.preconditions,
      ytDlp: options.ytDlp,
      videoFolders: this.videoFolders,
      clock: this.clock,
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

  private async gatherFor(command: ExistingJobCommand): Promise<GatheredTransition> {
    return command.gather(await this.requireJob(command.jobId));
  }

  private async submit(command: JobCommand, enqueue: (job: Job) => void): Promise<Job> {
    const written =
      command.target === 'new'
        ? await this.jobLedger.create(await command.gather())
        : await this.jobLedger.transition(command.jobId, await this.gatherFor(command));
    const job = appliedJob(written);
    enqueue(job);
    return job;
  }

  private async decide(command: ExistingJobCommand): Promise<Job> {
    const transition = await this.gatherFor(command);
    const decided = transition(await this.requireJob(command.jobId));
    if (!decided.ok) {
      throw jobLifecycleError(decided);
    }
    return decided.job;
  }

  async createJob(rawInput: unknown): Promise<Job> {
    const input = validateCreateJobInput(rawInput);
    return this.submit(
      {
        target: 'new',
        gather: () =>
          this.preconditions.createJob({ id: crypto.randomUUID(), now: isoNow(this.clock), request: input }),
      },
      (job) => this.jobPipeline.enqueueDownload(job.id, { mayUseInspectionSnapshot: true }),
    );
  }

  async cancelJob(jobId: string): Promise<Job> {
    return appliedJob(await this.jobPipeline.cancel(jobId));
  }

  async retryDownloadJob(jobId: string): Promise<Job> {
    return this.submit({ target: 'existing', jobId, gather: (job) => this.preconditions.retryDownload(job) }, (job) =>
      this.jobPipeline.enqueueDownload(job.id, { mayUseInspectionSnapshot: false }),
    );
  }

  async retryTranslationJob(jobId: string): Promise<Job> {
    return this.submit(
      { target: 'existing', jobId, gather: (job) => this.preconditions.retryTranslation(job) },
      (job) => this.jobPipeline.enqueueTranslation(job.id),
    );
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
    const opened = await this.decide({
      target: 'existing',
      jobId,
      gather: (job) => this.preconditions.openVideoFolder(job),
    });
    const folderPath = opened.output.videoFolder;

    await this.hostAdapter.openFolder(folderPath);
    return folderPath;
  }

  async shutdown(): Promise<void> {
    await this.jobPipeline.shutdown();
    await this.jobLedger.close();
  }
}
