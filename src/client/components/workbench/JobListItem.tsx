import { VideoPreviewCard } from './VideoPreviewCard.js';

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
import { type CSSProperties, useState } from 'react';
import { CommandNotice } from './CommandNotice.js';
import { useAppStore } from '../../appStore/index.js';
import { ButtonIcon } from '../ButtonIcon.js';
import type { JobItemView, JobCommandView, JobStageView, StageFailureView, JobTone } from './jobDisplay.js';
import { jobElementId } from './locateJob.js';
import { useStateTransitionMotion } from './motion.js';

export interface JobListItemProps {
  jobId: string;
  view: JobItemView;
  onDelete: () => void;
  onNavigateSettings: () => void;
}

type RunCommand = (command: JobCommandView) => void | Promise<void>;

export function JobListItem({ jobId, view, onDelete, onNavigateSettings }: JobListItemProps) {
  const store = useAppStore();
  const onRun: RunCommand = (command) => {
    if (command.kind !== 'delete') return store.runJobCommand(jobId, command.kind);
    return command.confirm ? onDelete() : store.runJobCommand(jobId, 'deleteRecord');
  };
  if (view.layout === 'preview')
    return (
      <VideoPreviewCard
        jobId={jobId}
        video={view.video}
        initialQualityHeight={view.initialQualityHeight}
        initialSubtitleTrackId={view.initialSubtitleTrackId}
        deleteButton={view.deleteCommand && <JobCommandButton command={view.deleteCommand} onRun={onRun} />}
        commandError={view.notice}
        onNavigateSettings={onNavigateSettings}
      />
    );
  if (view.layout === 'inspection') {
    const { tone } = view;
    return (
      <article id={jobElementId(jobId)} tabIndex={-1} aria-label={view.title} className="job" data-tone={tone}>
        <JobThumbnail src={null} />
        <div className="job-body">
          <div className="job-head">
            <h3>{view.title}</h3>
            <StatusLabel tone={tone} label={view.statusLabel} />
          </div>
          {view.failure ? (
            <CommandNotice tone="neutral" notice={view.failure} onNavigateSettings={onNavigateSettings} />
          ) : (
            view.errorMessage && <p role="alert">{view.errorMessage}</p>
          )}
          {view.notice && <CommandNotice tone="neutral" notice={view.notice} onNavigateSettings={onNavigateSettings} />}
          <div className="job-actions">
            {view.commands.map((command) => (
              <JobCommandButton key={command.kind} command={command} onRun={onRun} />
            ))}
          </div>
        </div>
      </article>
    );
  }

  const completed = view.layout === 'completed';
  return (
    <article
      id={jobElementId(jobId)}
      tabIndex={-1}
      aria-label={`任务 ${view.title}`}
      className="job"
      data-tone={view.tone}
      data-compact={completed ? '' : undefined}
    >
      <JobThumbnail src={view.thumbnailUrl} />
      <div className="job-body">
        <h3 dir="auto" title={view.title}>
          {view.title}
        </h3>
        <div className="job-summary">
          <StatusLabel tone={view.tone} label={view.statusLabel} />
          <JobMeta items={view.metaItems} />
        </div>
      </div>
      <div className="job-actions">
        {view.commands.map((command) => (
          <JobCommandButton key={command.kind} command={command} onRun={onRun} />
        ))}
      </div>
      {!completed && (
        <ol className="pipeline" aria-label="任务阶段">
          {view.stages.map((stage) => (
            <StageItem key={stage.name} stage={stage} onRun={onRun} onNavigateSettings={onNavigateSettings} />
          ))}
        </ol>
      )}
      {!completed && view.errorMessage && (
        <div role="alert" className="job-alert" data-tone="failed">
          <p>
            <AlertTriangle aria-hidden="true" />
            <span>{view.errorMessage}</span>
          </p>
        </div>
      )}
      {view.notice && <CommandNotice tone="neutral" notice={view.notice} onNavigateSettings={onNavigateSettings} />}
    </article>
  );
}

function JobThumbnail({ src }: { src: string | null }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return src && src !== failedSrc ? (
    <img className="job-thumb" src={src} alt="" loading="lazy" onError={() => setFailedSrc(src)} />
  ) : (
    <span className="job-thumb" data-empty="">
      <Film aria-hidden="true" />
    </span>
  );
}

function JobMeta({ items }: { items: readonly string[] }) {
  return (
    <p className="job-meta">
      {items.map((item, index) => (
        <span key={index}>{item}</span>
      ))}
    </p>
  );
}

function StatusLabel({ tone, label }: { tone: JobTone; label: string }) {
  const ref = useStateTransitionMotion<HTMLSpanElement>(`${tone}:${label}`, 'status');
  return (
    <span ref={ref} className="job-status" data-tone={tone}>
      {tone === 'done' && <CheckCircle2 aria-hidden="true" />}
      {tone === 'failed' && <XCircle aria-hidden="true" />}
      {label}
    </span>
  );
}

const COMMAND_ICON = {
  delete: Trash2,
  export: Film,
  cancel: Ban,
  retryInspection: RotateCcw,
  retryDownload: RotateCcw,
  retryTranslation: RefreshCw,
  openVideoFolder: FolderOpen,
};

function JobCommandButton({ command, onRun }: { command: JobCommandView; onRun: RunCommand }) {
  return (
    <Button
      data-variant={command.secondary ? 'ghost' : undefined}
      aria-label={command.iconOnly ? command.label : undefined}
      title={command.iconOnly ? command.label : undefined}
      disabled={command.disabled}
      onClick={() => onRun(command)}
    >
      <ButtonIcon icon={COMMAND_ICON[command.kind]} />
      {!command.iconOnly && command.label}
    </Button>
  );
}

function fillStyle(fraction: number | null): CSSProperties | undefined {
  if (fraction === null) return undefined;
  const style: CSSProperties & { '--bireel-fill': number } = { '--bireel-fill': fraction };
  return style;
}

function FailureBlock({
  failure,
  onRun,
  onNavigateSettings,
}: {
  failure: StageFailureView;
  onRun: RunCommand;
  onNavigateSettings: () => void;
}) {
  return (
    <div role="alert" className="job-alert" data-tone="failed">
      <p>
        <AlertTriangle aria-hidden="true" />
        <span>
          {failure.prefix && <strong>{failure.prefix}</strong>}
          {failure.message}
        </span>
      </p>
      {failure.notice && <p className="job-alert-note">{failure.notice.message}</p>}
      <div className="job-actions">
        {failure.retryCommand && <JobCommandButton command={failure.retryCommand} onRun={onRun} />}
        {failure.notice?.needsSettingsFix && (
          <Button onClick={onNavigateSettings}>
            前往设置
            <ArrowRight aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}

function StageItem({
  stage,
  onRun,
  onNavigateSettings,
}: {
  stage: JobStageView;
  onRun: RunCommand;
  onNavigateSettings: () => void;
}) {
  const stageState = stage.mode === 'active' ? 'active' : stage.state;
  const stageRef = useStateTransitionMotion<HTMLLIElement>(stageState, 'stage');

  if (stage.mode === 'active') {
    return (
      <li ref={stageRef} className="stage" data-stage-state="active">
        <Progress aria-label={stage.ariaLabel} value={stage.value} max={stage.max} format={stage.format}>
          <span className="stage-name">{stage.name}</span>
          {stage.value === null ? <span className="stage-value">{stage.fallbackValueText}</span> : <ProgressValue />}
          <ProgressTrack style={fillStyle(stage.fillFraction)}>
            <ProgressIndicator />
          </ProgressTrack>
        </Progress>
        {stage.detail && <p className="stage-detail">{stage.detail}</p>}
      </li>
    );
  }
  return (
    <li ref={stageRef} className="stage" data-stage-state={stage.state}>
      <div className="stage-head">
        <span className="stage-name">{stage.name}</span>
        <span className="stage-value">{stage.label}</span>
      </div>
      <span className="stage-bar" data-stage-state={stage.state} aria-hidden="true">
        <span />
      </span>
      {stage.detail && <p className="stage-detail">{stage.detail}</p>}
      {stage.failure && <FailureBlock failure={stage.failure} onRun={onRun} onNavigateSettings={onNavigateSettings} />}
    </li>
  );
}
