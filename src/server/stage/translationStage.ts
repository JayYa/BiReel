import { translationOutcomeTransition, translationProgressTransition } from '../../shared/jobLifecycle.js';
import type { Clock } from '../clock.js';
import type { JobLedger } from '../jobLedger.js';
import type { JobCommand, JobPreconditions } from '../jobPreconditions.js';
import type { SettingsStore } from '../settingsStore.js';
import type { VideoFolders } from '../videoFolder/index.js';
import { createStage, type Stage } from './stage.js';
import { runTranslationJob } from './translationJobRunner.js';

export interface TranslationStageOptions {
  jobLedger: JobLedger;
  settingsStore: SettingsStore;
  preconditions: JobPreconditions;
  videoFolders: VideoFolders;
  clock: Clock;
}

export function createTranslationStage(options: TranslationStageOptions): Stage<void> {
  const { jobLedger, settingsStore, preconditions, videoFolders, clock } = options;
  return createStage({
    name: '翻译',
    jobLedger,
    clock,
    transitions: {
      begin: (job, command: JobCommand) => command(job),
      progress: translationProgressTransition,
      settle: translationOutcomeTransition,
    },
    runJob: (job, _enqueued: void, run) =>
      runTranslationJob({ settingsStore, preconditions, clock, videoFolders }, job, run),
    onSettled: () => {},
  });
}
