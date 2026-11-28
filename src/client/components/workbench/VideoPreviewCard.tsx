import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  Film,
  Info,
  Languages,
  Loader2,
  Sparkles,
  Subtitles,
} from 'lucide-react';
import type {
  PublicSettings,
  SourceVideo,
  SubtitleTrack,
  VideoQuality,
} from '../../../shared/types.js';

export const NO_SUBTITLE_VALUE = 'none';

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

export interface VideoPreviewCardProps {
  video: SourceVideo;
  settings: PublicSettings | null;
  manualTracks: SubtitleTrack[];
  autoTracks: SubtitleTrack[];
  selectedQualityHeight: string;
  onSelectQualityHeight: (value: string) => void;
  selectedSubtitleId: string;
  onSelectSubtitleId: (value: string) => void;
  selectedTrack: SubtitleTrack | null;
  deepseekModel: string;
  needsApiKey: boolean;
  submitError: string | null;
  canStartDownload: boolean;
  startingDownload: boolean;
  onStartDownload: () => void;
  onNavigateSettings: () => void;
}

export function VideoPreviewCard({
  video,
  settings,
  manualTracks,
  autoTracks,
  selectedQualityHeight,
  onSelectQualityHeight,
  selectedSubtitleId,
  onSelectSubtitleId,
  selectedTrack,
  deepseekModel,
  needsApiKey,
  submitError,
  canStartDownload,
  startingDownload,
  onStartDownload,
  onNavigateSettings,
}: VideoPreviewCardProps) {
  return (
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
              onSelectQualityHeight(e.target.value);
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
              onSelectSubtitleId(e.target.value);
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
          onClick={onStartDownload}
          disabled={!canStartDownload || !selectedQualityHeight || startingDownload}
          title={!canStartDownload ? '下载队列将在后续步骤接入' : undefined}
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
  );
}
