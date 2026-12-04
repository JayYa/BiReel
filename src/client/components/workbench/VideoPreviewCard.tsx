import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { type ListData, Select, SelectContent, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  Film,
  Info,
  Languages,
  Sparkles,
  Subtitles,
} from 'lucide-react';
import type { ErrorNotice } from '../../../shared/apiErrors.js';
import type { PublicSettings, SourceVideo, SubtitleTrack, VideoQuality } from '../../../shared/types.js';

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

function qualityItems(video: SourceVideo): ListData<string> {
  return video.qualities.map((quality) => ({
    value: String(quality.height),
    label: formatQualityOptionLabel(quality),
  }));
}

function subtitleItems(manualTracks: SubtitleTrack[], autoTracks: SubtitleTrack[]): ListData<string> {
  const toItem = (track: SubtitleTrack) => ({ value: track.id, label: formatSubtitleOptionLabel(track) });
  const items: ListData<string> = [];
  if (manualTracks.length > 0) {
    items.push({ type: 'group', label: '人工字幕（优先推荐）', items: manualTracks.map(toItem) });
  }
  if (autoTracks.length > 0) {
    items.push({ type: 'group', label: '自动生成字幕', items: autoTracks.map(toItem) });
  }
  items.push({ value: NO_SUBTITLE_VALUE, label: '不下载字幕（仅下载视频）' });
  return items;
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
  submitError: ErrorNotice | null;
  canStartDownload: boolean;
  onStartDownload: () => Promise<void>;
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
  onStartDownload,
  onNavigateSettings,
}: VideoPreviewCardProps) {
  return (
    <section aria-label="视频解析预览">
      {video.strippedPlaylist && (
        <p role="status">
          <Info aria-hidden="true" />
          已自动忽略链接中的播放列表参数，仅解析当前单个视频。
        </p>
      )}

      <div className="preview-summary">
        <div className="stack-tight">
          {video.thumbnailUrl ? (
            <img src={video.thumbnailUrl} alt={video.title} className="preview-thumbnail" />
          ) : (
            <div role="img" aria-label="暂无封面">
              <Film aria-hidden="true" />
            </div>
          )}
          <span>{video.durationText}</span>
        </div>

        <div className="stack-tight">
          <p>
            <code>{video.videoId}</code>{' '}
            <span>
              <Clock aria-hidden="true" />
              {video.durationText}
            </span>{' '}
            {video.channel && <span>{video.channel}</span>}
          </p>
          <h2>{video.title}</h2>
          <p>
            <span>
              <Film aria-hidden="true" />
              可用清晰度：{video.qualities.length} 档
            </span>{' '}
            <span>
              <Subtitles aria-hidden="true" />
              可用字幕：{video.subtitleTracks.length} 条（人工 {manualTracks.length} / 自动 {autoTracks.length}）
            </span>
          </p>
        </div>
      </div>

      <div className="columns">
        <Field disabled={video.qualities.length === 0}>
          <FieldLabel>视频清晰度</FieldLabel>
          <Select
            items={qualityItems(video)}
            value={selectedQualityHeight || null}
            onValueChange={(value) => {
              if (typeof value === 'string') onSelectQualityHeight(value);
            }}
            placeholder="未检测到可用视频清晰度"
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
          <FieldDescription>
            已按分辨率高度去重，默认优先选中 1080p（下载时自动搭配最佳音频无损封装）。
          </FieldDescription>
        </Field>

        <Field>
          <FieldLabel>字幕轨道</FieldLabel>
          <Select
            items={subtitleItems(manualTracks, autoTracks)}
            value={selectedSubtitleId}
            onValueChange={(value) => {
              if (typeof value === 'string') onSelectSubtitleId(value);
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
          <FieldDescription>
            {video.subtitleTracks.length === 0
              ? '该视频暂无可用字幕，已自动选择「不下载字幕」。'
              : '同时展示人工与自动生成字幕，默认优先推荐人工字幕。'}
          </FieldDescription>
        </Field>
      </div>

      <div role="status" aria-label="字幕处理模式提示" className="stack-tight">
        <p>
          {!selectedTrack ? (
            <>
              <Film aria-hidden="true" />
              仅下载视频：不下载字幕，也不会调用 DeepSeek 翻译。
            </>
          ) : selectedTrack.isChinese ? (
            <>
              <CheckCircle2 aria-hidden="true" />
              检测到中文字幕（简体/繁体）：将直接下载原始 <code>.srt</code> 字幕并跳过 DeepSeek 翻译。
            </>
          ) : (
            <>
              <Sparkles aria-hidden="true" />
              非中文字幕：将保留原文 <code>.srt</code> 并调用 DeepSeek（{deepseekModel}
              ）翻译生成与视频同名的双语 <code>.ass</code> 字幕。
            </>
          )}
        </p>

        {needsApiKey && (
          <p>
            <AlertTriangle aria-hidden="true" />
            尚未配置 DeepSeek API Key，提交非中文字幕翻译前请先完成配置。{' '}
            <Button onClick={onNavigateSettings}>
              前往设置
              <ArrowRight aria-hidden="true" />
            </Button>
          </p>
        )}
      </div>

      <div className="row">
        <p>
          <Languages aria-hidden="true" />
          输出目录：<code>{settings?.defaultDownloadDir ?? '默认下载目录'}</code>
        </p>
        <Button
          data-variant="solid"
          onClick={onStartDownload}
          disabled={!canStartDownload || !selectedQualityHeight}
          title={!canStartDownload ? '下载队列将在后续步骤接入' : undefined}
          pendingAnnouncement="提交中"
        >
          <Download aria-hidden="true" />
          开始下载
        </Button>
      </div>

      {submitError && (
        <div role="alert">
          <p>
            <AlertTriangle aria-hidden="true" />
            {submitError.message}
          </p>
          {submitError.needsSettingsFix && (
            <Button onClick={onNavigateSettings}>
              前往设置
              <ArrowRight aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
