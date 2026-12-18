import { type ErrorNotice, errorNoticeForYtDlpFailure, errorNoticeForCode } from '../../../shared/apiErrors.js';
import {
  isInspectionStatus,
  cancelInspectionTransition,
  cancelTransition,
  deleteTransition,
  type JobCheck,
  openVideoFolderTransition,
  optimisticClientFacts,
  retryInspectionTransition,
  retryDownloadTransition,
  retryTranslationTransition,
} from '../../../shared/jobLifecycle.js';
import type { Job, JobStatus, SubtitleTrack } from '../../../shared/types.js';
import type { ExecutableJobCommand } from '../../appStore/index.js';

type NonDeleteJobCommand = Exclude<ExecutableJobCommand, 'deleteRecord'>;
type JobCommand = NonDeleteJobCommand | 'delete';

type JobCommandAvailability = { disabled: false } | { disabled: true; notice: ErrorNotice };

type OfferedJobCommands = Partial<Record<JobCommand, JobCommandAvailability>>;

const ENABLED: JobCommandAvailability = { disabled: false };

function offeredUnlessBlockedByMoreThanMissingKey(check: JobCheck): JobCommandAvailability | undefined {
  if (check.ok) return ENABLED;
  if (check.code === 'MISSING_DEEPSEEK_API_KEY') {
    return { disabled: true, notice: errorNoticeForCode(check.code, check.message) };
  }
  return undefined;
}

function offeredJobCommands(job: Job, translationConfigured: boolean): OfferedJobCommands {
  const { facts, resolveLayout } = optimisticClientFacts(job, translationConfigured);
  const offered: OfferedJobCommands = {};
  if (deleteTransition(job, facts).ok) offered.delete = ENABLED;
  if (isInspectionStatus(job.status)) {
    if (cancelInspectionTransition(job).ok) offered.cancel = ENABLED;
    if (retryInspectionTransition(job).ok) offered.retryInspection = ENABLED;
    return offered;
  }
  if (cancelTransition(job).ok) offered.cancel = ENABLED;
  const retryDownload = offeredUnlessBlockedByMoreThanMissingKey(retryDownloadTransition(job, facts, resolveLayout));
  if (retryDownload) offered.retryDownload = retryDownload;
  const retryTranslation = offeredUnlessBlockedByMoreThanMissingKey(retryTranslationTransition(job, facts));
  if (retryTranslation) offered.retryTranslation = retryTranslation;
  if (openVideoFolderTransition(job, facts).ok) offered.openVideoFolder = ENABLED;
  return offered;
}

type JobTone = 'failed' | 'active' | 'waiting' | 'done' | 'cancelled';
type StaticStageState = 'waiting' | 'done' | 'failed' | 'skipped' | 'cancelled';

export interface ExecutableJobCommandView {
  readonly kind: NonDeleteJobCommand;
  readonly label: string;
  readonly disabled: boolean;
}

export type JobCommandView =
  | ExecutableJobCommandView
  | {
      readonly kind: 'delete';
      readonly confirm: boolean;
      readonly label: string;
      readonly disabled: boolean;
    };

export interface StageFailureView {
  readonly prefix: string | null;
  readonly message: string | null;
  readonly notice: ErrorNotice | null;
  readonly retryCommand: ExecutableJobCommandView | null;
}

interface ActiveStageView {
  readonly mode: 'active';
  readonly name: string;
  readonly ariaLabel: string;
  readonly value: number | null;
  readonly max: number;
  readonly format: Intl.NumberFormatOptions;
  readonly fallbackValueText: string;
  readonly fillFraction: number | null;
  readonly detail: string | null;
}

interface StaticStageView {
  readonly mode: 'static';
  readonly name: string;
  readonly state: StaticStageState;
  readonly label: string;
  readonly detail: string | null;
  readonly failure: StageFailureView | null;
}

export type JobStageView = ActiveStageView | StaticStageView;

interface BaseJobItemView {
  readonly layoutKey: string;
  readonly title: string;
  readonly thumbnailUrl: string | null;
  readonly tone: JobTone;
  readonly statusLabel: string;
  readonly metaItems: readonly string[];
  readonly notice: ErrorNotice | null;
  readonly commands: readonly JobCommandView[];
}

export interface CompletedJobItemView extends BaseJobItemView {
  readonly layout: 'completed';
}

export interface DetailedJobItemView extends BaseJobItemView {
  readonly layout: 'detailed';
  readonly stages: readonly [JobStageView, JobStageView];
  readonly errorMessage: string | null;
}

export type JobItemView =
  | {
      readonly layout: 'preview';
      readonly layoutKey: string;
      readonly video: NonNullable<Job['sourceVideo']>;
      readonly notice: ErrorNotice | null;
      readonly commands: readonly JobCommandView[];
    }
  | CompletedJobItemView
  | DetailedJobItemView
  | {
      readonly layout: 'inspection';
      readonly layoutKey: string;
      readonly title: string;
      readonly tone: JobTone;
      readonly statusLabel: string;
      readonly commands: readonly JobCommandView[];
      readonly notice: ErrorNotice | null;
      readonly failure: ErrorNotice | null;
      readonly errorMessage: string | null;
    };

const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued_inspection: '等待解析',
  inspecting: '解析中',
  inspection_failed: '解析失败',
  inspected: '已解析',
  queued_download: '排队下载中',
  downloading: '下载中',
  queued_translation: '等待翻译',
  translating: '翻译中',
  completed: '已完成',
  download_failed: '下载失败',
  translation_failed: '翻译失败',
  cancelled: '已取消',
};

const JOB_TONE: Record<JobStatus, JobTone> = {
  download_failed: 'failed',
  translation_failed: 'failed',
  downloading: 'active',
  translating: 'active',
  queued_inspection: 'waiting',
  inspecting: 'active',
  inspection_failed: 'failed',
  inspected: 'waiting',
  queued_download: 'waiting',
  queued_translation: 'waiting',
  cancelled: 'cancelled',
  completed: 'done',
};

const TONE_ORDER: Record<JobTone, number> = { failed: 0, active: 1, waiting: 2, cancelled: 3, done: 4 };

const COUNT_FORMAT = new Intl.NumberFormat('zh-CN');

const COMMAND_LABEL: Record<JobCommandView['kind'], string> = {
  cancel: '取消',
  retryInspection: '重试解析',
  retryDownload: '重试下载',
  retryTranslation: '仅重试翻译',
  openVideoFolder: '打开所在文件夹',
  delete: '删除',
};

export function formatCount(value: number): string {
  return COUNT_FORMAT.format(value);
}

export function sortJobsForAttention(jobs: readonly Job[]): Job[] {
  return jobs
    .map((job, index) => ({ job, index }))
    .sort((a, b) => {
      const left = isInspectionStatus(a.job.status),
        right = isInspectionStatus(b.job.status);
      if (left || right) return left && right ? b.job.createdAt.localeCompare(a.job.createdAt) : left ? -1 : 1;
      return TONE_ORDER[JOB_TONE[a.job.status]] - TONE_ORDER[JOB_TONE[b.job.status]] || a.index - b.index;
    })
    .map(({ job }) => job);
}

function formatJobSubtitleSummary(track: SubtitleTrack | null): string {
  if (!track) {
    return '不下载字幕';
  }
  const originTag = track.origin === 'manual' ? '人工' : '自动';
  if (track.isChinese) {
    return `中文字幕（${originTag} · ${track.languageCode}）`;
  }
  return `双语翻译（${originTag} · ${track.languageCode}）`;
}

function clampFraction(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

function executableCommandFrom(
  kind: NonDeleteJobCommand,
  availability: JobCommandAvailability | undefined,
  onlyEnabled = false,
): ExecutableJobCommandView | null {
  if (!availability || (onlyEnabled && availability.disabled)) return null;
  return { kind, label: COMMAND_LABEL[kind], disabled: availability.disabled };
}

function deleteCommandFrom(confirm: boolean, availability: JobCommandAvailability | undefined): JobCommandView | null {
  if (!availability) return null;
  return { kind: 'delete', confirm, label: COMMAND_LABEL.delete, disabled: availability.disabled };
}

function collectCommands(candidates: readonly (JobCommandView | null)[]): JobCommandView[] {
  const commands: JobCommandView[] = [];
  for (const candidate of candidates) {
    if (candidate) commands.push(candidate);
  }
  return commands;
}

function buildMetaItems(job: Job, includeCompletedCues: boolean): string[] {
  const items = [job.qualityLabel, formatJobSubtitleSummary(job.subtitleTrack)];
  if (job.durationText) {
    items.push(job.durationText);
  }
  if (includeCompletedCues && job.translationProgress) {
    items.push(
      `双语字幕 ${formatCount(job.translationProgress.completedCues)} / ${formatCount(job.translationProgress.totalCues)} 条`,
    );
  }
  return items;
}

function buildStageFailure(
  stageName: string,
  message: string | null,
  notice: ErrorNotice | null,
  retryCommand: ExecutableJobCommandView | null,
): StageFailureView {
  const hasPrefix = message?.startsWith(`${stageName}失败`) ?? false;
  const prefix = hasPrefix ? null : message ? `${stageName}失败：` : `${stageName}失败`;
  return { prefix, message, notice, retryCommand };
}

function downloadFinished(job: Job): boolean {
  return job.translationProgress !== null || job.output.videoFilePath !== null;
}

function buildDownloadStage(job: Job, failure: StageFailureView | null): JobStageView {
  if (job.status === 'downloading') {
    const progress = job.downloadProgress;
    const detail = [
      progress.downloadedText && progress.totalSizeText
        ? `${progress.downloadedText} / ${progress.totalSizeText}`
        : progress.totalSizeText,
      progress.speedText,
      progress.etaText && `剩余 ${progress.etaText}`,
    ].filter(Boolean);
    return {
      mode: 'active',
      name: '下载',
      ariaLabel: '下载进度',
      value: progress.percent,
      max: 100,
      format: { style: 'percent', maximumFractionDigits: 1 },
      fallbackValueText: '准备中…',
      fillFraction: clampFraction(progress.percent === null ? null : progress.percent / 100),
      detail: detail.length > 0 ? detail.join(' · ') : null,
    };
  }
  const { state, label } = staticDownloadState(job);
  return {
    mode: 'static',
    name: '下载',
    state,
    label,
    detail: null,
    failure,
  };
}

function staticDownloadState(job: Job): { state: StaticStageState; label: string } {
  switch (job.status) {
    case 'queued_download':
      return { state: 'waiting', label: '排队中' };
    case 'download_failed':
      return { state: 'failed', label: '失败' };
    case 'cancelled':
      return downloadFinished(job) ? { state: 'done', label: '完成' } : { state: 'cancelled', label: '已停止' };
    default:
      return { state: 'done', label: '完成' };
  }
}

function buildTranslationStage(job: Job, failure: StageFailureView | null): JobStageView {
  const track = job.subtitleTrack;
  const translation = job.translationProgress;
  if (track && !track.isChinese && job.status === 'translating') {
    const counting = translation?.phase === 'translating' && translation.totalCues > 0;
    return {
      mode: 'active',
      name: '翻译',
      ariaLabel: '翻译进度',
      value: counting ? translation.completedCues : null,
      max: counting ? translation.totalCues : 100,
      format: { style: 'percent' },
      fallbackValueText: '正在分析全文…',
      fillFraction: clampFraction(counting ? translation.completedCues / translation.totalCues : null),
      detail: counting ? `${formatCount(translation.completedCues)} / ${formatCount(translation.totalCues)} 条` : null,
    };
  }
  const { state, label } = staticTranslationState(job);
  const detail =
    translation && state !== 'done' && state !== 'skipped'
      ? `已翻译 ${formatCount(translation.completedCues)} / ${formatCount(translation.totalCues)} 条`
      : null;
  return {
    mode: 'static',
    name: '翻译',
    state,
    label,
    detail,
    failure,
  };
}

function staticTranslationState(job: Job): { state: StaticStageState; label: string } {
  const track = job.subtitleTrack;
  if (!track) {
    return { state: 'skipped', label: '不下载字幕' };
  }
  if (track.isChinese) {
    return { state: 'skipped', label: '中文字幕，无需翻译' };
  }
  switch (job.status) {
    case 'queued_download':
    case 'downloading':
    case 'download_failed':
      return { state: 'waiting', label: '等下载完成' };
    case 'queued_translation':
      return { state: 'waiting', label: '排队中' };
    case 'translation_failed':
      return { state: 'failed', label: '失败' };
    case 'cancelled':
      return { state: 'cancelled', label: '已停止' };
    default:
      return { state: 'done', label: '完成' };
  }
}

export function projectJobItem(
  job: Job,
  translationConfigured: boolean,
  commandError: ErrorNotice | undefined,
): JobItemView {
  const inspection = isInspectionStatus(job.status);
  const offeredCommands = offeredJobCommands(job, translationConfigured);
  const deleteCommand = deleteCommandFrom(!inspection, offeredCommands.delete);
  const suffix = commandError ? ':error' : '';
  if (inspection) {
    const commands = collectCommands([
      executableCommandFrom('cancel', offeredCommands.cancel),
      executableCommandFrom('retryInspection', offeredCommands.retryInspection),
      deleteCommand,
    ]);
    if (job.status === 'inspected' && job.sourceVideo)
      return {
        layout: 'preview',
        layoutKey: 'preview' + suffix,
        video: job.sourceVideo,
        commands,
        notice: commandError ?? null,
      };
    return {
      layout: 'inspection',
      layoutKey: (job.status === 'inspection_failed' ? 'inspecting:failed' : 'inspecting') + suffix,
      title: job.videoId,
      tone: JOB_TONE[job.status],
      statusLabel: JOB_STATUS_LABEL[job.status],
      commands,
      notice: commandError ?? null,
      failure: job.inspectionFailure ? errorNoticeForYtDlpFailure(job.inspectionFailure) : null,
      errorMessage:
        job.status === 'inspected' && !job.sourceVideo ? '解析结果缺失，请删除后重新解析。' : job.errorMessage,
    };
  }
  const base = {
    title: job.title,
    thumbnailUrl: job.thumbnailUrl,
    tone: JOB_TONE[job.status],
    statusLabel: JOB_STATUS_LABEL[job.status],
  };

  if (job.status === 'completed') {
    return {
      layout: 'completed',
      layoutKey: 'completed' + suffix,
      ...base,
      metaItems: buildMetaItems(job, true),
      notice: commandError ?? null,
      commands: collectCommands([
        executableCommandFrom('openVideoFolder', offeredCommands.openVideoFolder),
        executableCommandFrom('retryTranslation', offeredCommands.retryTranslation, true),
        deleteCommand,
      ]),
    };
  }

  const downloadFailed = job.status === 'download_failed';
  const translationFailed = job.status === 'translation_failed';
  const failedRetry = downloadFailed
    ? offeredCommands.retryDownload
    : translationFailed
      ? offeredCommands.retryTranslation
      : undefined;
  const notice = commandError ?? (failedRetry?.disabled ? failedRetry.notice : null);
  const downloadFailure = downloadFailed
    ? buildStageFailure(
        '下载',
        job.errorMessage,
        notice,
        executableCommandFrom('retryDownload', offeredCommands.retryDownload),
      )
    : null;
  const translationFailure = translationFailed
    ? buildStageFailure(
        '翻译',
        job.errorMessage,
        notice,
        executableCommandFrom('retryTranslation', offeredCommands.retryTranslation),
      )
    : null;

  return {
    layout: 'detailed',
    layoutKey: (downloadFailed || translationFailed ? 'detailed:failed' : 'detailed') + suffix,
    ...base,
    metaItems: buildMetaItems(job, false),
    stages: [buildDownloadStage(job, downloadFailure), buildTranslationStage(job, translationFailure)],
    errorMessage: !downloadFailed && !translationFailed ? job.errorMessage : null,
    notice: !downloadFailed && !translationFailed ? notice : null,
    commands: collectCommands([
      executableCommandFrom('cancel', offeredCommands.cancel),
      downloadFailed ? null : executableCommandFrom('retryDownload', offeredCommands.retryDownload, true),
      translationFailed ? null : executableCommandFrom('retryTranslation', offeredCommands.retryTranslation, true),
      executableCommandFrom('openVideoFolder', offeredCommands.openVideoFolder),
      deleteCommand,
    ]),
  };
}
