import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  Film,
  FolderOpen,
  Info,
  KeyRound,
  Languages,
  ListVideo,
  Loader2,
  Search,
  Sparkles,
  Subtitles,
  XCircle,
} from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import {
  DEFAULT_DEEPSEEK_MODEL,
  type HealthResponse,
  type Job,
  type JobStatus,
  type PublicSettings,
  type SourceVideo,
  type SubtitleTrack,
  type VideoQuality,
} from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';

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
  onOpenJobFolder?: (jobId: string) => void | Promise<void>;
  startingDownload?: boolean;
}

const NO_SUBTITLE_VALUE = 'none';

const JOB_STATUS_META: Record<JobStatus, { label: string; pillClass: string }> = {
  queued_download: { label: '排队下载中', pillClass: 'pill-neutral' },
  downloading: { label: '下载中', pillClass: 'pill-accent' },
  queued_translation: { label: '等待翻译', pillClass: 'pill-accent' },
  translating: { label: '翻译中', pillClass: 'pill-accent' },
  completed: { label: '已完成', pillClass: 'pill-success' },
  download_failed: { label: '下载失败', pillClass: 'pill-danger' },
  translation_failed: { label: '翻译失败', pillClass: 'pill-danger' },
  cancelled: { label: '已取消', pillClass: 'pill-warning' },
};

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

function canOpenJobFolder(job: Job): boolean {
  if (!job.output.videoFolder) {
    return false;
  }
  return (
    job.status === 'completed' ||
    job.status === 'queued_translation' ||
    job.status === 'translating' ||
    job.status === 'translation_failed' ||
    job.output.videoFilePath !== null
  );
}

function formatQualityOptionLabel(quality: VideoQuality): string {
  const parts = [quality.label];
  if (quality.fps) {
    parts.push(`${quality.fps}fps`);
  }
  if (quality.estimatedSizeText) {
    parts.push(quality.estimatedSizeText);
  }
  return parts.join(' · ');
}

function formatSubtitleOptionLabel(track: SubtitleTrack): string {
  const originTag = track.origin === 'manual' ? '[人工]' : '[自动生成]';
  const chineseSuffix = track.isChinese ? ' · 中文字幕' : '';
  return `${originTag} ${track.languageName}${chineseSuffix}`;
}

export function WorkbenchPage({
  api,
  health,
  settings,
  jobs = [],
  onNavigateSettings,
  onStartDownload,
  onOpenJobFolder,
  startingDownload = false,
}: WorkbenchPageProps) {
  const [urlInput, setUrlInput] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [folderErrors, setFolderErrors] = useState<Record<string, string>>({});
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

  const handleInspect = async (event: FormEvent) => {
    event.preventDefault();
    setInspectError(null);
    setSubmitError(null);

    const trimmed = urlInput.trim();
    if (!trimmed) {
      setInspectError('请输入 YouTube 视频链接');
      return;
    }

    setInspecting(true);
    try {
      const inspected = await api.inspectVideo(trimmed);
      setVideo(inspected);
      setSelectedQualityHeight(
        inspected.defaultQualityHeight !== null ? String(inspected.defaultQualityHeight) : '',
      );
      setSelectedSubtitleId(inspected.defaultSubtitleTrackId ?? NO_SUBTITLE_VALUE);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : '解析视频信息失败，请稍后重试');
    } finally {
      setInspecting(false);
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
    if (needsApiKey) {
      setSubmitError(
        '尚未配置 DeepSeek API Key，无法翻译非中文字幕。请先前往「设置」页填写并保存 DeepSeek API Key。',
      );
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

  const handleOpenFolder = async (jobId: string) => {
    if (!onOpenJobFolder) {
      return;
    }
    setFolderErrors((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
    try {
      await onOpenJobFolder(jobId);
    } catch (err) {
      const message = err instanceof Error ? err.message : '打开所在文件夹失败';
      setFolderErrors((prev) => ({ ...prev, [jobId]: message }));
    }
  };

  const deepseekModel = settings?.deepseek.model || DEFAULT_DEEPSEEK_MODEL;
  const needsApiKey = Boolean(selectedTrack && !selectedTrack.isChinese && settings && !settings.deepseek.hasApiKey);

  return (
    <div className="page-stack">
      {missingTools.length > 0 && (
        <div className="alert-banner alert-banner-warning" role="alert">
          <div className="alert-banner-content">
            <AlertTriangle size={18} className="alert-icon" />
            <div>
              <div className="alert-title">本机缺少必要依赖：{missingTools.join('、')}</div>
              <div className="alert-desc">
                下载与无损封装依赖本机 yt-dlp 与 ffmpeg，请先查看安装指引或配置自定义路径。
              </div>
            </div>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onNavigateSettings}>
            前往设置
            <ArrowRight size={15} />
          </button>
        </div>
      )}

      <section className="card hero-card">
        <div className="hero-header">
          <div>
            <span className="pill pill-accent">单视频工作台</span>
            <h1 className="hero-title">粘贴 YouTube 链接，解析清晰度与双语字幕</h1>
            <p className="hero-subtitle">
              支持标准播放页、<code>youtu.be</code> 短链与 Shorts 链接；若携带{' '}
              <code>list=</code> 参数，将仅解析当前单个视频。
            </p>
          </div>
        </div>

        <form className="inspect-form" onSubmit={(e) => void handleInspect(e)}>
          <div className="field">
            <label htmlFor="video-url-input">YouTube 视频链接</label>
            <div className="input-with-action">
              <input
                id="video-url-input"
                type="text"
                className="input"
                placeholder="粘贴单个 YouTube 链接，例如 https://www.youtube.com/watch?v=..."
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                disabled={inspecting}
                autoComplete="off"
              />
              <button type="submit" className="btn btn-primary" disabled={inspecting}>
                {inspecting ? (
                  <>
                    <Loader2 size={15} className="spin" />
                    解析中…
                  </>
                ) : (
                  <>
                    <Search size={15} />
                    解析
                  </>
                )}
              </button>
            </div>
          </div>
        </form>

        {inspectError && (
          <div className="inline-feedback inline-feedback-error inspect-feedback" role="alert">
            <AlertTriangle size={16} />
            <span>{inspectError}</span>
          </div>
        )}
      </section>

      {video && (
        <section className="card preview-card" aria-label="视频解析预览">
          {video.strippedPlaylist && (
            <div className="inline-feedback inline-feedback-info playlist-notice" role="status">
              <Info size={16} />
              <span>已自动忽略链接中的播放列表参数，仅解析当前单个视频。</span>
            </div>
          )}

          <div className="preview-top">
            <div className="preview-thumbnail-wrap">
              {video.thumbnailUrl ? (
                <img
                  src={video.thumbnailUrl}
                  alt={video.title}
                  className="preview-thumbnail"
                />
              ) : (
                <div className="preview-thumbnail-placeholder" aria-label="暂无封面">
                  <Film size={28} />
                </div>
              )}
              <span className="duration-badge">{video.durationText}</span>
            </div>

            <div className="preview-meta">
              <div className="preview-badges">
                <span className="pill pill-neutral mono">{video.videoId}</span>
                <span className="preview-meta-item">
                  <Clock size={14} />
                  {video.durationText}
                </span>
                {video.channel && <span className="preview-meta-item">{video.channel}</span>}
              </div>
              <h2 className="preview-title">{video.title}</h2>
              <div className="preview-summary">
                <span>
                  <Film size={14} />
                  可用清晰度：{video.qualities.length} 档
                </span>
                <span>
                  <Subtitles size={14} />
                  可用字幕：{video.subtitleTracks.length} 条（人工 {manualTracks.length} / 自动{' '}
                  {autoTracks.length}）
                </span>
              </div>
            </div>
          </div>

          <div className="preview-controls field-grid two-cols">
            <div className="field">
              <label htmlFor="video-quality-select">视频清晰度</label>
              <select
                id="video-quality-select"
                className="input select-input"
                value={selectedQualityHeight}
                onChange={(e) => {
                  setSelectedQualityHeight(e.target.value);
                  setSubmitError(null);
                }}
                disabled={video.qualities.length === 0}
              >
                {video.qualities.length === 0 ? (
                  <option value="">未检测到可用视频清晰度</option>
                ) : (
                  video.qualities.map((quality) => (
                    <option key={quality.height} value={String(quality.height)}>
                      {formatQualityOptionLabel(quality)}
                    </option>
                  ))
                )}
              </select>
              <span className="field-hint">
                已按分辨率高度去重，默认优先选中 1080p（下载时自动搭配最佳音频无损封装）。
              </span>
            </div>

            <div className="field">
              <label htmlFor="subtitle-track-select">字幕轨道</label>
              <select
                id="subtitle-track-select"
                className="input select-input"
                value={selectedSubtitleId}
                onChange={(e) => {
                  setSelectedSubtitleId(e.target.value);
                  setSubmitError(null);
                }}
              >
                {manualTracks.length > 0 && (
                  <optgroup label="人工字幕（优先推荐）">
                    {manualTracks.map((track) => (
                      <option key={track.id} value={track.id}>
                        {formatSubtitleOptionLabel(track)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {autoTracks.length > 0 && (
                  <optgroup label="自动生成字幕">
                    {autoTracks.map((track) => (
                      <option key={track.id} value={track.id}>
                        {formatSubtitleOptionLabel(track)}
                      </option>
                    ))}
                  </optgroup>
                )}
                <option value={NO_SUBTITLE_VALUE}>不下载字幕（仅下载视频）</option>
              </select>
              <span className="field-hint">
                {video.subtitleTracks.length === 0
                  ? '该视频暂无可用字幕，已自动选择「不下载字幕」。'
                  : '同时展示人工与自动生成字幕，默认优先推荐人工字幕。'}
              </span>
            </div>
          </div>

          <div
            className={`translation-hint ${
              !selectedTrack
                ? 'translation-hint-neutral'
                : selectedTrack.isChinese
                  ? 'translation-hint-success'
                  : 'translation-hint-accent'
            }`}
            role="status"
            aria-label="字幕处理模式提示"
          >
            <div className="translation-hint-main">
              {!selectedTrack ? (
                <>
                  <Film size={16} className="translation-hint-icon" />
                  <span>仅下载视频：不下载字幕，也不会调用 DeepSeek 翻译。</span>
                </>
              ) : selectedTrack.isChinese ? (
                <>
                  <CheckCircle2 size={16} className="translation-hint-icon" />
                  <span>
                    检测到中文字幕（简体/繁体）：将直接下载原始 <code>.srt</code>{' '}
                    字幕并跳过 DeepSeek 翻译。
                  </span>
                </>
              ) : (
                <>
                  <Sparkles size={16} className="translation-hint-icon" />
                  <span>
                    非中文字幕：将保留原文 <code>.srt</code> 并调用 DeepSeek（{deepseekModel}
                    ）翻译生成与视频同名的双语 <code>.ass</code> 字幕。
                  </span>
                </>
              )}
            </div>

            {needsApiKey && (
              <div className="translation-key-warning">
                <div className="translation-key-warning-text">
                  <AlertTriangle size={15} />
                  <span>尚未配置 DeepSeek API Key，提交非中文字幕翻译前请先完成配置。</span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={onNavigateSettings}
                >
                  前往设置
                  <ArrowRight size={13} />
                </button>
              </div>
            )}
          </div>

          <div className="preview-footer">
            <div className="preview-footer-meta">
              <Languages size={15} />
              <span>
                输出目录：<span className="mono">{settings?.defaultDownloadDir ?? '默认下载目录'}</span>
              </span>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleStartDownload()}
              disabled={!onStartDownload || !selectedQualityHeight || startingDownload}
              title={!onStartDownload ? '下载队列将在后续步骤接入' : undefined}
            >
              {startingDownload ? (
                <>
                  <Loader2 size={15} className="spin" />
                  提交中…
                </>
              ) : (
                <>
                  <Download size={15} />
                  开始下载
                </>
              )}
            </button>
          </div>

          {submitError && (
            <div className="inline-feedback inline-feedback-error submit-error-feedback" role="alert">
              <div className="submit-error-text">
                <AlertTriangle size={16} />
                <span>{submitError}</span>
              </div>
              {submitError.includes('设置') && (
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
        </section>
      )}

      <section className="card" aria-label="任务列表">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              <ListVideo size={17} />
              任务列表
            </h2>
            <p className="card-subtitle">
              下载队列与翻译队列独立串行执行（互不阻塞），进度与状态通过实时推送同步
            </p>
          </div>
          <span className="pill pill-neutral">共 {jobs.length} 条</span>
        </div>

        {jobs.length === 0 ? (
          <div className="job-empty-state">
            暂无下载任务。请在上方粘贴 YouTube 链接解析后点击「开始下载」。
          </div>
        ) : (
          <div className="job-list">
            {jobs.map((job) => {
              const statusMeta = JOB_STATUS_META[job.status];
              const percent = job.downloadProgress.percent;
              const showProgressBar = job.status === 'downloading';
              const folderError = folderErrors[job.id];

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
                      {canOpenJobFolder(job) && onOpenJobFolder && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => void handleOpenFolder(job.id)}
                        >
                          <FolderOpen size={13} />
                          打开所在文件夹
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

                  {folderError && (
                    <div className="job-error-box" role="alert">
                      <AlertTriangle size={14} className="job-error-icon" />
                      <span>{folderError}</span>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">当前运行状态</h2>
            <p className="card-subtitle">快速确认本地保存目录、环境工具与翻译配置是否就绪</p>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onNavigateSettings}>
            调整配置
          </button>
        </div>

        <div className="status-grid">
          <div className="status-tile">
            <div className="status-tile-label">
              <FolderOpen size={15} />
              默认下载路径
            </div>
            <div className="status-tile-value mono" title={settings?.defaultDownloadDir ?? ''}>
              {settings?.defaultDownloadDir ?? '加载中…'}
            </div>
          </div>

          <div className="status-tile">
            <div className="status-tile-label">
              <KeyRound size={15} />
              DeepSeek 翻译配置
            </div>
            <div className="status-tile-value">
              {settings?.deepseek.hasApiKey ? (
                <span className="inline-status inline-status-ok">
                  <CheckCircle2 size={15} />
                  已配置（{settings.deepseek.model}）
                </span>
              ) : (
                <span className="inline-status inline-status-muted">
                  未配置 API Key（仅影响非中文字幕翻译）
                </span>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
