import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  FolderOpen,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  cancelTransition,
  deleteTransition,
  type JobCheck,
  openVideoFolderTransition,
  retryDownloadTransition,
  retryTranslationTransition,
} from '../../../shared/jobLifecycle.js';
import type { Job } from '../../../shared/types.js';
import { formatJobSubtitleSummary, JOB_STATUS_META } from './jobDisplay.js';

function blockedOnlyByMissingKey(check: JobCheck): boolean {
  return check.ok || check.code === 'MISSING_DEEPSEEK_API_KEY';
}

function blockedMessage(shown: boolean, check: JobCheck): string | undefined {
  return shown && !check.ok ? check.message : undefined;
}

export interface JobListItemProps {
  job: Job;
  busyAction: string | undefined;
  actionError: string | undefined;
  onCancel?: () => void;
  onRetryDownload?: () => void;
  onRetryTranslation?: () => void;
  onOpenFolder?: () => void;
  onDelete?: () => void;
  onNavigateSettings: () => void;
  translationConfigured: boolean;
}

export function JobListItem({
  job,
  busyAction,
  actionError,
  onCancel,
  onRetryDownload,
  onRetryTranslation,
  onOpenFolder,
  onDelete,
  onNavigateSettings,
  translationConfigured,
}: JobListItemProps) {
  const statusMeta = JOB_STATUS_META[job.status];
  const percent = job.downloadProgress.percent;
  const showProgressBar = job.status === 'downloading';
  const showCancel = cancelTransition(job).ok && Boolean(onCancel);
  const facts = { translationConfigured };
  const retryDownload = retryDownloadTransition(
    job,
    { ...facts, downloadDir: { ok: true, path: '' } },
    () => job.output,
  );
  const showRetryDownload = Boolean(onRetryDownload) && blockedOnlyByMissingKey(retryDownload);
  const retryTranslation = retryTranslationTransition(job, { ...facts, sourceSubtitleOnDisk: true });
  const showRetryTranslation = Boolean(onRetryTranslation) && blockedOnlyByMissingKey(retryTranslation);
  const notice =
    actionError ??
    blockedMessage(showRetryDownload, retryDownload) ??
    blockedMessage(showRetryTranslation, retryTranslation);
  const showOpenFolder = openVideoFolderTransition(job, { videoFolderOnDisk: true }).ok && Boolean(onOpenFolder);
  const showDelete = deleteTransition(job).ok && Boolean(onDelete);

  return (
    <article key={job.id} className="job-item" aria-label={`任务 ${job.title}`}>
      <div className="job-item-header">
        <div className="job-item-info">
          <div className="job-item-title-row">
            <h3 className="job-item-title">{job.title}</h3>
            <span className={`pill ${statusMeta.pillClass}`}>
              {(job.status === 'downloading' || job.status === 'translating') && (
                <Loader2 size={12} className="spin" />
              )}
              {job.status === 'completed' && <CheckCircle2 size={12} />}
              {(job.status === 'download_failed' || job.status === 'translation_failed') && (
                <XCircle size={12} />
              )}
              {statusMeta.label}
            </span>
          </div>
          <div className="job-item-meta">
            <span className="mono">{job.videoId}</span>
            <span>{job.qualityLabel}</span>
            <span>{formatJobSubtitleSummary(job.subtitleTrack)}</span>
            {job.durationText && <span>{job.durationText}</span>}
          </div>
        </div>

        <div className="job-item-actions">
          {showCancel && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={Boolean(busyAction)}
              onClick={onCancel}
            >
              {busyAction === 'cancel' ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <Ban size={13} />
              )}
              取消
            </button>
          )}
          {showRetryDownload && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={Boolean(busyAction) || !retryDownload.ok}
              onClick={onRetryDownload}
            >
              {busyAction === 'retry-download' ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <RotateCcw size={13} />
              )}
              重试下载
            </button>
          )}
          {showRetryTranslation && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={Boolean(busyAction) || !retryTranslation.ok}
              onClick={onRetryTranslation}
            >
              {busyAction === 'retry-translation' ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <RefreshCw size={13} />
              )}
              仅重试翻译
            </button>
          )}
          {showOpenFolder && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={Boolean(busyAction)}
              onClick={onOpenFolder}
            >
              <FolderOpen size={13} />
              打开所在文件夹
            </button>
          )}
          {showDelete && (
            <button
              type="button"
              className="btn btn-ghost btn-danger-text btn-xs"
              disabled={Boolean(busyAction)}
              onClick={onDelete}
            >
              <Trash2 size={13} />
              删除
            </button>
          )}
        </div>
      </div>

      {showProgressBar && (
        <div className="job-progress-block">
          <div className="job-progress-stats">
            <span>
              下载进度：{percent !== null ? `${percent.toFixed(1)}%` : '准备中…'}
            </span>
            <span className="job-progress-metrics">
              {job.downloadProgress.speedText && (
                <span className="mono">{job.downloadProgress.speedText}</span>
              )}
              {job.downloadProgress.totalSizeText && (
                <span className="mono">{job.downloadProgress.totalSizeText}</span>
              )}
              {job.downloadProgress.etaText && (
                <span className="mono">剩余 {job.downloadProgress.etaText}</span>
              )}
            </span>
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-label="下载进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent !== null ? Math.round(percent) : 0}
          >
            <div
              className="progress-fill"
              style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }}
            />
          </div>
        </div>
      )}

      {job.status === 'queued_download' && (
        <div className="job-stage-note">排队等待中，前序视频下载完成后自动开始…</div>
      )}

      {job.status === 'queued_translation' && (
        <div className="job-stage-note">
          视频与原文字幕已落盘，等待进入双语字幕翻译队列…
        </div>
      )}

      {job.status === 'translating' && job.translationProgress && (
        <div className="job-progress-block">
          <div className="job-progress-stats">
            <span>
              翻译进度：{job.translationProgress.completedCues} /{' '}
              {job.translationProgress.totalCues} 条
            </span>
            <span className="job-progress-metrics">
              <span className="mono">
                {job.translationProgress.totalCues > 0
                  ? `${Math.min(
                      100,
                      Math.round(
                        (job.translationProgress.completedCues /
                          job.translationProgress.totalCues) *
                          100,
                      ),
                    )}%`
                  : '准备中…'}
              </span>
            </span>
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-label="翻译进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={
              job.translationProgress.totalCues > 0
                ? Math.min(
                    100,
                    Math.round(
                      (job.translationProgress.completedCues /
                        job.translationProgress.totalCues) *
                        100,
                    ),
                  )
                : 0
            }
          >
            <div
              className="progress-fill progress-fill-translation"
              style={{
                width: `${
                  job.translationProgress.totalCues > 0
                    ? Math.min(
                        100,
                        Math.max(
                          0,
                          (job.translationProgress.completedCues /
                            job.translationProgress.totalCues) *
                            100,
                        ),
                      )
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {job.status !== 'translating' && job.translationProgress && (
        <div className="job-stage-note">
          {job.status === 'completed'
            ? `双语字幕已生成（.ass）：共翻译 ${job.translationProgress.completedCues} / ${job.translationProgress.totalCues} 条`
            : `翻译进度：${job.translationProgress.completedCues} / ${job.translationProgress.totalCues} 条`}
        </div>
      )}

      {job.errorMessage && (
        <div className="job-error-box" role="alert">
          <AlertTriangle size={14} className="job-error-icon" />
          <span>{job.errorMessage}</span>
        </div>
      )}

      {notice && (
        <div className="job-error-box job-error-box-with-action" role="alert">
          <div className="job-error-box-main">
            <AlertTriangle size={14} className="job-error-icon" />
            <span>{notice}</span>
          </div>
          {notice.includes('设置') && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={onNavigateSettings}
            >
              前往设置
              <ArrowRight size={13} />
            </button>
          )}
        </div>
      )}
    </article>
  );
}
