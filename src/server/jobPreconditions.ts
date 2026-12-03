import {
  beginTranslationTransition,
  openVideoFolderTransition,
  retryTranslationTransition,
  type BeginTranslationFacts,
  type JobTransition,
} from '../shared/jobLifecycle.js';
import type { Job } from '../shared/types.js';
import { isTranslationConfigured, type SettingsStore } from './settingsStore.js';
import type { VideoFolders } from './videoFolder/index.js';

export type JobCommand = (current: Job) => JobTransition;

export interface JobPreconditionsOptions {
  settingsStore: Pick<SettingsStore, 'getConfig'>;
  videoFolders: VideoFolders;
}

export interface JobPreconditions {
  beginTranslation(job: Job): Promise<JobCommand>;
  retryTranslation(job: Job): Promise<JobCommand>;
  openVideoFolder(job: Job): Promise<JobCommand>;
}

export function createJobPreconditions(options: JobPreconditionsOptions): JobPreconditions {
  const { settingsStore, videoFolders } = options;

  const gatherBeginTranslationFacts = async (job: Job): Promise<BeginTranslationFacts> => {
    const config = await settingsStore.getConfig();
    return {
      translationConfigured: isTranslationConfigured(config),
      sourceSubtitleOnDisk: await videoFolders.at(job.output).hasSourceSubtitle(),
    };
  };

  return {
    beginTranslation: async (job) => {
      try {
        const facts = await gatherBeginTranslationFacts(job);
        return (current) => beginTranslationTransition(current, facts);
      } catch (err) {
        return failBeginTranslation(`翻译失败：${errorReason(err)}`);
      }
    },
    retryTranslation: async (job) => {
      const checkedPath = job.output.sourceSubtitlePath;
      const facts = await gatherBeginTranslationFacts(job);
      return (current) =>
        retryTranslationTransition(current, {
          ...facts,
          sourceSubtitleOnDisk: facts.sourceSubtitleOnDisk && current.output.sourceSubtitlePath === checkedPath,
        });
    },
    openVideoFolder: async (job) => {
      const videoFolderOnDisk = job.output.videoFolder ? await videoFolders.at(job.output).exists() : false;
      return (current) => openVideoFolderTransition(current, { videoFolderOnDisk });
    },
  };
}

function failBeginTranslation(errorMessage: string): JobCommand {
  return (current) => {
    const begun = beginTranslationTransition(current, { translationConfigured: false, sourceSubtitleOnDisk: false });
    return begun.ok ? { ok: true, job: { ...begun.job, status: 'translation_failed', errorMessage } } : begun;
  };
}

function errorReason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
