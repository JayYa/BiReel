import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogClose,
} from '@ui-sdk/react/alert-dialog';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldError } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { AlertTriangle, ArrowRight, Link2, Search } from 'lucide-react';
import { type ReactNode, useState, useRef, useEffect } from 'react';
import { useAppStore, useAppStoreSnapshot } from '../appStore/index.js';
import type { ErrorNotice } from '../../shared/apiErrors.js';
import { ButtonIcon } from './ButtonIcon.js';
import { normalizeYouTubeUrl } from '../../shared/youtubeUrl.js';
import { locateJob } from './workbench/locateJob.js';
import { JobList } from './workbench/JobList.js';

export interface WorkbenchPageProps {
  children?: ReactNode;
  onNavigateSettings: () => void;
}

export function WorkbenchPage({ onNavigateSettings, children }: WorkbenchPageProps) {
  const store = useAppStore();
  const { environmentCheck, jobsLoaded, jobs } = useAppStoreSnapshot();
  const [urlInput, setUrlInput] = useState('');
  const [inspectError, setInspectError] = useState<ErrorNotice | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);
  const [requests, setRequests] = useState<{ id: number; url: string; error?: ErrorNotice }[]>([]);
  const [existingId, setExistingId] = useState<string>();

  const existing = jobs.find((job) => job.id === existingId);
  const [confirmation, setConfirmation] = useState<{ url: string; retryId?: number }>();
  function edit(url: string) {
    setUrlInput(url);
    setInspectError(null);
    setExistingId(undefined);
    input.current?.focus();
    input.current?.setSelectionRange(url.length, url.length);
  }
  useEffect(() => {
    function paste(event: ClipboardEvent) {
      const field = input.current;
      if (
        !field ||
        field.closest('[hidden], [inert]') ||
        event.defaultPrevented ||
        document.querySelector('[role="alertdialog"], [role="dialog"], [role="listbox"], dialog[open]') ||
        (event.target instanceof Element &&
          event.target.closest('input, textarea, select, [contenteditable], [role="textbox"]'))
      )
        return;
      const url = event.clipboardData?.getData('text/plain').trim();
      if (!url || field.value) return;
      try {
        normalizeYouTubeUrl(url);
      } catch {
        return;
      }
      event.preventDefault();
      edit(url);
    }
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, []);
  function dismiss(id: number) {
    setRequests((rows) => rows.filter((row) => row.id !== id));
  }
  function submit(url = urlInput, retryId?: number, confirmed = false) {
    const result = store.submitInspection(url, { confirmRepeat: confirmed });
    if (result.kind === 'not_ready') return;
    setExistingId(undefined);
    if (result.kind === 'invalid_url') {
      setInspectError(result.error);
      return;
    }
    if (result.kind === 'needs_repeat_confirmation') {
      setConfirmation({ url, retryId });
      return;
    }
    if (retryId === undefined) {
      setUrlInput('');
      setInspectError(null);
    }
    const id = retryId ?? ++nextId.current;
    setRequests((rows) => [{ id, url }, ...rows.filter((row) => row.id !== id)]);
    result.promise
      .then((outcome) => {
        if (scrollArea.current && (!outcome.ok || !outcome.reused)) scrollArea.current.scrollTop = 0;
        if (!outcome.ok) {
          setRequests((rows) => rows.map((row) => (row.id === id ? { ...row, error: outcome.error } : row)));
          return;
        }
        dismiss(id);
        if (outcome.reused) setExistingId(outcome.job.id);
      })
      .catch((err: unknown) => reportError(err));
  }

  const missingTools: string[] = [];
  if (environmentCheck && !environmentCheck.ytDlp.available) missingTools.push('yt-dlp');
  if (environmentCheck && !environmentCheck.ffmpeg.available) missingTools.push('ffmpeg');

  return (
    <div className="workbench">
      <h1 className="visually-hidden">工作台</h1>
      <section aria-label="解析链接" className="link-bar">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <Field invalid={inspectError ? true : undefined}>
            <div className="link-entry">
              <Link2 aria-hidden="true" />
              <Input
                aria-label="YouTube 视频链接"
                ref={input}
                type="text"
                placeholder="粘贴 YouTube 视频链接"
                value={urlInput}
                onValueChange={(value) => {
                  setExistingId(undefined);
                  setUrlInput(value);
                  setInspectError(null);
                }}
                autoComplete="off"
              />
              <Button
                disabled={!jobsLoaded}
                type="submit"
                data-variant="solid"
                data-creating={requests.some((row) => !row.error) ? '' : undefined}
              >
                <ButtonIcon icon={Search} />
                解析
              </Button>
            </div>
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
        {existing && (
          <div className="submission" role="status">
            <span>已在任务中 · {existing.title || existing.videoId}</span>
            <Button
              onClick={() => {
                locateJob(existing.id);
                setExistingId(undefined);
              }}
            >
              查看
            </Button>
          </div>
        )}
      </section>
      <div className="task-scroll" ref={scrollArea}>
        {children}
        {requests.map(({ id, url, error }) =>
          error ? (
            <div key={id} className="submission" role="alert">
              <span>
                {error.message} {error.hint}
                <small>{url}</small>
              </span>
              {error.needsSettingsFix && <Button onClick={onNavigateSettings}>前往设置</Button>}
              <Button onClick={() => submit(url, id)}>重试</Button>
              <Button
                disabled={Boolean(urlInput && urlInput !== url)}
                title={urlInput && urlInput !== url ? '先提交或清空正在输入的链接' : undefined}
                onClick={() => {
                  edit(url);
                  dismiss(id);
                }}
              >
                编辑链接
              </Button>
              <Button data-variant="ghost" onClick={() => dismiss(id)}>
                关闭
              </Button>
            </div>
          ) : (
            <span key={id} className="visually-hidden" role="status">
              正在创建任务… {url}
            </span>
          ),
        )}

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

        <JobList setupNeeded={missingTools.length > 0} onNavigateSettings={onNavigateSettings} />
      </div>
      <AlertDialog
        open={Boolean(confirmation)}
        onOpenChange={(open) => {
          if (!open) setConfirmation(undefined);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <div data-slot="stack">
            <AlertDialogTitle>已有下载任务，是否再次下载</AlertDialogTitle>
            <AlertDialogDescription>将重新解析视频，已有任务会保留。</AlertDialogDescription>
          </div>
          <div data-slot="row">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              data-variant="solid"
              value="confirm"
              onClick={() => confirmation && submit(confirmation.url, confirmation.retryId, true)}
            >
              再次下载
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
