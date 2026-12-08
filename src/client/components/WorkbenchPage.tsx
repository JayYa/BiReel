import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { AlertTriangle, ArrowRight, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DEFAULT_DEEPSEEK_MODEL, type Job, type SourceVideo, type SubtitleTrack } from '../../shared/types.js';
import { translationKeyCheck } from '../../shared/jobLifecycle.js';
import { errorNoticeForCode, type ErrorNotice } from '../../shared/apiErrors.js';
import { errorNotice } from '../api.js';
import { useAppStore, useAppStoreSnapshot } from '../appStore/index.js';
import { DeleteJobDialog } from './workbench/DeleteJobDialog.js';
import { JobList } from './workbench/JobList.js';
import { NO_SUBTITLE_VALUE, VideoPreviewCard } from './workbench/VideoPreviewCard.js';

export interface WorkbenchPageProps {
  onNavigateSettings: () => void;
}

export function WorkbenchPage({ onNavigateSettings }: WorkbenchPageProps) {
  const store = useAppStore();
  const { environmentCheck, settings, translationConfigured } = useAppStoreSnapshot();
  const [urlInput, setUrlInput] = useState('');
  const [inspectError, setInspectError] = useState<ErrorNotice | null>(null);
  const [submitError, setSubmitError] = useState<ErrorNotice | null>(null);
  const [deleteTargetJob, setDeleteTargetJob] = useState<Job | null>(null);
  const [video, setVideo] = useState<SourceVideo | null>(null);
  const [selectedQualityHeight, setSelectedQualityHeight] = useState<string>('');
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string>(NO_SUBTITLE_VALUE);

  const missingTools: string[] = [];
  if (environmentCheck && !environmentCheck.ytDlp.available) missingTools.push('yt-dlp');
  if (environmentCheck && !environmentCheck.ffmpeg.available) missingTools.push('ffmpeg');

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
      setInspectError(errorNoticeForCode(undefined, '请输入 YouTube 视频链接'));
      return;
    }

    try {
      const inspected = await store.inspectVideo(trimmed);
      setVideo(inspected);
      setSelectedQualityHeight(inspected.defaultQualityHeight !== null ? String(inspected.defaultQualityHeight) : '');
      setSelectedSubtitleId(inspected.defaultSubtitleTrackId ?? NO_SUBTITLE_VALUE);
    } catch (err) {
      setInspectError(errorNotice(err, '解析视频信息失败，请稍后重试'));
    }
  };

  const handleStartDownload = async () => {
    if (!video || !selectedQualityHeight) {
      return;
    }
    const qualityHeight = Number(selectedQualityHeight);
    if (!Number.isFinite(qualityHeight) || qualityHeight <= 0) {
      return;
    }
    if (missingApiKey) {
      setSubmitError(errorNoticeForCode(missingApiKey.code, missingApiKey.message));
      return;
    }
    setSubmitError(null);
    try {
      await store.createJob({
        video,
        qualityHeight,
        subtitleTrack: selectedTrack,
      });
      setVideo(null);
      setUrlInput('');
    } catch (err) {
      setSubmitError(errorNotice(err, '创建下载任务失败，请稍后重试'));
    }
  };

  const handleConfirmDelete = async (options: { deleteFiles: boolean }) => {
    if (!deleteTargetJob) {
      return;
    }
    await store.deleteJob(deleteTargetJob.id, options);
  };

  const deepseekModel = settings?.deepseek.model || DEFAULT_DEEPSEEK_MODEL;
  const missingApiKey = translationKeyCheck(selectedTrack, translationConfigured);
  const needsApiKey = missingApiKey !== null;

  return (
    <div className="workbench">
      <h1 className="visually-hidden">工作台</h1>
      {missingTools.length > 0 && (
        <div role="alert" className="banner" data-tone="failed">
          <p>
            <AlertTriangle aria-hidden="true" />
            <strong>本机缺少必要依赖：{missingTools.join('、')}</strong>
          </p>
          <p>下载和封装视频需要本机的 yt-dlp 和 ffmpeg。在设置里可以看到安装方法，或填写它们的路径。</p>
          <Button onClick={onNavigateSettings}>
            前往设置
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      )}

      <section aria-label="解析链接" className="link-bar">
        <form onSubmit={(event) => event.preventDefault()}>
          <Field invalid={inspectError ? true : undefined}>
            <FieldLabel>YouTube 视频链接</FieldLabel>
            <FieldDescription>
              播放页、youtu.be 短链、Shorts 都可以；带播放列表的链接只解析当前这个视频。
            </FieldDescription>
            <Input
              type="text"
              placeholder="https://www.youtube.com/watch?v=…"
              value={urlInput}
              onValueChange={setUrlInput}
              autoComplete="off"
            />
            <Button
              type="submit"
              data-variant={video ? undefined : 'solid'}
              onClick={handleInspect}
              pendingAnnouncement="解析中"
            >
              <Search aria-hidden="true" />
              解析
            </Button>
            {inspectError && (
              <FieldError match>
                <span>{inspectError.message}</span> {inspectError.hint && <span>{inspectError.hint}</span>}
              </FieldError>
            )}
          </Field>
          {inspectError?.needsSettingsFix && (
            <Button onClick={onNavigateSettings}>
              前往设置
              <ArrowRight aria-hidden="true" />
            </Button>
          )}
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
          onStartDownload={handleStartDownload}
          onNavigateSettings={onNavigateSettings}
        />
      )}

      <JobList
        setupNeeded={missingTools.length > 0}
        onRequestDelete={setDeleteTargetJob}
        onNavigateSettings={onNavigateSettings}
      />

      <DeleteJobDialog job={deleteTargetJob} onClose={() => setDeleteTargetJob(null)} onConfirm={handleConfirmDelete} />
    </div>
  );
}
