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
import type { ErrorNotice } from '../../../shared/apiErrors.js';
import { useAppStore, type ExecutableJobCommand } from '../../appStore/index.js';
import { ButtonIcon } from '../ButtonIcon.js';
import type { JobItemView } from './jobDisplay.js';
import { useStateTransitionMotion } from './motion.js';

export interface JobListItemProps {
  jobId: string;
  view: JobItemView;
  onDelete: () => void;
  onNavigateSettings: () => void;
}

type CompletedJobItemView = Extract<JobItemView, { layout: 'completed' }>;
type DetailedJobItemView = Extract<JobItemView, { layout: 'detailed' }>;
type JobCommandView = DetailedJobItemView['commands'][number];
type ExecutableJobCommandView = Exclude<JobCommandView, { kind: 'delete' }>;
type JobStageView = DetailedJobItemView['stages'][number];
type StageFailureView = NonNullable<Extract<JobStageView, { mode: 'static' }>['failure']>;
type JobCommandHandlers = Pick<JobListItemProps, 'onDelete'> & {
  onRun: (command: ExecutableJobCommand) => Promise<void>;
};

export function JobListItem({ jobId, view, onDelete, onNavigateSettings }: JobListItemProps) {
  const store = useAppStore();
  const onRun = (command: ExecutableJobCommand) => store.runJobCommand(jobId, command);
  if (view.layout === 'preview')
    return (
      <VideoPreviewCard
        jobId={jobId}
        video={view.video}
        deleteLabel={view.deleteLabel}
        commandError={view.notice}
        onNavigateSettings={onNavigateSettings}
      />
    );
  if (view.layout === 'inspection') {
    const { tone } = view;
    return (
      <article aria-label={view.title} className="job" data-tone={tone}>
        <span className="job-thumb" data-empty="" aria-hidden="true" />
        <div className="job-body">
          <div className="job-head">
            <h3>{view.title}</h3>
            <StatusLabel tone={tone} label={view.statusLabel} />
          </div>
          {view.failure ? (
            <CommandNotice notice={view.failure} onNavigateSettings={onNavigateSettings} />
          ) : (
            view.errorMessage && <p role="alert">{view.errorMessage}</p>
          )}
          {view.notice && <CommandNotice notice={view.notice} onNavigateSettings={onNavigateSettings} />}
          <div className="job-actions">
            {view.commands.map((command) => (
              <JobCommandButton key={command.kind} command={command} onRun={onRun} onDelete={onDelete} />
            ))}
          </div>
        </div>
      </article>
    );
  }

  return view.layout === 'completed' ? (
    <CompletedJobRow view={view} onRun={onRun} onDelete={onDelete} onNavigateSettings={onNavigateSettings} />
  ) : (
    <DetailedJobItem view={view} onRun={onRun} onDelete={onDelete} onNavigateSettings={onNavigateSettings} />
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

function StatusLabel({ tone, label }: { tone: DetailedJobItemView['tone']; label: string }) {
  const ref = useStateTransitionMotion<HTMLSpanElement>(`${tone}:${label}`, 'status');
  return (
    <span ref={ref} className="job-status" data-tone={tone}>
      {tone === 'done' && <CheckCircle2 aria-hidden="true" />}
      {tone === 'failed' && <XCircle aria-hidden="true" />}
      {label}
    </span>
  );
}

function CommandNotice({ notice, onNavigateSettings }: { notice: ErrorNotice; onNavigateSettings: () => void }) {
  return (
    <div role="alert" className="job-alert">
      <p>
        <AlertTriangle aria-hidden="true" />
        <span>{notice.message}</span>
        {notice.hint && <span>{notice.hint}</span>}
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

const COMMAND_ICON = {
  export: Film,
  cancel: Ban,
  retryInspection: RotateCcw,
  retryDownload: RotateCcw,
  retryTranslation: RefreshCw,
  openVideoFolder: FolderOpen,
};

function ExecutableJobCommandButton({
  command,
  onRun,
}: {
  command: ExecutableJobCommandView;
  onRun: JobCommandHandlers['onRun'];
}) {
  return (
    <Button disabled={command.disabled} onClick={() => onRun(command.kind)}>
      <ButtonIcon icon={COMMAND_ICON[command.kind]} />
      {command.label}
    </Button>
  );
}

function JobCommandButton({ command, onRun, onDelete }: { command: JobCommandView } & JobCommandHandlers) {
  if (command.kind === 'delete') {
    return (
      <Button
        data-variant={command.confirm ? 'ghost' : undefined}
        onClick={command.confirm ? onDelete : () => onRun('deleteRecord')}
      >
        <ButtonIcon icon={Trash2} />
        {command.label}
      </Button>
    );
  }
  return <ExecutableJobCommandButton command={command} onRun={onRun} />;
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
  onRun: JobCommandHandlers['onRun'];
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
        {failure.retryCommand && <ExecutableJobCommandButton command={failure.retryCommand} onRun={onRun} />}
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
  onRun: JobCommandHandlers['onRun'];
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
        <StageDetail>{stage.detail}</StageDetail>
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
      {(stage.detail || !stage.failure) && <StageDetail>{stage.detail}</StageDetail>}
      {stage.failure && <FailureBlock failure={stage.failure} onRun={onRun} onNavigateSettings={onNavigateSettings} />}
    </li>
  );
}

function DetailedJobItem({
  view,
  onRun,
  onDelete,
  onNavigateSettings,
}: {
  view: DetailedJobItemView;
  onNavigateSettings: () => void;
} & JobCommandHandlers) {
  return (
    <article aria-label={`任务 ${view.title}`} className="job" data-tone={view.tone}>
      <JobThumbnail src={view.thumbnailUrl} />
      <div className="job-body">
        <div className="job-head">
          <h3 dir="auto">{view.title}</h3>
          <StatusLabel tone={view.tone} label={view.statusLabel} />
        </div>
        <JobMeta items={view.metaItems} />

        <ol className="pipeline" aria-label="任务阶段">
          {view.stages.map((stage) => (
            <StageItem key={stage.name} stage={stage} onRun={onRun} onNavigateSettings={onNavigateSettings} />
          ))}
        </ol>

        {view.errorMessage && (
          <div role="alert" className="job-alert" data-tone="failed">
            <p>
              <AlertTriangle aria-hidden="true" />
              <span>{view.errorMessage}</span>
            </p>
          </div>
        )}

        {view.notice && <CommandNotice notice={view.notice} onNavigateSettings={onNavigateSettings} />}

        <div className="job-actions">
          {view.commands.map((command) => (
            <JobCommandButton key={command.kind} command={command} onRun={onRun} onDelete={onDelete} />
          ))}
        </div>
      </div>
    </article>
  );
}

function CompletedJobRow({
  view,
  onRun,
  onDelete,
  onNavigateSettings,
}: {
  view: CompletedJobItemView;
  onNavigateSettings: () => void;
} & JobCommandHandlers) {
  return (
    <article aria-label={`任务 ${view.title}`} className="job" data-tone="done" data-compact="">
      <JobThumbnail src={view.thumbnailUrl} />
      <div className="job-body">
        <div className="job-head">
          <h3 dir="auto" title={view.title}>
            {view.title}
          </h3>
          <StatusLabel tone={view.tone} label={view.statusLabel} />
          {view.exported && <StatusLabel tone="done" label="已导出" />}
        </div>
        <JobMeta items={view.metaItems} />
        {view.notice && <CommandNotice notice={view.notice} onNavigateSettings={onNavigateSettings} />}
      </div>
      <div className="job-actions">
        {view.commands.map((command) => (
          <JobCommandButton key={command.kind} command={command} onRun={onRun} onDelete={onDelete} />
        ))}
      </div>
    </article>
  );
}
