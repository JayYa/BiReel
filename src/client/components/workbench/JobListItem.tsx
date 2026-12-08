import { Button } from '@ui-sdk/react/button';
import { Progress, ProgressIndicator, ProgressLabel, ProgressTrack, ProgressValue } from '@ui-sdk/react/progress';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { type ErrorNotice, errorNoticeForCode } from '../../../shared/apiErrors.js';
import type { Job } from '../../../shared/types.js';
import type { ExecutableJobCommand, JobCommandAvailability, OfferedJobCommands } from '../../appStore/index.js';
import { formatJobSubtitleSummary, JOB_STATUS_LABEL } from './jobDisplay.js';

function disabledNotice(availability: JobCommandAvailability | undefined): ErrorNotice | undefined {
  return availability?.disabled ? errorNoticeForCode(availability.reason.code, availability.reason.message) : undefined;
}

export interface JobListItemProps {
  job: Job;
  commands: OfferedJobCommands;
  commandError: ErrorNotice | undefined;
  onRun: (command: ExecutableJobCommand) => Promise<void>;
  onDelete: () => void;
  onNavigateSettings: () => void;
}

export function JobListItem({ job, commands, commandError, onRun, onDelete, onNavigateSettings }: JobListItemProps) {
  const notice = commandError ?? disabledNotice(commands.retryDownload) ?? disabledNotice(commands.retryTranslation);
  const translation = job.translationProgress;

  return (
    <article aria-label={`任务 ${job.title}`}>
      <div className="job-head">
        <h3>{job.title}</h3>
        <span>
          {job.status === 'completed' && <CheckCircle2 aria-hidden="true" />}
          {(job.status === 'download_failed' || job.status === 'translation_failed') && <XCircle aria-hidden="true" />}
          {JOB_STATUS_LABEL[job.status]}
        </span>
      </div>
      <div className="row">
        <span>{job.videoId}</span> <span>{job.qualityLabel}</span>{' '}
        <span>{formatJobSubtitleSummary(job.subtitleTrack)}</span>
        {job.durationText && <span> {job.durationText}</span>}
      </div>

      <div className="row">
        {commands.cancel && (
          <Button onClick={() => onRun('cancel')}>
            <Ban aria-hidden="true" />
            取消
          </Button>
        )}
        {commands.retryDownload && (
          <Button disabled={commands.retryDownload.disabled} onClick={() => onRun('retryDownload')}>
            <RotateCcw aria-hidden="true" />
            重试下载
          </Button>
        )}
        {commands.retryTranslation && (
          <Button disabled={commands.retryTranslation.disabled} onClick={() => onRun('retryTranslation')}>
            <RefreshCw aria-hidden="true" />
            仅重试翻译
          </Button>
        )}
        {commands.openVideoFolder && (
          <Button onClick={() => onRun('openVideoFolder')}>
            <FolderOpen aria-hidden="true" />
            打开所在文件夹
          </Button>
        )}
        {commands.delete && (
          <Button onClick={onDelete}>
            <Trash2 aria-hidden="true" />
            删除
          </Button>
        )}
      </div>

      {job.status === 'downloading' && (
        <div>
          <Progress value={job.downloadProgress.percent} format={{ style: 'percent', maximumFractionDigits: 1 }}>
            <ProgressLabel>下载进度</ProgressLabel>
            <ProgressValue />
            <ProgressTrack>
              <ProgressIndicator />
            </ProgressTrack>
          </Progress>
          {job.downloadProgress.percent === null && <span>准备中…</span>}
          {job.downloadProgress.speedText && <span> {job.downloadProgress.speedText}</span>}
          {job.downloadProgress.totalSizeText && <span> {job.downloadProgress.totalSizeText}</span>}
          {job.downloadProgress.etaText && <span> 剩余 {job.downloadProgress.etaText}</span>}
        </div>
      )}

      {job.status === 'queued_download' && <p>排队等待中，前序视频下载完成后自动开始…</p>}

      {job.status === 'queued_translation' && <p>视频与原文字幕已落盘，等待进入双语字幕翻译队列…</p>}

      {job.status === 'translating' && translation?.phase === 'preAnalyzing' && <p>正在分析全文…</p>}

      {job.status === 'translating' && translation?.phase === 'translating' && (
        <div>
          <Progress
            value={translation.totalCues > 0 ? translation.completedCues : null}
            max={translation.totalCues > 0 ? translation.totalCues : 100}
            format={{ style: 'percent' }}
          >
            <ProgressLabel>翻译进度</ProgressLabel>
            <ProgressValue />
            <ProgressTrack>
              <ProgressIndicator />
            </ProgressTrack>
          </Progress>
          <span>
            {translation.completedCues} / {translation.totalCues} 条
          </span>
        </div>
      )}

      {job.status !== 'translating' && translation && (
        <p>
          {job.status === 'completed'
            ? `双语字幕已生成（.ass）：共翻译 ${translation.completedCues} / ${translation.totalCues} 条`
            : `翻译进度：${translation.completedCues} / ${translation.totalCues} 条`}
        </p>
      )}

      {job.errorMessage && (
        <div role="alert">
          <AlertTriangle aria-hidden="true" />
          <span>{job.errorMessage}</span>
        </div>
      )}

      {notice && (
        <div role="alert">
          <AlertTriangle aria-hidden="true" />
          <span>{notice.message}</span>
          {notice.needsSettingsFix && (
            <Button onClick={onNavigateSettings}>
              前往设置
              <ArrowRight aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
