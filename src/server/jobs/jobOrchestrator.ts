import crypto from 'node:crypto';
import type { Response } from 'express';
import type { DeleteJobResponse, Job, JobsListResponse } from '../../shared/types.js';
import { type JobLifecycleRejection, type JobTransition } from '../../shared/jobLifecycle.js';
import { isoNow, type Clock } from '../clock.js';
import type { DesktopShell } from '../desktopShell.js';
import type { YtDlp } from '../ytDlp/index.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { JobLedger, JobLedgerWrite } from './jobLedger.js';
import { createJobPreconditions, type GatheredTransition, type JobPreconditions } from './jobPreconditions.js';
import { JobLifecycleError, JobNotFoundError } from './jobErrors.js';
import { validateCreateJobInput } from './jobValidation.js';
import { createJobPipeline, type JobPipeline } from './stage/index.js';
import type { SettingsStore } from '../settings/index.js';
import type { SubtitleFontFiles } from '../subtitles/index.js';
import type { VideoFolders } from '../videoFolder/index.js';

export interface JobOrchestratorOptions {
  jobLedger: JobLedger;
  settingsStore: Pick<SettingsStore, 'getConfig'>;
  openFolder: DesktopShell['openFolder'];
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  loadSubtitleFonts: () => Promise<SubtitleFontFiles>;
  hostPlatform: HostPlatform;
}

function appliedJob(written: JobLedgerWrite<JobLifecycleRejection>): Job {
  if (written.kind === 'not_found') {
    throw new JobNotFoundError();
  }
  if (written.kind === 'rejected') {
    throw new JobLifecycleError(written.rejection);
  }
  return written.job;
}

type JobCommand = { target: 'new'; gather: () => Promise<JobTransition> } | ExistingJobCommand;

interface ExistingJobCommand {
  target: 'existing';
  jobId: string;
  gather: (job: Job) => Promise<GatheredTransition>;
}

type JobCommit =
  | { write: 'create'; transition: JobTransition }
  | { write: 'transition' | 'remove'; jobId: string; transition: GatheredTransition };

export class JobOrchestrator {
  private readonly jobLedger: JobLedger;
  private readonly settingsStore: Pick<SettingsStore, 'getConfig'>;
  private readonly openFolder: DesktopShell['openFolder'];
  private readonly videoFolders: VideoFolders;
  private readonly hostPlatform: HostPlatform;
  private readonly clock: Clock;
  private readonly jobPipeline: JobPipeline;
  private readonly preconditions: JobPreconditions;

  constructor(options: JobOrchestratorOptions) {
    this.jobLedger = options.jobLedger;
    this.settingsStore = options.settingsStore;
    this.openFolder = options.openFolder;
    this.videoFolders = options.videoFolders;
    this.hostPlatform = options.hostPlatform;
    this.clock = this.hostPlatform.clock;
    this.preconditions = createJobPreconditions({
      settingsStore: this.settingsStore,
      videoFolders: this.videoFolders,
      jobs: this.jobLedger,
    });
    this.jobPipeline = createJobPipeline({
      jobLedger: this.jobLedger,
      settingsStore: this.settingsStore,
      preconditions: this.preconditions,
      ytDlp: options.ytDlp,
      videoFolders: this.videoFolders,
      clock: this.clock,
      loadSubtitleFonts: options.loadSubtitleFonts,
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
      throw new JobNotFoundError();
    }
    return job;
  }

  private async commit(commit: JobCommit): Promise<Job> {
    switch (commit.write) {
      case 'create':
        return appliedJob(await this.jobLedger.create(commit.transition));
      case 'transition':
        return appliedJob(await this.jobLedger.transition(commit.jobId, commit.transition));
      case 'remove':
        return appliedJob(await this.jobLedger.remove(commit.jobId, commit.transition));
    }
  }

  private async submit(command: JobCommand, enqueue: (job: Job) => void): Promise<Job> {
    const job = await this.commit(
      command.target === 'new'
        ? { write: 'create', transition: await command.gather() }
        : {
            write: 'transition',
            jobId: command.jobId,
            transition: await command.gather(await this.requireJob(command.jobId)),
          },
    );
    enqueue(job);
    return job;
  }

  private async decide(command: ExistingJobCommand): Promise<Job> {
    return this.decideOn(command.jobId, await command.gather(await this.requireJob(command.jobId)));
  }

  private async decideOn(jobId: string, transition: GatheredTransition): Promise<Job> {
    const decided = transition(await this.requireJob(jobId));
    if (!decided.ok) {
      throw new JobLifecycleError(decided);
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
    const gathered = await this.preconditions.deleteJob(await this.requireJob(jobId), {
      deleteFiles: options.deleteFiles === true,
    });
    const deleting = await this.decideOn(jobId, gathered.transition);
    const deletedFiles = gathered.deleteFiles
      ? await this.videoFolders
          .at(deleting.output)
          .remove({ defaultDownloadDir: gathered.defaultDownloadDir, videoId: deleting.videoId })
      : false;

    await this.commit({ write: 'remove', jobId, transition: gathered.transition });
    return {
      ok: true,
      jobId,
      deletedFiles,
    };
  }

  async openVideoFolder(jobId: string): Promise<string> {
    const opened = await this.decide({
      target: 'existing',
      jobId,
      gather: (job) => this.preconditions.openVideoFolder(job),
    });
    const folderPath = opened.output.videoFolder;

    await this.openFolder(folderPath);
    return folderPath;
  }

  async shutdown(): Promise<void> {
    await this.jobPipeline.shutdown();
    await this.jobLedger.close();
  }
}
