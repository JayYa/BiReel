import { describe, expect, it } from 'vitest';
import { errorNoticeForCode } from '../../src/shared/apiErrors.js';
import type { Job, JobStatus, SubtitleTrack } from '../../src/shared/types.js';
import { projectJobItem, sortJobsForAttention } from '../../src/client/components/workbench/jobDisplay.js';
import { makeJob, makeSourceVideo } from '../helpers/fakeAppStoreApi.js';

const ENGLISH_TRACK: SubtitleTrack = {
  id: 'manual:en',
  languageCode: 'en',
  languageName: 'English',
  origin: 'manual',
  isChinese: false,
};

const CHINESE_AUTO_TRACK: SubtitleTrack = {
  id: 'auto:zh-Hans',
  languageCode: 'zh-Hans',
  languageName: 'Chinese',
  origin: 'auto',
  isChinese: true,
};

function jobWith(overrides: Partial<Job>): Job {
  return { ...makeJob('job-1', 'queued_download', 1), ...overrides };
}

function outputWith(overrides: Partial<Job['output']>): Job['output'] {
  return { ...makeJob('job-1', 'queued_download', 1).output, ...overrides };
}

function commandReadyJob(status: JobStatus, overrides: Partial<Job> = {}): Job {
  return jobWith({
    status,
    subtitleTrack: ENGLISH_TRACK,
    output: outputWith({
      videoFolder: '/downloads/job-1',
      videoFilePath: '/downloads/job-1/video.mp4',
      sourceSubtitlePath: '/downloads/job-1/video.en.srt',
      bilingualSubtitlePath: null,
    }),
    ...overrides,
  });
}

function formatPresentedCommand(command: { readonly kind: string; readonly disabled: boolean }): string {
  return command.disabled ? `${command.kind}:disabled` : command.kind;
}

function summarizePresentedCommands(view: ReturnType<typeof projectJobItem>): {
  bar: string[];
  stageRetry: string | null;
} {
  const bar = view.commands.map(formatPresentedCommand);
  if (view.layout !== 'detailed') {
    return { bar, stageRetry: null };
  }
  for (const stage of view.stages) {
    if (stage.mode === 'static' && stage.failure?.retryCommand) {
      return { bar, stageRetry: formatPresentedCommand(stage.failure.retryCommand) };
    }
  }
  return { bar, stageRetry: null };
}

describe('sortJobsForAttention', () => {
  it('orders jobs by failed, active, waiting, cancelled, then done while preserving ties', () => {
    const done1 = makeJob('done-1', 'completed', 1);
    const waiting = makeJob('wait-1', 'queued_download', 1);
    const active = makeJob('act-1', 'downloading', 1);
    const failed1 = makeJob('fail-1', 'download_failed', 1);
    const cancelled = makeJob('cancel-1', 'cancelled', 1);
    const failed2 = makeJob('fail-2', 'translation_failed', 1);
    const done2 = makeJob('done-2', 'completed', 1);

    const sorted = sortJobsForAttention([done1, waiting, active, failed1, cancelled, failed2, done2]);

    expect(sorted.map((job) => job.id)).toEqual([
      'fail-1',
      'fail-2',
      'act-1',
      'wait-1',
      'cancel-1',
      'done-1',
      'done-2',
    ]);
  });
});

describe('projectJobItem', () => {
  it.each([
    ['queued_inspection', 'inspection', 'inspecting'],
    ['inspecting', 'inspection', 'inspecting'],
    ['inspection_failed', 'inspection', 'inspecting:failed'],
    ['inspected', 'preview', 'preview'],
    ['queued_download', 'detailed', 'detailed'],
    ['downloading', 'detailed', 'detailed'],
    ['download_failed', 'detailed', 'detailed:failed'],
    ['queued_translation', 'detailed', 'detailed'],
    ['translating', 'detailed', 'detailed'],
    ['translation_failed', 'detailed', 'detailed:failed'],
    ['cancelled', 'detailed', 'detailed'],
    ['completed', 'completed', 'completed'],
  ] as const)('groups %s by card layout and command error for motion', (status, layout, key) => {
    const job = commandReadyJob(status, { sourceVideo: makeSourceVideo() });
    const view = projectJobItem(job, true, undefined);
    expect(view.layout).toBe(layout);
    expect(view.layoutKey).toBe(key);
    const error = errorNoticeForCode('MISSING_DEEPSEEK_API_KEY', 'missing key');
    expect(projectJobItem(job, true, error).layoutKey).toBe(key + ':error');
  });
  it.each([
    ['queued_inspection', ['cancel']],
    ['inspecting', ['cancel']],
    ['inspection_failed', ['retryInspection', 'delete']],
    ['inspected', ['delete']],
  ] as const)('offers only inspection commands for %s', (status, kinds) => {
    const view = projectJobItem(jobWith({ status, sourceVideo: makeSourceVideo() }), true, undefined);
    expect(view.commands.map((c) => c.kind)).toEqual(kinds);
    if (kinds.some((kind) => kind === 'delete')) expect(view.commands.at(-1)).toMatchObject({ confirm: false });
  });
  it('offers direct removal for a missing inspection result and confirms deletion after download', () => {
    const view = projectJobItem(jobWith({ status: 'inspected' }), true, undefined);
    expect(view).toMatchObject({
      layout: 'inspection',
      errorMessage: '解析结果缺失，请删除后重新解析。',
      commands: [{ kind: 'delete', confirm: false }],
    });
    expect(projectJobItem(commandReadyJob('completed'), true, undefined).commands.at(-1)).toMatchObject({
      kind: 'delete',
      confirm: true,
    });
  });
  it('projects a completed job with subtitle cue summary, command error, and hides disabled retry', () => {
    const job = commandReadyJob('completed', {
      durationText: '12:34',
      translationProgress: { phase: 'translating', completedCues: 1200, totalCues: 1200 },
    });
    const commandError = errorNoticeForCode('INTERNAL_ERROR', '找不到文件夹');

    const view = projectJobItem(job, false, commandError);

    expect(view.layout).toBe('completed');
    if (view.layout !== 'completed') return;
    expect(view.tone).toBe('done');
    expect(view.statusLabel).toBe('已完成');
    expect(view.metaItems).toEqual(['1080p', '双语翻译（人工 · en）', '12:34', '双语字幕 1,200 / 1,200 条']);
    expect(view.notice).toEqual(commandError);
    expect(view.commands.map((command) => command.kind)).toEqual(['openVideoFolder', 'delete']);
  });

  it('includes enabled retryTranslation on a completed job in the expected command order', () => {
    const job = commandReadyJob('completed', {
      output: outputWith({
        videoFolder: '/downloads/job-1',
        videoFilePath: '/downloads/job-1/video.mp4',
        sourceSubtitlePath: '/downloads/job-1/video.en.srt',
        bilingualSubtitlePath: '/downloads/job-1/video.srt',
      }),
    });

    const view = projectJobItem(job, true, undefined);

    expect(view.layout).toBe('completed');
    expect(view.commands.map((command) => command.kind)).toEqual(['openVideoFolder', 'retryTranslation', 'delete']);
  });

  it.each([
    ['queued_download', true, { bar: ['cancel', 'openVideoFolder'], stageRetry: null }],
    ['downloading', true, { bar: ['cancel', 'openVideoFolder'], stageRetry: null }],
    ['queued_translation', true, { bar: ['cancel', 'openVideoFolder'], stageRetry: null }],
    ['translating', true, { bar: ['cancel', 'openVideoFolder'], stageRetry: null }],
    ['queued_download', false, { bar: ['cancel', 'openVideoFolder'], stageRetry: null }],
    ['downloading', false, { bar: ['cancel', 'openVideoFolder'], stageRetry: null }],
    ['queued_translation', false, { bar: ['cancel', 'openVideoFolder'], stageRetry: null }],
    ['translating', false, { bar: ['cancel', 'openVideoFolder'], stageRetry: null }],
    ['completed', true, { bar: ['openVideoFolder', 'retryTranslation', 'delete'], stageRetry: null }],
    ['completed', false, { bar: ['openVideoFolder', 'delete'], stageRetry: null }],
    ['download_failed', true, { bar: ['retryTranslation', 'openVideoFolder', 'delete'], stageRetry: 'retryDownload' }],
    ['download_failed', false, { bar: ['openVideoFolder', 'delete'], stageRetry: 'retryDownload:disabled' }],
    ['translation_failed', true, { bar: ['openVideoFolder', 'delete'], stageRetry: 'retryTranslation' }],
    ['translation_failed', false, { bar: ['openVideoFolder', 'delete'], stageRetry: 'retryTranslation:disabled' }],
    ['cancelled', true, { bar: ['retryDownload', 'retryTranslation', 'openVideoFolder', 'delete'], stageRetry: null }],
    ['cancelled', false, { bar: ['openVideoFolder', 'delete'], stageRetry: null }],
  ] as const)(
    'presents commands for a %s Job with translationConfigured=%s',
    (status, translationConfigured, expected) => {
      const view = projectJobItem(commandReadyJob(status), translationConfigured, undefined);
      expect(summarizePresentedCommands(view)).toEqual(expected);
    },
  );

  it.each([
    ['download_failed', true, { bar: ['openVideoFolder', 'delete'], stageRetry: 'retryDownload' }],
    ['download_failed', false, { bar: ['openVideoFolder', 'delete'], stageRetry: 'retryDownload' }],
    ['translation_failed', false, { bar: ['openVideoFolder', 'delete'], stageRetry: null }],
  ] as const)(
    'presents commands for a %s Job without subtitles needing translation (configured=%s)',
    (status, translationConfigured, expected) => {
      const view = projectJobItem(commandReadyJob(status, { subtitleTrack: null }), translationConfigured, undefined);
      expect(summarizePresentedCommands(view)).toEqual(expected);
    },
  );

  it('omits retryTranslation when the Source Subtitle was never downloaded and openVideoFolder before a folder exists', () => {
    const failedWithoutSource = commandReadyJob('download_failed', {
      output: outputWith({
        videoFolder: '/downloads/job-1',
        videoFilePath: null,
        sourceSubtitlePath: null,
        bilingualSubtitlePath: null,
      }),
    });
    expect(summarizePresentedCommands(projectJobItem(failedWithoutSource, true, undefined))).toEqual({
      bar: ['openVideoFolder', 'delete'],
      stageRetry: 'retryDownload',
    });

    const queuedWithoutFolder = commandReadyJob('queued_download', {
      output: outputWith({ videoFolder: '' }),
    });
    expect(summarizePresentedCommands(projectJobItem(queuedWithoutFolder, true, undefined))).toEqual({
      bar: ['cancel'],
      stageRetry: null,
    });
  });

  it('projects queued_download and queued_translation stages with waiting tone and cancel command', () => {
    const queuedDownload = jobWith({ status: 'queued_download', subtitleTrack: ENGLISH_TRACK });
    const downloadView = projectJobItem(queuedDownload, true, undefined);
    expect(downloadView.layout).toBe('detailed');
    if (downloadView.layout !== 'detailed') return;
    expect(downloadView.tone).toBe('waiting');
    expect(downloadView.statusLabel).toBe('排队下载中');
    expect(downloadView.stages[0]).toMatchObject({ mode: 'static', state: 'waiting', label: '排队中' });
    expect(downloadView.stages[1]).toMatchObject({ mode: 'static', state: 'waiting', label: '等下载完成' });
    expect(downloadView.commands.map((command) => command.kind)).toEqual(['cancel']);

    const queuedTranslation = jobWith({ status: 'queued_translation', subtitleTrack: ENGLISH_TRACK });
    const translationView = projectJobItem(queuedTranslation, true, undefined);
    expect(translationView.layout).toBe('detailed');
    if (translationView.layout !== 'detailed') return;
    expect(translationView.tone).toBe('waiting');
    expect(translationView.statusLabel).toBe('等待翻译');
    expect(translationView.stages[0]).toMatchObject({ mode: 'static', state: 'done', label: '完成' });
    expect(translationView.stages[1]).toMatchObject({ mode: 'static', state: 'waiting', label: '排队中' });
  });

  it('projects active download progress for preparing, determinate, total-only, and out-of-range states', () => {
    const preparing = jobWith({
      status: 'downloading',
      downloadProgress: { percent: null, downloadedText: null, totalSizeText: null, speedText: null, etaText: null },
    });
    const preparingView = projectJobItem(preparing, true, undefined);
    expect(preparingView.layout).toBe('detailed');
    if (preparingView.layout !== 'detailed') return;
    expect(preparingView.stages[0]).toEqual({
      mode: 'active',
      name: '下载',
      ariaLabel: '下载进度',
      value: null,
      max: 100,
      format: { style: 'percent', maximumFractionDigits: 1 },
      fallbackValueText: '准备中…',
      fillFraction: null,
      detail: null,
    });

    const active = jobWith({
      status: 'downloading',
      downloadProgress: {
        percent: 42.5,
        downloadedText: '42 MiB',
        totalSizeText: '100 MiB',
        speedText: '5 MiB/s',
        etaText: '00:12',
      },
    });
    const activeView = projectJobItem(active, true, undefined);
    expect(activeView.layout).toBe('detailed');
    if (activeView.layout !== 'detailed') return;
    expect(activeView.stages[0]).toMatchObject({
      mode: 'active',
      value: 42.5,
      fillFraction: 0.425,
      detail: '42 MiB / 100 MiB · 5 MiB/s · 剩余 00:12',
    });

    const totalOnlyOverflow = jobWith({
      status: 'downloading',
      downloadProgress: {
        percent: 150,
        downloadedText: null,
        totalSizeText: '100 MiB',
        speedText: null,
        etaText: null,
      },
    });
    const overflowView = projectJobItem(totalOnlyOverflow, true, undefined);
    expect(overflowView.layout).toBe('detailed');
    if (overflowView.layout !== 'detailed') return;
    expect(overflowView.stages[0]).toMatchObject({
      mode: 'active',
      fillFraction: 1,
      detail: '100 MiB',
    });

    const nonFinite = jobWith({
      status: 'downloading',
      downloadProgress: {
        percent: Number.NaN,
        downloadedText: null,
        totalSizeText: null,
        speedText: null,
        etaText: null,
      },
    });
    const nonFiniteView = projectJobItem(nonFinite, true, undefined);
    expect(nonFiniteView.layout).toBe('detailed');
    if (nonFiniteView.layout !== 'detailed') return;
    expect(nonFiniteView.stages[0]).toMatchObject({ mode: 'active', fillFraction: null });
  });

  it('projects active translation progress for analyzing and counting phases', () => {
    const analyzing = jobWith({
      status: 'translating',
      subtitleTrack: ENGLISH_TRACK,
      translationProgress: { phase: 'preAnalyzing', completedCues: 0, totalCues: 0 },
    });
    const analyzingView = projectJobItem(analyzing, true, undefined);
    expect(analyzingView.layout).toBe('detailed');
    if (analyzingView.layout !== 'detailed') return;
    expect(analyzingView.stages[1]).toEqual({
      mode: 'active',
      name: '翻译',
      ariaLabel: '翻译进度',
      value: null,
      max: 100,
      format: { style: 'percent' },
      fallbackValueText: '正在分析全文…',
      fillFraction: null,
      detail: null,
    });

    const counting = jobWith({
      status: 'translating',
      subtitleTrack: ENGLISH_TRACK,
      translationProgress: { phase: 'translating', completedCues: 25, totalCues: 100 },
    });
    const countingView = projectJobItem(counting, true, undefined);
    expect(countingView.layout).toBe('detailed');
    if (countingView.layout !== 'detailed') return;
    expect(countingView.stages[1]).toMatchObject({
      mode: 'active',
      value: 25,
      max: 100,
      fillFraction: 0.25,
      detail: '25 / 100 条',
    });
  });

  it('normalizes failure prefixes and routes disabled retry notice into the failed stage', () => {
    const withoutPrefix = jobWith({
      status: 'download_failed',
      subtitleTrack: ENGLISH_TRACK,
      errorMessage: '网络连接超时',
    });
    const view = projectJobItem(withoutPrefix, false, undefined);

    expect(view.layout).toBe('detailed');
    if (view.layout !== 'detailed') return;
    expect(view.errorMessage).toBeNull();
    expect(view.notice).toBeNull();
    expect(view.commands.map((command) => command.kind)).toEqual(['delete']);
    expect(view.stages[0]).toMatchObject({
      mode: 'static',
      state: 'failed',
      failure: {
        prefix: '下载失败：',
        message: '网络连接超时',
        notice: {
          needsSettingsFix: true,
        },
        retryCommand: { kind: 'retryDownload', label: '重试下载', disabled: true },
      },
    });
    if (view.stages[0].mode === 'static') {
      expect(view.stages[0].failure?.notice?.message).toContain('DeepSeek API Key');
    }

    const alreadyPrefixed = jobWith({
      status: 'download_failed',
      errorMessage: '下载失败：HTTP 403',
    });
    const prefixedView = projectJobItem(alreadyPrefixed, true, undefined);
    expect(prefixedView.layout).toBe('detailed');
    if (prefixedView.layout !== 'detailed') return;
    expect(prefixedView.stages[0]).toMatchObject({
      mode: 'static',
      failure: { prefix: null, message: '下载失败：HTTP 403' },
    });

    const emptyMessage = jobWith({ status: 'download_failed', errorMessage: null });
    const emptyView = projectJobItem(emptyMessage, true, undefined);
    expect(emptyView.layout).toBe('detailed');
    if (emptyView.layout !== 'detailed') return;
    expect(emptyView.stages[0]).toMatchObject({
      mode: 'static',
      failure: { prefix: '下载失败', message: null },
    });
  });

  it('prefers commandError over disabled retry notice on translation_failed and keeps partial cues', () => {
    const job = commandReadyJob('translation_failed', {
      errorMessage: 'DeepSeek 限流',
      translationProgress: { phase: 'translating', completedCues: 12, totalCues: 50 },
    });
    const commandError = errorNoticeForCode('JOB_NOT_FOUND', '任务状态已变更');
    const view = projectJobItem(job, false, commandError);

    expect(view.layout).toBe('detailed');
    if (view.layout !== 'detailed') return;
    expect(view.notice).toBeNull();
    expect(view.commands.map((command) => command.kind)).toEqual(['openVideoFolder', 'delete']);
    expect(view.stages[1]).toMatchObject({
      mode: 'static',
      state: 'failed',
      detail: '已翻译 12 / 50 条',
      failure: {
        prefix: '翻译失败：',
        message: 'DeepSeek 限流',
        notice: commandError,
        retryCommand: { kind: 'retryTranslation', disabled: true },
      },
    });
  });

  it('shows skipped translation for Chinese or absent subtitle tracks and handles cancelled download states', () => {
    const chineseCancelled = jobWith({
      status: 'cancelled',
      subtitleTrack: CHINESE_AUTO_TRACK,
      errorMessage: '已由用户中止',
      output: outputWith({
        videoFolder: '/downloads/job-1',
        videoFilePath: '/downloads/job-1/video.mp4',
        sourceSubtitlePath: null,
        bilingualSubtitlePath: null,
      }),
    });
    const commandError = errorNoticeForCode('INTERNAL_ERROR', '打开失败');
    const view = projectJobItem(chineseCancelled, true, commandError);

    expect(view.layout).toBe('detailed');
    if (view.layout !== 'detailed') return;
    expect(view.metaItems).toEqual(['1080p', '中文字幕（自动 · zh-Hans）', '03:00']);
    expect(view.stages[0]).toMatchObject({ mode: 'static', state: 'done', label: '完成' });
    expect(view.stages[1]).toMatchObject({ mode: 'static', state: 'skipped', label: '中文字幕，无需翻译' });
    expect(view.errorMessage).toBe('已由用户中止');
    expect(view.notice).toEqual(commandError);
    expect(view.commands.map((command) => command.kind)).toEqual(['retryDownload', 'openVideoFolder', 'delete']);

    const noSubtitleCancelledBeforeFinish = jobWith({
      status: 'cancelled',
      subtitleTrack: null,
      durationText: undefined,
    });
    const noSubtitleView = projectJobItem(noSubtitleCancelledBeforeFinish, true, undefined);
    expect(noSubtitleView.layout).toBe('detailed');
    if (noSubtitleView.layout !== 'detailed') return;
    expect(noSubtitleView.metaItems).toEqual(['1080p', '不下载字幕']);
    expect(noSubtitleView.stages[0]).toMatchObject({ mode: 'static', state: 'cancelled', label: '已停止' });
    expect(noSubtitleView.stages[1]).toMatchObject({ mode: 'static', state: 'skipped', label: '不下载字幕' });
  });
});
