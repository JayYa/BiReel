import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { AlertTriangle, ArrowRight, Search } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Job, SourceVideo } from '../../shared/types.js';
import { errorNoticeForCode, type ErrorNotice } from '../../shared/apiErrors.js';
import { errorNotice } from '../api.js';
import { useAppStore, useAppStoreSnapshot } from '../appStore/index.js';
import { DeleteJobDialog } from './workbench/DeleteJobDialog.js';
import { JobList } from './workbench/JobList.js';
import { VideoPreviewCard } from './workbench/VideoPreviewCard.js';
import { ButtonIcon } from './ButtonIcon.js';

export interface WorkbenchPageProps {
  onNavigateSettings: () => void;
}

export function WorkbenchPage({ onNavigateSettings }: WorkbenchPageProps) {
  const store = useAppStore();
  const { environmentCheck } = useAppStoreSnapshot();
  const [urlInput, setUrlInput] = useState('');
  const [inspectError, setInspectError] = useState<ErrorNotice | null>(null);
  const [deleteTargetJob, setDeleteTargetJob] = useState<Job | null>(null);
  const [inspected, setInspected] = useState<{ inspectionId: number; video: SourceVideo } | null>(null);
  const latestInspectionId = useRef(0);

  const missingTools: string[] = [];
  if (environmentCheck && !environmentCheck.ytDlp.available) missingTools.push('yt-dlp');
  if (environmentCheck && !environmentCheck.ffmpeg.available) missingTools.push('ffmpeg');

  const handleInspect = async () => {
    setInspectError(null);

    const trimmed = urlInput.trim();
    if (!trimmed) {
      setInspectError(errorNoticeForCode(undefined, '请输入 YouTube 视频链接'));
      return;
    }

    try {
      const video = await store.inspectVideo(trimmed);
      latestInspectionId.current += 1;
      setInspected({ inspectionId: latestInspectionId.current, video });
    } catch (err) {
      setInspectError(errorNotice(err, '解析视频信息失败，请稍后重试'));
    }
  };

  const handleJobCreated = (inspectionId: number) => {
    if (inspectionId !== latestInspectionId.current) return;
    setInspected(null);
    setUrlInput('');
  };

  const handleConfirmDelete = async (options: { deleteFiles: boolean }) => {
    if (!deleteTargetJob) {
      return;
    }
    await store.deleteJob(deleteTargetJob.id, options);
  };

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
              data-variant={inspected ? undefined : 'solid'}
              onClick={handleInspect}
              pendingAnnouncement="解析中"
            >
              <ButtonIcon icon={Search} />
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

      {inspected && (
        <VideoPreviewCard
          key={inspected.inspectionId}
          video={inspected.video}
          onJobCreated={() => handleJobCreated(inspected.inspectionId)}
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
