import { expect, it } from 'vitest';
import type { Job } from '../../src/shared/types.js';
import { required } from '../helpers/narrow.js';
import { projectJobItem } from '../../src/client/components/workbench/jobDisplay.js';
import { makeJob, makeSourceVideo } from '../helpers/fakeAppStoreApi.js';

function detailedJob(job: Job) {
  const view = projectJobItem(job, true, undefined);
  if (view.layout !== 'detailed') throw new Error(`Expected detailed Job, got ${view.layout}`);
  return view;
}

it('distinguishes completed Jobs with an Exported Video', () => {
  const job = makeJob('video', 'completed', 1);
  job.output.videoFilePath = 'video.mp4';
  expect(projectJobItem(job, true, undefined)).toMatchObject({ layout: 'completed', statusLabel: '已完成' });
  job.output.exportVideoPath = 'video.export.mp4';
  expect(projectJobItem(job, true, undefined)).toMatchObject({ layout: 'completed', statusLabel: '已导出' });
});

it('changes the Job layout only when a Stage detail appears or disappears', () => {
  const job = makeJob('download', 'downloading', 1);
  const key = () => projectJobItem(job, true, undefined).layoutKey;
  const empty = key();
  job.downloadProgress.speedText = '1 MB/s';
  const visible = key();
  expect(visible).not.toBe(empty);
  job.downloadProgress.speedText = '2 MB/s';
  expect(key()).toBe(visible);
  job.downloadProgress.speedText = null;
  expect(key()).toBe(empty);
});

it('emphasizes opening the Video Folder only after completion', () => {
  const job = makeJob('video', 'downloading', 1);
  job.output.videoFolder = 'video';
  const active = detailedJob(job);
  expect(active.commands).toContainEqual(
    expect.objectContaining({ kind: 'openVideoFolder', secondary: true, iconOnly: true }),
  );
  job.status = 'completed';
  job.output.videoFilePath = 'video/video.mp4';
  const completed = projectJobItem(job, true, undefined);
  if (completed.layout !== 'completed') throw new Error('Expected a completed Job');
  expect(completed.commands).toMatchObject([
    { kind: 'openVideoFolder', secondary: false, iconOnly: false },
    { kind: 'export', secondary: true, iconOnly: false },
    { kind: 'delete', confirm: true, secondary: true, iconOnly: true },
  ]);
});

it('offers direct record deletion and retains the command hint in the preview', () => {
  const job = makeJob('preview', 'inspected', 1);
  job.sourceVideo = makeSourceVideo();
  const notice = { message: '请求失败', hint: '请重试', needsSettingsFix: false };
  expect(projectJobItem(job, true, notice)).toMatchObject({
    layout: 'preview',
    notice,
    deleteCommand: { kind: 'delete', confirm: false, secondary: false, iconOnly: false, label: '删除' },
  });
});

it('offers inspection retry and record-only deletion after inspection fails', () => {
  expect(projectJobItem(makeJob('inspect', 'inspection_failed', 1), true, undefined)).toMatchObject({
    layout: 'inspection',
    commands: [
      { kind: 'retryInspection', disabled: false },
      { kind: 'delete', confirm: false },
    ],
  });
});

it('shows cue progress while translating a Subtitle Track', () => {
  const job = makeJob('translation', 'translating', 1);
  job.subtitleTrack = required(makeSourceVideo().subtitleTracks[0]);
  job.translationProgress = { phase: 'translating', completedCues: 3, totalCues: 10 };
  expect(projectJobItem(job, true, undefined)).toMatchObject({
    stages: [{ state: 'done' }, { mode: 'active', value: 3, max: 10, detail: '3 / 10 条' }],
  });
});

it.each([
  ['download_failed', '下载', 'retryDownload'],
  ['translation_failed', '翻译', 'retryTranslation'],
] as const)('offers a retry at the failed Stage for %s', (status, name, kind) => {
  const job = makeJob('failed', status, 1);
  job.subtitleTrack = required(makeSourceVideo().subtitleTracks[0]);
  if (status === 'translation_failed') job.output.sourceSubtitlePath = 'source/en.srt';
  const view = detailedJob(job);
  expect(view.stages.find((stage) => stage.name === name)).toMatchObject({
    failure: { retryCommand: { kind, disabled: false, secondary: false } },
  });
});

it('replaces export progress with an export retry on failure', () => {
  const job = makeJob('export', 'exporting', 1);
  job.output.videoFilePath = 'video.mp4';
  expect(projectJobItem(job, true, undefined)).toMatchObject({
    stages: [{ state: 'done' }, { state: 'skipped' }, { name: '导出', mode: 'active' }],
  });
  job.status = 'export_failed';
  const failed = detailedJob(job);
  expect(failed.statusLabel).toBe('导出失败');
  expect(failed.commands).toContainEqual(expect.objectContaining({ kind: 'export', label: '重试导出' }));
});

it('shows download progress, transfer size, speed and remaining time in the download Stage', () => {
  const job = makeJob('video', 'downloading', 1);
  job.downloadProgress = {
    percent: 25,
    downloadedText: '1 MB',
    totalSizeText: '4 MB',
    speedText: '1 MB/s',
    etaText: '00:03',
  };
  const view = detailedJob(job);
  expect(view.stages[0]).toMatchObject({
    mode: 'active',
    name: '下载',
    value: 25,
    max: 100,
    fillFraction: 0.25,
    detail: '1 MB / 4 MB · 1 MB/s · 剩余 00:03',
  });
  job.downloadProgress.percent = null;
  const pending = detailedJob(job);
  expect(pending.stages[0]).toMatchObject({ value: null, fillFraction: null, fallbackValueText: '准备中…' });
});
