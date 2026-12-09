import { Button } from '@ui-sdk/react/button';
import { Progress, ProgressIndicator, ProgressTrack, ProgressValue } from '@ui-sdk/react/progress';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  Film,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { type ErrorNotice, errorNoticeForCode } from '../../../shared/apiErrors.js';
import type { Job } from '../../../shared/types.js';
import type { ExecutableJobCommand, JobCommandAvailability, OfferedJobCommands } from '../../appStore/index.js';
import {
  downloadStage,
  formatCount,
  formatJobSubtitleSummary,
  JOB_STATUS_LABEL,
  JOB_TONE,
  type StageView,
  translationStage,
} from './jobDisplay.js';
import { ButtonIcon } from '../ButtonIcon.js';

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

export function JobListItem(props: JobListItemProps) {
  return props.job.status === 'completed' ? <CompletedJobRow {...props} /> : <ActiveJobItem {...props} />;
}

function JobThumbnail({ job }: { job: Job }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = job.thumbnailUrl;
  return src && src !== failedSrc ? (
    <img className="job-thumb" src={src} alt="" loading="lazy" onError={() => setFailedSrc(src)} />
  ) : (
    <span className="job-thumb" data-empty="">
      <Film aria-hidden="true" />
    </span>
  );
}

function JobMeta({ job, children }: { job: Job; children?: ReactNode }) {
  return (
    <p className="job-meta">
      <span>{job.qualityLabel}</span>
      <span>{formatJobSubtitleSummary(job.subtitleTrack)}</span>
      {job.durationText && <span>{job.durationText}</span>}
      {children}
    </p>
  );
}

function StatusLabel({ job }: { job: Job }) {
  const tone = JOB_TONE[job.status];
  return (
    <span className="job-status" data-tone={tone}>
      {tone === 'done' && <CheckCircle2 aria-hidden="true" />}
      {tone === 'failed' && <XCircle aria-hidden="true" />}
      {JOB_STATUS_LABEL[job.status]}
    </span>
  );
}

function CommandNotice({ notice, onNavigateSettings }: { notice: ErrorNotice; onNavigateSettings: () => void }) {
  return (
    <div role="alert" className="job-alert">
      <p>
        <AlertTriangle aria-hidden="true" />
        <span>{notice.message}</span>
      </p>
      {notice.needsSettingsFix && (
        <Button onClick={onNavigateSettings}>
          前往设置
          <ArrowRight aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

type RetryProps = Pick<JobListItemProps, 'commands' | 'onRun'> & { onlyEnabled?: boolean };

function RetryDownloadButton({ commands, onRun, onlyEnabled }: RetryProps) {
  if (!commands.retryDownload || (onlyEnabled && commands.retryDownload.disabled)) return null;
  return (
    <Button disabled={commands.retryDownload.disabled} onClick={() => onRun('retryDownload')}>
      <ButtonIcon icon={RotateCcw} />
      重试下载
    </Button>
  );
}

function RetryTranslationButton({ commands, onRun, onlyEnabled }: RetryProps) {
  if (!commands.retryTranslation || (onlyEnabled && commands.retryTranslation.disabled)) return null;
  return (
    <Button disabled={commands.retryTranslation.disabled} onClick={() => onRun('retryTranslation')}>
      <ButtonIcon icon={RefreshCw} />
      仅重试翻译
    </Button>
  );
}

function OpenFolderButton({ commands, onRun }: Pick<JobListItemProps, 'commands' | 'onRun'>) {
  if (!commands.openVideoFolder) return null;
  return (
    <Button onClick={() => onRun('openVideoFolder')}>
      <ButtonIcon icon={FolderOpen} />
      打开所在文件夹
    </Button>
  );
}

function DeleteButton({ commands, onDelete }: Pick<JobListItemProps, 'commands' | 'onDelete'>) {
  if (!commands.delete) return null;
  return (
    <Button data-variant="ghost" onClick={onDelete}>
      <Trash2 aria-hidden="true" />
      删除
    </Button>
  );
}

function StageDetail({ children }: { children: string | null }) {
  return children ? (
    <p className="stage-detail">{children}</p>
  ) : (
    <p className="stage-detail" aria-hidden="true">
      {'\u00a0'}
    </p>
  );
}

function fillStyle(fraction: number | null): CSSProperties | undefined {
  if (fraction === null || !Number.isFinite(fraction)) return undefined;
  const style: CSSProperties & { '--bireel-fill': number } = { '--bireel-fill': Math.min(1, Math.max(0, fraction)) };
  return style;
}

function StageBar({ stage }: { stage: StageView }) {
  return (
    <span className="stage-bar" data-stage-state={stage.state} aria-hidden="true">
      <span />
    </span>
  );
}

function DownloadStage({ job, children }: { job: Job; children?: ReactNode }) {
  const stage = downloadStage(job);
  const progress = job.downloadProgress;
  if (stage.state === 'active') {
    const detail = [
      progress.downloadedText && progress.totalSizeText
        ? `${progress.downloadedText} / ${progress.totalSizeText}`
        : progress.totalSizeText,
      progress.speedText,
      progress.etaText && `剩余 ${progress.etaText}`,
    ].filter(Boolean);
    return (
      <li className="stage" data-stage-state="active">
        <Progress
          aria-label="下载进度"
          value={progress.percent}
          format={{ style: 'percent', maximumFractionDigits: 1 }}
        >
          <span className="stage-name">下载</span>
          {progress.percent === null ? <span className="stage-value">准备中…</span> : <ProgressValue />}
          <ProgressTrack style={fillStyle(progress.percent === null ? null : progress.percent / 100)}>
            <ProgressIndicator />
          </ProgressTrack>
        </Progress>
        <StageDetail>{detail.length > 0 ? detail.join(' · ') : null}</StageDetail>
      </li>
    );
  }
  return (
    <StaticStage name="下载" stage={stage}>
      {children}
    </StaticStage>
  );
}

function TranslationStage({ job, children }: { job: Job; children?: ReactNode }) {
  const stage = translationStage(job);
  const translation = job.translationProgress;
  if (stage.state === 'active') {
    const counting = translation?.phase === 'translating' && translation.totalCues > 0;
    return (
      <li className="stage" data-stage-state="active">
        <Progress
          aria-label="翻译进度"
          value={counting ? translation.completedCues : null}
          max={counting ? translation.totalCues : 100}
          format={{ style: 'percent' }}
        >
          <span className="stage-name">翻译</span>
          {counting ? <ProgressValue /> : <span className="stage-value">正在分析全文…</span>}
          <ProgressTrack style={fillStyle(counting ? translation.completedCues / translation.totalCues : null)}>
            <ProgressIndicator />
          </ProgressTrack>
        </Progress>
        <StageDetail>
          {counting ? `${formatCount(translation.completedCues)} / ${formatCount(translation.totalCues)} 条` : null}
        </StageDetail>
      </li>
    );
  }
  const partial =
    translation && stage.state !== 'done' && stage.state !== 'skipped'
      ? `已翻译 ${formatCount(translation.completedCues)} / ${formatCount(translation.totalCues)} 条`
      : null;
  return (
    <StaticStage name="翻译" stage={stage} detail={partial}>
      {children}
    </StaticStage>
  );
}

function StaticStage({
  name,
  stage,
  detail,
  children,
}: {
  name: string;
  stage: StageView;
  detail?: string | null;
  children?: ReactNode;
}) {
  return (
    <li className="stage" data-stage-state={stage.state}>
      <div className="stage-head">
        <span className="stage-name">{name}</span>
        <span className="stage-value">{stage.label}</span>
      </div>
      <StageBar stage={stage} />
      {(detail || !children) && <StageDetail>{detail ?? null}</StageDetail>}
      {children}
    </li>
  );
}

function FailureBlock({
  stageName,
  message,
  notice,
  retry,
  onNavigateSettings,
}: {
  stageName: string;
  message: string | null;
  notice: ErrorNotice | undefined;
  retry: ReactNode;
  onNavigateSettings: () => void;
}) {
  return (
    <div role="alert" className="job-alert" data-tone="failed">
      <p>
        <AlertTriangle aria-hidden="true" />
        <span>
          {!message?.startsWith(`${stageName}失败`) && (
            <strong>{message ? `${stageName}失败：` : `${stageName}失败`}</strong>
          )}
          {message}
        </span>
      </p>
      {notice && <p className="job-alert-note">{notice.message}</p>}
      <div className="job-actions">
        {retry}
        {notice?.needsSettingsFix && (
          <Button onClick={onNavigateSettings}>
            前往设置
            <ArrowRight aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}

function ActiveJobItem({ job, commands, commandError, onRun, onDelete, onNavigateSettings }: JobListItemProps) {
  const downloadFailed = job.status === 'download_failed';
  const translationFailed = job.status === 'translation_failed';
  const failedRetry = downloadFailed
    ? commands.retryDownload
    : translationFailed
      ? commands.retryTranslation
      : undefined;
  const notice = commandError ?? disabledNotice(failedRetry);
  const failure = (stageName: string, retry: ReactNode) => (
    <FailureBlock
      stageName={stageName}
      message={job.errorMessage}
      notice={notice}
      retry={retry}
      onNavigateSettings={onNavigateSettings}
    />
  );

  return (
    <article aria-label={`任务 ${job.title}`} className="job" data-tone={JOB_TONE[job.status]}>
      <JobThumbnail job={job} />
      <div className="job-body">
        <div className="job-head">
          <h3 dir="auto">{job.title}</h3>
          <StatusLabel job={job} />
        </div>
        <JobMeta job={job} />

        <ol className="pipeline" aria-label="任务阶段">
          <DownloadStage job={job}>
            {downloadFailed && failure('下载', <RetryDownloadButton commands={commands} onRun={onRun} />)}
          </DownloadStage>
          <TranslationStage job={job}>
            {translationFailed && failure('翻译', <RetryTranslationButton commands={commands} onRun={onRun} />)}
          </TranslationStage>
        </ol>

        {job.errorMessage && !downloadFailed && !translationFailed && (
          <div role="alert" className="job-alert" data-tone="failed">
            <p>
              <AlertTriangle aria-hidden="true" />
              <span>{job.errorMessage}</span>
            </p>
          </div>
        )}

        {notice && !downloadFailed && !translationFailed && (
          <CommandNotice notice={notice} onNavigateSettings={onNavigateSettings} />
        )}

        <div className="job-actions">
          {commands.cancel && (
            <Button onClick={() => onRun('cancel')}>
              <ButtonIcon icon={Ban} />
              取消
            </Button>
          )}
          {!downloadFailed && <RetryDownloadButton commands={commands} onRun={onRun} onlyEnabled />}
          {!translationFailed && <RetryTranslationButton commands={commands} onRun={onRun} onlyEnabled />}
          <OpenFolderButton commands={commands} onRun={onRun} />
          <DeleteButton commands={commands} onDelete={onDelete} />
        </div>
      </div>
    </article>
  );
}

function CompletedJobRow({ job, commands, commandError, onRun, onDelete, onNavigateSettings }: JobListItemProps) {
  const notice = commandError;
  const translation = job.translationProgress;
  return (
    <article aria-label={`任务 ${job.title}`} className="job" data-tone="done" data-compact="">
      <JobThumbnail job={job} />
      <div className="job-body">
        <div className="job-head">
          <h3 dir="auto" title={job.title}>
            {job.title}
          </h3>
          <StatusLabel job={job} />
        </div>
        <JobMeta job={job}>
          {translation && (
            <span>
              双语字幕 {formatCount(translation.completedCues)} / {formatCount(translation.totalCues)} 条
            </span>
          )}
        </JobMeta>
        {notice && <CommandNotice notice={notice} onNavigateSettings={onNavigateSettings} />}
      </div>
      <div className="job-actions">
        <OpenFolderButton commands={commands} onRun={onRun} />
        <RetryTranslationButton commands={commands} onRun={onRun} onlyEnabled />
        <DeleteButton commands={commands} onDelete={onDelete} />
      </div>
    </article>
  );
}
