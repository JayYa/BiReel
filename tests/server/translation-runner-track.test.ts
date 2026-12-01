import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TranslationOutcome } from '../../src/shared/jobLifecycle.js';
import type { SubtitleTrack } from '../../src/shared/types.js';
import { SettingsStore } from '../../src/server/settingsStore.js';
import {
  runTranslationJob,
  type TranslationJobContext,
  type TranslationStageRun,
} from '../../src/server/translationJobRunner.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { makeVideoFolders, ZH_TRACK } from '../helpers/videoFolderFixture.js';

const NOT_APPLICABLE = '该任务未选择非中文字幕，无需执行翻译。';

function makeContext(): TranslationJobContext {
  const dataDir = path.join(os.tmpdir(), 'bireel-translation-runner-track');
  const clock = createFakeClock();
  return {
    settingsStore: new SettingsStore({
      dataDir,
      defaultDownloadDir: dataDir,
      hostPlatform: createFakeHostPlatform('linux'),
    }),
    clock,
    videoFolders: makeVideoFolders(clock),
    translationOptions: {},
  };
}

function recordingRun(): { run: TranslationStageRun; settled: TranslationOutcome[]; begun: number[] } {
  const settled: TranslationOutcome[] = [];
  const begun: number[] = [];
  const run: TranslationStageRun = {
    signal: new AbortController().signal,
    begin: async (totalCues) => {
      begun.push(totalCues);
      return null;
    },
    progress: () => {},
    settle: async (outcome) => {
      settled.push(outcome);
    },
    stopped: () => false,
    cancelled: () => false,
  };
  return { run, settled, begun };
}

function queuedTranslationJob(subtitleTrack: SubtitleTrack | null) {
  const defaultDownloadDir = path.join(os.tmpdir(), 'bireel-translation-runner-track-downloads');
  const job = makeSeedJob({
    id: 'job-track',
    videoId: 'trackVid001',
    defaultDownloadDir,
    status: 'queued_translation',
    subtitleTrack,
  });
  return {
    ...job,
    output: { ...job.output, sourceSubtitlePath: path.join(defaultDownloadDir, 'source.en.srt') },
  };
}

describe('translation runner without a non-Chinese Subtitle Track', () => {
  it('fails translation instead of staying queued when the Job has no Subtitle Track', async () => {
    const { run, settled, begun } = recordingRun();

    await runTranslationJob(makeContext(), queuedTranslationJob(null), run);

    expect(settled).toEqual([{ kind: 'failed', errorMessage: NOT_APPLICABLE }]);
    expect(begun).toEqual([]);
  });

  it('fails translation instead of staying queued when the Job selected a Chinese Subtitle', async () => {
    const { run, settled, begun } = recordingRun();

    await runTranslationJob(makeContext(), queuedTranslationJob(ZH_TRACK), run);

    expect(settled).toEqual([{ kind: 'failed', errorMessage: NOT_APPLICABLE }]);
    expect(begun).toEqual([]);
  });
});
