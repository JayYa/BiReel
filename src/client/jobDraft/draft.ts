import { errorNoticeForCode, type ErrorNotice } from '../../shared/apiErrors.js';
import { type JobCommandRejection, translationKeyCheck } from '../../shared/jobLifecycle.js';
import { DEFAULT_DEEPSEEK_MODEL, type SourceVideo, type SubtitleTrack } from '../../shared/types.js';
import { type BiReelApiClient, errorNotice } from '../api.js';
import type { AppStore, AppStoreSnapshot } from '../appStore/index.js';

export const NO_SUBTITLE_VALUE = 'none';

export interface JobDraftPreview {
  readonly inspectionId: number;
  readonly video: SourceVideo;
  readonly selectedQualityHeight: string;
  readonly selectedSubtitleId: string;
  readonly selectedTrack: SubtitleTrack | null;
  readonly missingApiKey: JobCommandRejection | null;
  readonly deepseekModel: string;
  readonly downloadRootLabel: string;
  readonly submitError: ErrorNotice | null;
}

export interface JobDraftSnapshot {
  readonly urlInput: string;
  readonly inspectError: ErrorNotice | null;
  readonly preview: JobDraftPreview | null;
}

export interface JobDraft {
  getSnapshot: () => JobDraftSnapshot;
  subscribe: (listener: () => void) => () => void;
  dispose: () => void;
  setUrlInput: (value: string) => void;
  inspect: () => Promise<void>;
  selectQualityHeight: (value: string) => void;
  selectSubtitleId: (value: string) => void;
  submit: () => Promise<void>;
}

export type JobDraftStore = Pick<AppStore, 'getSnapshot' | 'subscribe' | 'createJob'>;
export type JobDraftApi = Pick<BiReelApiClient, 'inspectVideo'>;

export interface JobDraftOptions {
  appStore: JobDraftStore;
  api: JobDraftApi;
}

function resolveSelectedTrack(video: SourceVideo, selectedSubtitleId: string): SubtitleTrack | null {
  if (selectedSubtitleId === NO_SUBTITLE_VALUE) return null;
  return video.subtitleTracks.find((track) => track.id === selectedSubtitleId) ?? null;
}

function storeDerived(storeSnapshot: AppStoreSnapshot, selectedTrack: SubtitleTrack | null) {
  return {
    missingApiKey: translationKeyCheck(selectedTrack, storeSnapshot.translationConfigured),
    deepseekModel: storeSnapshot.settings?.deepseek.model || DEFAULT_DEEPSEEK_MODEL,
    downloadRootLabel: storeSnapshot.settings?.defaultDownloadDir ?? '默认下载目录',
  };
}

function buildPreview(inspectionId: number, video: SourceVideo, storeSnapshot: AppStoreSnapshot): JobDraftPreview {
  const selectedQualityHeight = video.defaultQualityHeight !== null ? String(video.defaultQualityHeight) : '';
  const selectedSubtitleId = video.defaultSubtitleTrackId ?? NO_SUBTITLE_VALUE;
  const selectedTrack = resolveSelectedTrack(video, selectedSubtitleId);
  return {
    inspectionId,
    video,
    selectedQualityHeight,
    selectedSubtitleId,
    selectedTrack,
    ...storeDerived(storeSnapshot, selectedTrack),
    submitError: null,
  };
}

function rejectionsEqual(a: JobCommandRejection | null, b: JobCommandRejection | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.code === b.code && a.message === b.message;
}

export function createJobDraft({ appStore, api }: JobDraftOptions): JobDraft {
  const listeners = new Set<() => void>();
  let snapshot: JobDraftSnapshot = {
    urlInput: '',
    inspectError: null,
    preview: null,
  };
  let disposed = false;
  let inspectRevision = 0;
  let appliedInspectionId = 0;

  const emit = () => {
    if (disposed) return;
    for (const listener of listeners) listener();
  };

  const update = (next: JobDraftSnapshot) => {
    snapshot = next;
    emit();
  };

  const syncFromStore = () => {
    if (disposed || !snapshot.preview) return;
    const current = snapshot.preview;
    const derived = storeDerived(appStore.getSnapshot(), current.selectedTrack);
    const clearResolvedKeyError = current.missingApiKey !== null && derived.missingApiKey === null;
    const nextSubmitError = clearResolvedKeyError ? null : current.submitError;
    if (
      rejectionsEqual(current.missingApiKey, derived.missingApiKey) &&
      current.deepseekModel === derived.deepseekModel &&
      current.downloadRootLabel === derived.downloadRootLabel &&
      current.submitError === nextSubmitError
    ) {
      return;
    }
    update({
      ...snapshot,
      preview: {
        ...current,
        ...derived,
        submitError: nextSubmitError,
      },
    });
  };

  const unsubscribeStore = appStore.subscribe(syncFromStore);

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose: () => {
      disposed = true;
      unsubscribeStore();
      listeners.clear();
    },
    setUrlInput: (value) => {
      if (snapshot.urlInput === value && snapshot.inspectError === null) return;
      update({ ...snapshot, urlInput: value, inspectError: null });
    },
    inspect: async () => {
      inspectRevision += 1;
      const requestRevision = inspectRevision;
      const trimmed = snapshot.urlInput.trim();
      if (!trimmed) {
        update({
          ...snapshot,
          inspectError: errorNoticeForCode(undefined, '请输入 YouTube 视频链接'),
        });
        return;
      }

      if (snapshot.inspectError !== null) {
        update({ ...snapshot, inspectError: null });
      }

      try {
        const video = await api.inspectVideo(trimmed);
        if (disposed || requestRevision !== inspectRevision) return;
        appliedInspectionId += 1;
        update({
          ...snapshot,
          inspectError: null,
          preview: buildPreview(appliedInspectionId, video, appStore.getSnapshot()),
        });
      } catch (err) {
        if (disposed || requestRevision !== inspectRevision) return;
        update({
          ...snapshot,
          inspectError: errorNotice(err, '解析视频信息失败，请稍后重试'),
        });
      }
    },
    selectQualityHeight: (value) => {
      const current = snapshot.preview;
      if (!current) return;
      if (current.selectedQualityHeight === value && current.submitError === null) return;
      update({
        ...snapshot,
        preview: {
          ...current,
          selectedQualityHeight: value,
          submitError: null,
        },
      });
    },
    selectSubtitleId: (value) => {
      const current = snapshot.preview;
      if (!current) return;
      const selectedTrack = resolveSelectedTrack(current.video, value);
      const derived = storeDerived(appStore.getSnapshot(), selectedTrack);
      update({
        ...snapshot,
        preview: {
          ...current,
          selectedSubtitleId: value,
          selectedTrack,
          ...derived,
          submitError: null,
        },
      });
    },
    submit: async () => {
      const current = snapshot.preview;
      if (!current) return;
      const qualityHeight = Number(current.selectedQualityHeight);
      if (!current.selectedQualityHeight || !Number.isFinite(qualityHeight) || qualityHeight <= 0) {
        return;
      }
      if (current.missingApiKey) {
        update({
          ...snapshot,
          preview: {
            ...current,
            submitError: errorNoticeForCode(current.missingApiKey.code, current.missingApiKey.message),
          },
        });
        return;
      }
      if (current.submitError !== null) {
        update({
          ...snapshot,
          preview: { ...current, submitError: null },
        });
      }

      const submittedInspectionId = current.inspectionId;
      try {
        await appStore.createJob({
          video: current.video,
          qualityHeight,
          subtitleTrack: current.selectedTrack,
        });
      } catch (err) {
        if (disposed || snapshot.preview?.inspectionId !== submittedInspectionId) return;
        update({
          ...snapshot,
          preview: {
            ...snapshot.preview,
            submitError: errorNotice(err, '创建下载任务失败，请稍后重试'),
          },
        });
        return;
      }

      if (disposed || snapshot.preview?.inspectionId !== submittedInspectionId) return;
      update({
        urlInput: '',
        inspectError: null,
        preview: null,
      });
    },
  };
}
