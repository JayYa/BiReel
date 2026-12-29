import { type ErrorNotice, errorNoticeForYtDlpFailure } from '../../../shared/apiErrors.js';
import { isExportStatus, isInspectionStatus, previewJobCommands } from '../../../shared/jobLifecycle.js';
import type { Job, JobStatus, SubtitleTrack } from '../../../shared/types.js';
import type { ExecutableJobCommand } from '../../appStore/index.js';

type NonDeleteJobCommand = Exclude<ExecutableJobCommand, 'deleteRecord'>;
export type JobTone = 'failed' | 'active' | 'waiting' | 'done' | 'cancelled';
type StaticStageState = 'waiting' | 'done' | 'failed' | 'skipped' | 'cancelled';

interface CommandPresentation {
  readonly label: string;
  readonly disabled: boolean;
  readonly secondary: boolean;
  readonly iconOnly: boolean;
}
export interface ExecutableJobCommandView extends CommandPresentation {
  readonly kind: NonDeleteJobCommand;
}
interface DeleteCommandView extends CommandPresentation {
  readonly kind: 'delete';
  readonly confirm: boolean;
}
export type JobCommandView = ExecutableJobCommandView | DeleteCommandView;

export interface StageFailureView {
  readonly prefix: string | null;
  readonly message: string | null;
  readonly notice: ErrorNotice | null;
  readonly retryCommand: ExecutableJobCommandView | null;
}

export type JobStageView =
  | {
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
  | {
      readonly mode: 'static';
      readonly name: string;
      readonly state: StaticStageState;
      readonly label: string;
      readonly detail: string | null;
      readonly failure: StageFailureView | null;
    };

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

interface CompletedJobItemView extends BaseJobItemView {
  readonly layout: 'completed';
}

interface DetailedJobItemView extends BaseJobItemView {
  readonly layout: 'detailed';
  readonly stages: readonly JobStageView[];
  readonly errorMessage: string | null;
}

export type JobItemView =
  | {
      readonly layout: 'preview';
      readonly deleteCommand: DeleteCommandView | null;
      readonly layoutKey: string;
      readonly video: NonNullable<Job['sourceVideo']>;
      readonly initialQualityHeight: number | null;
      readonly initialSubtitleTrackId: string | null;
      readonly notice: ErrorNotice | null;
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

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued_inspection: '等待解析',
  inspecting: '解析中',
  inspection_failed: '解析失败',
  inspected: '已解析',
  queued_download: '排队下载中',
  downloading: '下载中',
  queued_translation: '等待翻译',
  translating: '翻译中',
  queued_export: '等待导出',
  exporting: '导出中',
  export_failed: '导出失败',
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
  queued_export: 'waiting',
  exporting: 'active',
  export_failed: 'failed',
  completed: 'done',
};

const COMMAND_LABEL: Record<JobCommandView['kind'], string> = {
  export: '烧录硬字幕',
  cancel: '取消',
  retryInspection: '重试解析',
  retryDownload: '重试下载',
  retryTranslation: '仅重试翻译',
  openVideoFolder: '打开文件夹',
  delete: '删除',
};

const COUNT_FORMAT = new Intl.NumberFormat('zh-CN');
export const formatCount = (value: number): string => COUNT_FORMAT.format(value);

const clampFraction = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.min(1, Math.max(0, v)));

function formatSubtitleSummary(track: SubtitleTrack | null): string {
  if (!track) return '无字幕';
  return track.isChinese ? '中文字幕' : '双语字幕';
}

const collect = (candidates: readonly (JobCommandView | null)[]): JobCommandView[] =>
  candidates.filter((c): c is JobCommandView => c !== null);

function buildMetaItems(job: Job): string[] {
  const items = [job.qualityLabel, formatSubtitleSummary(job.subtitleTrack)];
  if (job.durationText) items.push(job.durationText);
  return items;
}

function buildStageFailure(
  stageName: string,
  message: string | null,
  notice: ErrorNotice | null,
  retryCommand: ExecutableJobCommandView | null,
): StageFailureView {
  const prefix = message?.startsWith(`${stageName}失败`) ? null : message ? `${stageName}失败：` : `${stageName}失败`;
  return { prefix, message, notice, retryCommand };
}

function buildDownloadStage(job: Job, failure: StageFailureView | null): JobStageView {
  if (job.status === 'downloading') {
    const p = job.downloadProgress;
    const detail = [
      p.downloadedText && p.totalSizeText ? `${p.downloadedText} / ${p.totalSizeText}` : p.totalSizeText,
      p.speedText,
      p.etaText && `剩余 ${p.etaText}`,
    ].filter(Boolean);
    return {
      mode: 'active',
      name: '下载',
      ariaLabel: '下载进度',
      value: p.percent,
      max: 100,
      format: { style: 'percent', maximumFractionDigits: 1 },
      fallbackValueText: '准备中…',
      fillFraction: clampFraction(p.percent === null ? null : p.percent / 100),
      detail: detail.length > 0 ? detail.join(' · ') : null,
    };
  }
  const finished = job.translationProgress !== null || job.output.videoFilePath !== null;
  const [state, label]: [StaticStageState, string] =
    job.status === 'queued_download'
      ? ['waiting', '排队中']
      : job.status === 'download_failed'
        ? ['failed', '失败']
        : job.status === 'cancelled' && !finished
          ? ['cancelled', '已停止']
          : ['done', '完成'];
  return { mode: 'static', name: '下载', state, label, detail: null, failure };
}

function buildTranslationStage(job: Job, failure: StageFailureView | null): JobStageView {
  const track = job.subtitleTrack;
  const tp = job.translationProgress;
  if (track && !track.isChinese && job.status === 'translating') {
    const counting = tp?.phase === 'translating' && tp.totalCues > 0;
    return {
      mode: 'active',
      name: '翻译',
      ariaLabel: '翻译进度',
      value: counting ? tp.completedCues : null,
      max: counting ? tp.totalCues : 100,
      format: { style: 'percent' },
      fallbackValueText: '正在分析全文…',
      fillFraction: clampFraction(counting ? tp.completedCues / tp.totalCues : null),
      detail: counting ? `${formatCount(tp.completedCues)} / ${formatCount(tp.totalCues)} 条` : null,
    };
  }
  const [state, label]: [StaticStageState, string] = !track
    ? ['skipped', '不下载字幕']
    : track.isChinese
      ? ['skipped', '中文字幕，无需翻译']
      : job.status === 'queued_download' || job.status === 'downloading' || job.status === 'download_failed'
        ? ['waiting', '等下载完成']
        : job.status === 'queued_translation'
          ? ['waiting', '排队中']
          : job.status === 'translation_failed'
            ? ['failed', '失败']
            : job.status === 'cancelled'
              ? ['cancelled', '已停止']
              : ['done', '完成'];
  const detail =
    tp && state !== 'done' && state !== 'skipped'
      ? `已翻译 ${formatCount(tp.completedCues)} / ${formatCount(tp.totalCues)} 条`
      : null;
  return { mode: 'static', name: '翻译', state, label, detail, failure };
}

function exportStages(job: Job): JobStageView[] {
  if (job.status === 'queued_export' || job.status === 'export_failed') {
    const failed = job.status === 'export_failed';
    return [
      {
        mode: 'static',
        name: '导出',
        state: failed ? 'failed' : 'waiting',
        label: failed ? '失败' : '排队中',
        detail: null,
        failure: null,
      },
    ];
  }
  if (job.status !== 'exporting') return [];
  const p = job.exportProgress;
  const value = p?.percent ?? null;
  return [
    {
      mode: 'active',
      name: '导出',
      ariaLabel: '导出进度',
      value,
      max: 100,
      format: { style: 'percent', maximumFractionDigits: 1 },
      fallbackValueText: '准备中…',
      fillFraction: clampFraction(value === null ? null : value / 100),
      detail: [p?.speedText, p?.etaText && '剩余 ' + p.etaText].filter(Boolean).join(' · ') || null,
    },
  ];
}

export function projectJobItem(
  job: Job,
  translationConfigured: boolean,
  commandError: ErrorNotice | undefined,
): JobItemView {
  const inspection = isInspectionStatus(job.status);
  const offered = previewJobCommands(job, translationConfigured);
  function command(kind: NonDeleteJobCommand, onlyEnabled = false): ExecutableJobCommandView | null {
    const availability = offered[kind];
    if (!availability || (onlyEnabled && availability.disabled)) return null;
    const folder = kind === 'openVideoFolder';
    const completed = job.status === 'completed';
    return {
      kind,
      label: COMMAND_LABEL[kind],
      disabled: availability.disabled,
      secondary: completed ? !folder : folder,
      iconOnly: folder && !completed,
    };
  }
  const suffix = commandError ? ':error' : '';
  const preview = job.status === 'inspected' ? job.sourceVideo : null;
  const deleteCmd: DeleteCommandView | null = offered.delete
    ? {
        kind: 'delete',
        confirm: !inspection,
        secondary: !preview,
        iconOnly: !preview,
        label: COMMAND_LABEL.delete,
        disabled: offered.delete.disabled,
      }
    : null;
  if (preview) {
    const hasPreviousSelection = job.qualityHeight > 0;
    const initialQualityHeight =
      hasPreviousSelection && preview.qualities.some((quality) => quality.height === job.qualityHeight)
        ? job.qualityHeight
        : preview.defaultQualityHeight;
    const initialSubtitleTrackId = hasPreviousSelection
      ? job.subtitleTrack === null
        ? null
        : preview.subtitleTracks.some((track) => track.id === job.subtitleTrack?.id)
          ? job.subtitleTrack.id
          : preview.defaultSubtitleTrackId
      : preview.defaultSubtitleTrackId;
    return {
      layout: 'preview',
      deleteCommand: deleteCmd?.disabled ? null : deleteCmd,
      layoutKey: 'preview' + suffix,
      video: preview,
      initialQualityHeight,
      initialSubtitleTrackId,
      notice: commandError ?? null,
    };
  }
  if (inspection) {
    const commands = collect([command('cancel'), command('retryInspection'), deleteCmd]);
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
  };
  const exportCommand = command('export');
  if (job.status === 'completed') {
    const exported = Boolean(job.output.exportVideoPath);
    const label = job.subtitleTrack
      ? exported
        ? '重新烧录'
        : COMMAND_LABEL.export
      : exported
        ? '重新导出'
        : '导出视频';
    return {
      layout: 'completed',
      layoutKey: 'completed' + suffix,
      ...base,
      statusLabel: exported ? '已导出' : JOB_STATUS_LABEL.completed,
      metaItems: buildMetaItems(job),
      notice: commandError ?? null,
      commands: collect([
        command('openVideoFolder'),
        exportCommand && { ...exportCommand, label },
        command('retryTranslation', true),
        deleteCmd,
      ]),
    };
  }
  const folder = command('openVideoFolder');
  const downloadFailed = job.status === 'download_failed';
  const translationFailed = job.status === 'translation_failed';
  const failedRetry = downloadFailed ? offered.retryDownload : translationFailed ? offered.retryTranslation : undefined;
  const notice = commandError ?? (failedRetry?.disabled ? failedRetry.notice : null);
  const stages = [
    buildDownloadStage(
      job,
      downloadFailed ? buildStageFailure('下载', job.errorMessage, notice, command('retryDownload')) : null,
    ),
    buildTranslationStage(
      job,
      translationFailed ? buildStageFailure('翻译', job.errorMessage, notice, command('retryTranslation')) : null,
    ),
    ...exportStages(job),
  ];
  const baseLayoutKey = isExportStatus(job.status)
    ? job.status + suffix
    : (downloadFailed || translationFailed ? 'detailed:failed' : 'detailed') + suffix;
  return {
    layout: 'detailed',
    layoutKey: [baseLayoutKey, ...stages.map((stage) => Boolean(stage.detail))].join(':'),
    ...base,
    statusLabel: JOB_STATUS_LABEL[job.status],
    metaItems: buildMetaItems(job),
    stages,
    errorMessage: !downloadFailed && !translationFailed ? job.errorMessage : null,
    notice: !downloadFailed && !translationFailed ? notice : null,
    commands: collect([
      command('cancel'),
      exportCommand && { ...exportCommand, label: job.subtitleTrack ? '重试烧录' : '重试导出' },
      downloadFailed ? null : command('retryDownload', true),
      translationFailed ? null : command('retryTranslation', true),
      folder,
      deleteCmd,
    ]),
  };
}
