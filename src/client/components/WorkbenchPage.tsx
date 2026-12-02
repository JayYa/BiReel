import { Button } from '@ui-sdk/react/button';
import { Field, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { AlertTriangle, ArrowRight, CheckCircle2, FolderOpen, KeyRound, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  DEFAULT_DEEPSEEK_MODEL,
  type HealthResponse,
  type Job,
  type PublicSettings,
  type SourceVideo,
  type SubtitleTrack,
} from '../../shared/types.js';
import { translationKeyCheck } from '../../shared/jobLifecycle.js';
import { ApiRequestError, type BiReelApiClient } from '../api.js';
import { DeleteJobDialog } from './workbench/DeleteJobDialog.js';
import { JobList } from './workbench/JobList.js';
import { NO_SUBTITLE_VALUE, VideoPreviewCard } from './workbench/VideoPreviewCard.js';

interface InspectErrorView {
  message: string;
  hint?: string;
}

function inspectErrorView(err: unknown): InspectErrorView {
  if (err instanceof ApiRequestError && err.failure) {
    return { message: err.failure.message, hint: err.failure.hint };
  }
  return { message: err instanceof Error ? err.message : '解析视频信息失败，请稍后重试' };
}

export interface StartDownloadSelection {
  video: SourceVideo;
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
}

export interface WorkbenchPageProps {
  api: BiReelApiClient;
  health: HealthResponse | null;
  settings: PublicSettings | null;
  jobs?: Job[];
  onNavigateSettings: () => void;
  onStartDownload?: (selection: StartDownloadSelection) => void | Promise<void>;
  onOpenVideoFolder?: (jobId: string) => void | Promise<void>;
  onCancelJob?: (jobId: string) => void | Promise<void>;
  onRetryDownload?: (jobId: string) => void | Promise<void>;
  onRetryTranslation?: (jobId: string) => void | Promise<void>;
  onDeleteJob?: (jobId: string, options: { deleteFiles: boolean }) => void | Promise<void>;
}

export function WorkbenchPage({
  api,
  health,
  settings,
  jobs = [],
  onNavigateSettings,
  onStartDownload,
  onOpenVideoFolder,
  onCancelJob,
  onRetryDownload,
  onRetryTranslation,
  onDeleteJob,
}: WorkbenchPageProps) {
  const [urlInput, setUrlInput] = useState('');
  const [inspectError, setInspectError] = useState<InspectErrorView | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [deleteTargetJob, setDeleteTargetJob] = useState<Job | null>(null);
  const [video, setVideo] = useState<SourceVideo | null>(null);
  const [selectedQualityHeight, setSelectedQualityHeight] = useState<string>('');
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string>(NO_SUBTITLE_VALUE);

  const missingTools: string[] = [];
  if (health && !health.ytDlp.available) missingTools.push('yt-dlp');
  if (health && !health.ffmpeg.available) missingTools.push('ffmpeg');

  const manualTracks = useMemo(
    () => (video ? video.subtitleTracks.filter((track) => track.origin === 'manual') : []),
    [video],
  );
  const autoTracks = useMemo(
    () => (video ? video.subtitleTracks.filter((track) => track.origin === 'auto') : []),
    [video],
  );

  const selectedTrack = useMemo<SubtitleTrack | null>(() => {
    if (!video || selectedSubtitleId === NO_SUBTITLE_VALUE) {
      return null;
    }
    return video.subtitleTracks.find((track) => track.id === selectedSubtitleId) ?? null;
  }, [video, selectedSubtitleId]);

  const handleInspect = async () => {
    setInspectError(null);
    setSubmitError(null);

    const trimmed = urlInput.trim();
    if (!trimmed) {
      setInspectError({ message: '请输入 YouTube 视频链接' });
      return;
    }

    try {
      const inspected = await api.inspectVideo(trimmed);
      setVideo(inspected);
      setSelectedQualityHeight(inspected.defaultQualityHeight !== null ? String(inspected.defaultQualityHeight) : '');
      setSelectedSubtitleId(inspected.defaultSubtitleTrackId ?? NO_SUBTITLE_VALUE);
    } catch (err) {
      setInspectError(inspectErrorView(err));
    }
  };

  const handleStartDownload = async () => {
    if (!video || !onStartDownload || !selectedQualityHeight) {
      return;
    }
    const qualityHeight = Number(selectedQualityHeight);
    if (!Number.isFinite(qualityHeight) || qualityHeight <= 0) {
      return;
    }
    if (missingApiKey) {
      setSubmitError(missingApiKey.message);
      return;
    }
    setSubmitError(null);
    try {
      await onStartDownload({
        video,
        qualityHeight,
        subtitleTrack: selectedTrack,
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '创建下载任务失败，请稍后重试');
    }
  };

  const handleConfirmDelete = async (job: Job, options: { deleteFiles: boolean }) => {
    if (!onDeleteJob) {
      return;
    }
    await onDeleteJob(job.id, options);
    setDeleteTargetJob(null);
  };

  const deepseekModel = settings?.deepseek.model || DEFAULT_DEEPSEEK_MODEL;
  const missingApiKey = translationKeyCheck(selectedTrack, settings?.deepseek.hasApiKey ?? true);
  const needsApiKey = missingApiKey !== null;

  return (
    <div className="page-stack">
      {missingTools.length > 0 && (
        <div className="alert-banner alert-banner-warning" role="alert">
          <div className="alert-banner-content">
            <AlertTriangle aria-hidden="true" />
            <div>
              <div className="alert-title">本机缺少必要依赖：{missingTools.join('、')}</div>
              <div className="alert-desc">
                下载与无损封装依赖本机 yt-dlp 与 ffmpeg，请先查看安装指引或配置自定义路径。
              </div>
            </div>
          </div>
          <Button onClick={onNavigateSettings}>
            前往设置
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      )}

      <section>
        <p>单视频工作台</p>
        <h1>粘贴 YouTube 链接，解析清晰度与双语字幕</h1>
        <p>
          支持标准播放页、<code>youtu.be</code> 短链与 Shorts 链接；若携带 <code>list=</code>{' '}
          参数，将仅解析当前单个视频。
        </p>

        <form onSubmit={(event) => event.preventDefault()}>
          <Field invalid={inspectError ? true : undefined}>
            <FieldLabel>YouTube 视频链接</FieldLabel>
            <Input
              type="text"
              placeholder="粘贴单个 YouTube 链接，例如 https://www.youtube.com/watch?v=..."
              value={urlInput}
              onValueChange={setUrlInput}
              autoComplete="off"
            />
            {inspectError && (
              <FieldError match>
                <span>{inspectError.message}</span> {inspectError.hint && <span>{inspectError.hint}</span>}
              </FieldError>
            )}
          </Field>
          <Button type="submit" onClick={handleInspect} pendingAnnouncement="解析中">
            <Search aria-hidden="true" />
            解析
          </Button>
        </form>
      </section>

      {video && (
        <VideoPreviewCard
          video={video}
          settings={settings}
          manualTracks={manualTracks}
          autoTracks={autoTracks}
          selectedQualityHeight={selectedQualityHeight}
          onSelectQualityHeight={(value) => {
            setSelectedQualityHeight(value);
            setSubmitError(null);
          }}
          selectedSubtitleId={selectedSubtitleId}
          onSelectSubtitleId={(value) => {
            setSelectedSubtitleId(value);
            setSubmitError(null);
          }}
          selectedTrack={selectedTrack}
          deepseekModel={deepseekModel}
          needsApiKey={needsApiKey}
          submitError={submitError}
          canStartDownload={Boolean(onStartDownload)}
          onStartDownload={handleStartDownload}
          onNavigateSettings={onNavigateSettings}
        />
      )}

      <JobList
        jobs={jobs}
        settings={settings}
        onNavigateSettings={onNavigateSettings}
        onOpenVideoFolder={onOpenVideoFolder}
        onCancelJob={onCancelJob}
        onRetryDownload={onRetryDownload}
        onRetryTranslation={onRetryTranslation}
        onRequestDelete={onDeleteJob ? setDeleteTargetJob : undefined}
      />

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">当前运行状态</h2>
            <p className="card-subtitle">快速确认本地保存目录、环境工具与翻译配置是否就绪</p>
          </div>
          <Button onClick={onNavigateSettings}>调整配置</Button>
        </div>

        <div className="status-grid">
          <div className="status-tile">
            <div className="status-tile-label">
              <FolderOpen aria-hidden="true" />
              默认下载路径
            </div>
            <div className="status-tile-value mono" title={settings?.defaultDownloadDir ?? ''}>
              {settings?.defaultDownloadDir ?? '加载中…'}
            </div>
          </div>

          <div className="status-tile">
            <div className="status-tile-label">
              <KeyRound aria-hidden="true" />
              DeepSeek 翻译配置
            </div>
            <div className="status-tile-value">
              {settings?.deepseek.hasApiKey ? (
                <span className="inline-status inline-status-ok">
                  <CheckCircle2 aria-hidden="true" />
                  已配置（{settings.deepseek.model}）
                </span>
              ) : (
                <span className="inline-status inline-status-muted">未配置 API Key（仅影响非中文字幕翻译）</span>
              )}
            </div>
          </div>
        </div>
      </section>

      {deleteTargetJob && (
        <DeleteJobDialog
          key={deleteTargetJob.id}
          job={deleteTargetJob}
          onClose={() => setDeleteTargetJob(null)}
          onConfirm={(options) => handleConfirmDelete(deleteTargetJob, options)}
        />
      )}
    </div>
  );
}
