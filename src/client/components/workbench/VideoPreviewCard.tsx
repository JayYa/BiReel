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
  FolderOpen,
  Info,
  Languages,
} from 'lucide-react';
import { useRef, useState } from 'react';
import type { SourceVideo, SubtitleTrack, VideoQuality } from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { errorNotice } from '../../api.js';
import { type ErrorNotice, errorNoticeForCode } from '../../../shared/apiErrors.js';
import { translationKeyCheck } from '../../../shared/jobLifecycle.js';
import { DEFAULT_DEEPSEEK_MODEL } from '../../../shared/types.js';
import { ButtonIcon } from '../ButtonIcon.js';

const NO_SUBTITLE_VALUE = 'none';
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
  jobId: string;
  video: SourceVideo;
  commandError: ErrorNotice | null;
  onRemove: () => Promise<void>;

  onNavigateSettings: () => void;
}

export function VideoPreviewCard({ jobId, video, commandError, onRemove, onNavigateSettings }: VideoPreviewCardProps) {
  const store = useAppStore();
  const { settings, translationConfigured } = useAppStoreSnapshot();
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  const [selectedQualityHeight, setQuality] = useState(String(video.defaultQualityHeight ?? ''));
  const [selectedSubtitleId, setSubtitle] = useState(video.defaultSubtitleTrackId ?? NO_SUBTITLE_VALUE);
  const selectionRevision = useRef(0);
  const [downloadError, setError] = useState<ErrorNotice | null>(null);
  const submitError = commandError ?? downloadError;
  const selectedTrack = video.subtitleTracks.find((track) => track.id === selectedSubtitleId) ?? null;
  const missingApiKey = translationKeyCheck(selectedTrack, translationConfigured);
  const deepseekModel = settings?.deepseek.model || DEFAULT_DEEPSEEK_MODEL;
  const downloadRootLabel = settings?.defaultDownloadDir ?? '默认下载目录';
  async function submit() {
    const revision = selectionRevision.current;
    if (missingApiKey) {
      setError(errorNoticeForCode(missingApiKey.code, missingApiKey.message));
      return;
    }
    setError(null);
    try {
      await store.startDownload(jobId, {
        qualityHeight: Number(selectedQualityHeight),
        subtitleTrackId: selectedTrack?.id ?? null,
      });
    } catch (err) {
      if (revision === selectionRevision.current) setError(errorNotice(err, '开始下载失败'));
    }
  }
  const manualTracks = video.subtitleTracks.filter((track) => track.origin === 'manual');
  const autoTracks = video.subtitleTracks.filter((track) => track.origin === 'auto');

  return (
    <section aria-label="视频解析预览" className="choice">
      {video.thumbnailUrl && !thumbnailFailed ? (
        <img
          src={video.thumbnailUrl}
          alt={video.title}
          className="choice-thumb"
          onError={() => setThumbnailFailed(true)}
        />
      ) : (
        <div role="img" aria-label="暂无封面" className="choice-thumb" data-empty="">
          <Film aria-hidden="true" />
        </div>
      )}

      <div className="choice-body">
        <div className="choice-title">
          <h2 dir="auto">{video.title}</h2>
          <p className="job-meta">
            {video.channel && <span>{video.channel}</span>}
            <span>
              <Clock aria-hidden="true" />
              {video.durationText}
            </span>
            <span>
              <code>{video.videoId}</code>
            </span>
          </p>
          {video.strippedPlaylist && (
            <p role="status" className="muted">
              <Info aria-hidden="true" />
              已忽略链接里的播放列表，只解析当前这个视频。
            </p>
          )}
        </div>

        <div className="choice-fields">
          <Field disabled={video.qualities.length === 0}>
            <FieldLabel>视频清晰度</FieldLabel>
            <Select
              items={qualityItems(video)}
              value={selectedQualityHeight || null}
              onValueChange={(value) => {
                if (typeof value === 'string') {
                  setQuality(value);
                  selectionRevision.current++;
                  setError(null);
                }
              }}
              placeholder="未检测到可用视频清晰度"
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent />
            </Select>
            <FieldDescription>自动搭配最佳音轨，无损封装。</FieldDescription>
          </Field>

          <Field>
            <FieldLabel>字幕轨道</FieldLabel>
            <Select
              items={subtitleItems(manualTracks, autoTracks)}
              value={selectedSubtitleId}
              onValueChange={(value) => {
                if (typeof value === 'string') {
                  setSubtitle(value);
                  selectionRevision.current++;
                  setError(null);
                }
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent />
            </Select>
            <FieldDescription>
              {video.subtitleTracks.length === 0
                ? '这个视频没有可用字幕，只能下载视频。'
                : `人工 ${manualTracks.length} 条，自动生成 ${autoTracks.length} 条；默认优先人工字幕。`}
            </FieldDescription>
          </Field>
        </div>

        <div role="status" aria-label="字幕处理模式提示" className="choice-outcome">
          <p>
            {!selectedTrack ? (
              <>
                <Film aria-hidden="true" />
                只下载视频，不下载字幕，也不调用 DeepSeek 翻译。
              </>
            ) : selectedTrack.isChinese ? (
              <>
                <CheckCircle2 aria-hidden="true" />
                中文字幕：直接下载原始 <code>.srt</code>，跳过翻译。
              </>
            ) : (
              <>
                <Languages aria-hidden="true" />
                保留原文 <code>.srt</code>，并用 DeepSeek（{deepseekModel}）翻译成与视频同名的双语 <code>.ass</code>。
              </>
            )}
          </p>
          <p className="muted">
            <FolderOpen aria-hidden="true" />
            保存到 <code>{downloadRootLabel}</code>
          </p>

          {missingApiKey && (
            <p className="choice-warning">
              <AlertTriangle aria-hidden="true" />
              还没有配置 DeepSeek API Key，翻译非中文字幕前需要先配置。{' '}
              <Button onClick={onNavigateSettings}>
                前往设置
                <ArrowRight aria-hidden="true" />
              </Button>
            </p>
          )}
        </div>

        {submitError && (
          <div role="alert" className="job-alert" data-tone="failed">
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

        <div className="choice-submit">
          <Button onClick={onRemove}>删除</Button>
          <Button data-variant="solid" onClick={submit} disabled={!selectedQualityHeight} pendingAnnouncement="提交中">
            <ButtonIcon icon={Download} />
            开始下载
          </Button>
        </div>
      </div>
    </section>
  );
}
