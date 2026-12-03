import {
  beginTranslationTransition,
  translationOutcomeTransition,
  translationProgressTransition,
} from '../../shared/jobLifecycle.js';
import type { Clock } from '../clock.js';
import type { JobLedger } from '../jobLedger.js';
import type { SettingsStore } from '../settingsStore.js';
import type { VideoFolders } from '../videoFolder/index.js';
import { createStage, type Stage } from './stage.js';
import { runTranslationJob } from './translationJobRunner.js';

export interface TranslationStageOptions {
  jobLedger: JobLedger;
  settingsStore: SettingsStore;
  videoFolders: VideoFolders;
  clock: Clock;
}

export function createTranslationStage(options: TranslationStageOptions): Stage<void> {
  const { jobLedger, settingsStore, videoFolders, clock } = options;
  return createStage({
    name: '翻译',
    jobLedger,
    clock,
    transitions: {
      begin: beginTranslationTransition,
      progress: translationProgressTransition,
      settle: translationOutcomeTransition,
    },
    runJob: (job, _enqueued: void, run) => runTranslationJob({ settingsStore, clock, videoFolders }, job, run),
    onSettled: () => {},
  });
}
