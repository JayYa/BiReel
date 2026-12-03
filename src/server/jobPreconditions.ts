import { beginTranslationTransition, type JobTransition } from '../shared/jobLifecycle.js';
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
}

export function createJobPreconditions(options: JobPreconditionsOptions): JobPreconditions {
  const { settingsStore, videoFolders } = options;
  return {
    beginTranslation: async (job) => {
      const config = await settingsStore.getConfig();
      const facts = {
        translationConfigured: isTranslationConfigured(config),
        sourceSubtitleOnDisk: await videoFolders.at(job.output).hasSourceSubtitle(),
      };
      return (current) => beginTranslationTransition(current, facts);
    },
  };
}
