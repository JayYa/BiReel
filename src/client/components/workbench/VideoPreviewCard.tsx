import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { type ListData, Select, SelectContent, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { AlertTriangle, ArrowRight, Clock, Download, Trash2, Film, Info } from 'lucide-react';
import { useState } from 'react';
import type { SourceVideo, SubtitleTrack, VideoQuality } from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import type { ErrorNotice } from '../../../shared/apiErrors.js';
import { previewStartDownload } from '../../../shared/jobLifecycle.js';
import { ButtonIcon } from '../ButtonIcon.js';
import { jobElementId } from './locateJob.js';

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
  items.push({
    value: NO_SUBTITLE_VALUE,
    label: items.length ? '不下载字幕（仅下载视频）' : '无可用字幕（仅下载视频）',
  });
  return items;
}

export interface VideoPreviewCardProps {
  jobId: string;
  video: SourceVideo;
  deleteLabel: string | null;
  commandError: ErrorNotice | null;
  onNavigateSettings: () => void;
}

export function VideoPreviewCard({
  jobId,
  video,
  deleteLabel,
  commandError,
  onNavigateSettings,
}: VideoPreviewCardProps) {
  const store = useAppStore();
  const { translationConfigured } = useAppStoreSnapshot();
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  const [selectedQualityHeight, setQuality] = useState(String(video.defaultQualityHeight ?? ''));
  const [selectedSubtitleId, setSubtitle] = useState(video.defaultSubtitleTrackId ?? NO_SUBTITLE_VALUE);
  const selectedTrack = video.subtitleTracks.find((track) => track.id === selectedSubtitleId) ?? null;
  const missingApiKey = previewStartDownload({ sourceVideo: video }, selectedTrack?.id ?? null, translationConfigured);
  function submit() {
    return store.startDownload(jobId, {
      qualityHeight: Number(selectedQualityHeight),
      subtitleTrackId: selectedTrack?.id ?? null,
    });
  }
  const manualTracks = video.subtitleTracks.filter((track) => track.origin === 'manual');
  const autoTracks = video.subtitleTracks.filter((track) => track.origin === 'auto');

  return (
    <section id={jobElementId(jobId)} tabIndex={-1} aria-label="视频解析预览" className="choice">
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
                  store.clearJobCommandError(jobId);
                }
              }}
              placeholder="未检测到可用视频清晰度"
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent />
            </Select>
          </Field>

          <Field disabled={video.subtitleTracks.length === 0}>
            <FieldLabel>
              字幕轨道
              {selectedTrack && !selectedTrack.isChinese && !missingApiKey && (
                <span className="muted" aria-hidden="true">
                  {' '}
                  · DeepSeek 双语翻译
                </span>
              )}
            </FieldLabel>
            <Select
              items={subtitleItems(manualTracks, autoTracks)}
              value={selectedSubtitleId}
              onValueChange={(value) => {
                if (typeof value === 'string') {
                  setSubtitle(value);
                  store.clearJobCommandError(jobId);
                }
              }}
            >
              <SelectTrigger
                aria-description={
                  selectedTrack && !selectedTrack.isChinese && !missingApiKey ? '使用 DeepSeek 生成双语字幕' : undefined
                }
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent />
            </Select>
          </Field>
        </div>

        {missingApiKey && (
          <p role="status" className="choice-warning">
            <AlertTriangle aria-hidden="true" />
            翻译外语字幕需要 DeepSeek API Key。
            {video.subtitleTracks.some((track) => track.isChinese)
              ? '也可以选择中文字幕或仅下载视频。'
              : '也可以仅下载视频。'}
          </p>
        )}

        {commandError && (
          <div role="alert" className="job-alert" data-tone="failed">
            <p>
              <AlertTriangle aria-hidden="true" />
              {commandError.message}
            </p>
            {commandError.needsSettingsFix && (
              <Button onClick={onNavigateSettings}>
                前往设置
                <ArrowRight aria-hidden="true" />
              </Button>
            )}
          </div>
        )}

        <div className="choice-submit">
          {deleteLabel && (
            <Button onClick={() => store.runJobCommand(jobId, 'deleteRecord')}>
              <ButtonIcon icon={Trash2} />
              {deleteLabel}
            </Button>
          )}
          {missingApiKey ? (
            <Button data-variant="solid" onClick={onNavigateSettings}>
              配置翻译
              <ArrowRight aria-hidden="true" />
            </Button>
          ) : (
            <Button
              data-variant="solid"
              onClick={submit}
              disabled={!selectedQualityHeight}
              pendingAnnouncement="提交中"
            >
              <ButtonIcon icon={Download} />
              开始下载
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
