import type { BiReelApiClient } from '../../src/client/api.js';
import { isInspectionStatus } from '../../src/shared/jobLifecycle.js';
import type {
  AppSseEvent,
  EnvironmentCheckResult,
  Job,
  JobStatus,
  PublicSettings,
  SourceVideo,
  ToolCheck,
} from '../../src/shared/types.js';

export interface GatedCall<Args extends unknown[], T> {
  args: Args;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export interface GatedMethod<Args extends unknown[], T> {
  fn: (...args: Args) => Promise<T>;
  calls: GatedCall<Args, T>[];
  last: () => GatedCall<Args, T>;
}

function gated<Args extends unknown[], T>(): GatedMethod<Args, T> {
  const calls: GatedCall<Args, T>[] = [];
  return {
    calls,
    fn: (...args) => {
      const { promise, resolve, reject } = Promise.withResolvers<T>();
      calls.push({ args, resolve, reject });
      return promise;
    },
    last: () => {
      const call = calls.at(-1);
      if (!call) throw new Error('expected the API method to have been called');
      return call;
    },
  };
}

type GatedApi = {
  [K in Exclude<keyof BiReelApiClient, 'getEventsUrl'>]: GatedMethod<
    Parameters<BiReelApiClient[K]>,
    Awaited<ReturnType<BiReelApiClient[K]>>
  >;
};

export const FAKE_EVENTS_URL = 'http://bireel.test/api/events';

export function createGatedApi(): GatedApi & { client: BiReelApiClient } {
  const gates: GatedApi = {
    fetchEnvironmentCheck: gated(),
    fetchToolUpdate: gated(),
    startToolUpdate: gated(),
    cancelToolUpdate: gated(),
    fetchSettings: gated(),
    updateSettings: gated(),
    pickFolder: gated(),
    warmupFolderPicker: gated(),
    testDeepSeek: gated(),
    startDownload: gated(),
    markCookieMigrationNoticeSeen: gated(),
    testCookies: gated(),
    fetchJobs: gated(),
    createJob: gated(),
    cancelJob: gated(),
    retryJobInspection: gated(),
    retryJobDownload: gated(),
    exportJob: gated(),
    retryJobTranslation: gated(),
    deleteJob: gated(),
    openVideoFolder: gated(),
    openCompanionExtensionFolder: gated(),
  };
  const client: BiReelApiClient = {
    fetchEnvironmentCheck: gates.fetchEnvironmentCheck.fn,
    fetchToolUpdate: gates.fetchToolUpdate.fn,
    startToolUpdate: gates.startToolUpdate.fn,
    cancelToolUpdate: gates.cancelToolUpdate.fn,
    fetchSettings: gates.fetchSettings.fn,
    updateSettings: gates.updateSettings.fn,
    pickFolder: gates.pickFolder.fn,
    warmupFolderPicker: gates.warmupFolderPicker.fn,
    testDeepSeek: gates.testDeepSeek.fn,
    startDownload: gates.startDownload.fn,
    markCookieMigrationNoticeSeen: gates.markCookieMigrationNoticeSeen.fn,
    testCookies: gates.testCookies.fn,
    fetchJobs: gates.fetchJobs.fn,
    createJob: gates.createJob.fn,
    cancelJob: gates.cancelJob.fn,
    retryJobInspection: gates.retryJobInspection.fn,
    retryJobDownload: gates.retryJobDownload.fn,
    exportJob: gates.exportJob.fn,
    retryJobTranslation: gates.retryJobTranslation.fn,
    deleteJob: gates.deleteJob.fn,
    openVideoFolder: gates.openVideoFolder.fn,
    openCompanionExtensionFolder: gates.openCompanionExtensionFolder.fn,
    getEventsUrl: () => FAKE_EVENTS_URL,
  };
  return { ...gates, client };
}

export interface FakeJobEvents {
  subscribe: (eventsUrl: string, onEvent: (event: AppSseEvent) => void) => () => void;
  emit: (event: AppSseEvent) => void;
  subscribedUrls: string[];
  isOpen: () => boolean;
}

export function createFakeJobEvents(): FakeJobEvents {
  const subscribedUrls: string[] = [];
  let listener: ((event: AppSseEvent) => void) | null = null;
  return {
    subscribedUrls,
    subscribe: (eventsUrl, onEvent) => {
      subscribedUrls.push(eventsUrl);
      listener = onEvent;
      return () => {
        listener = null;
      };
    },
    emit: (event) => listener?.(event),
    isOpen: () => listener !== null,
  };
}

export function makeSettings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return {
    defaultDownloadDir: '/downloads',
    dataDir: '/data',
    deepseek: {
      hasApiKey: true,
      apiKeyMasked: 'sk-****',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
    },
    translationConfigured: true,
    binaries: { ytDlpPath: '', ffmpegPath: '' },
    cookieSource: { mode: 'none' },
    syncedCookies: null,
    cookieMigrationNotice: false,
    ...overrides,
  };
}

function makeToolCheck(version: string): ToolCheck {
  return {
    available: true,
    version,
    resolvedPath: '/usr/bin/tool',
    customPath: '',
    installSource: { kind: 'system', label: '系统包管理器' },
    installCommand: null,
    installInstruction: '',
    installHint: '',
    outdated: false,
    versionBaseline: null,
    canAutoUpdate: false,
    upgradeCommand: null,
    upgradeInstruction: '',
    upgradeNote: '',
  };
}

export function makeEnvironmentCheck(ytDlpVersion = '2026.01.01'): EnvironmentCheckResult {
  return {
    status: 'ready',
    platform: 'linux',
    ytDlp: makeToolCheck(ytDlpVersion),
    ffmpeg: { ...makeToolCheck('7.0'), assFilter: true },
    deepseek: { configured: true, model: 'deepseek-flash' },
  };
}

export function makeJob(id: string, status: JobStatus, revision: number, createdAt = '2026-01-01T00:00:00.000Z'): Job {
  const inspection = isInspectionStatus(status);
  return {
    id,
    videoId: 'jlVid000001',
    canonicalUrl: 'https://www.youtube.com/watch?v=jlVid000001',
    title: `Job ${id}`,
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 180,
    durationText: '03:00',
    qualityHeight: inspection ? 0 : 1080,
    qualityLabel: inspection ? '' : '1080p',
    orientation: 'landscape',
    subtitleTrack: null,
    status,
    downloadProgress: { percent: 0, speedText: null, totalSizeText: null, downloadedText: null, etaText: null },
    translationProgress: null,
    exportProgress: null,
    output: {
      videoFolder: '',
      baseFileName: '',
      videoFilePath: null,
      chineseSubtitlePath: null,
      sourceSubtitlePath: null,
      bilingualSubtitlePath: null,
      exportVideoPath: null,
    },
    errorMessage: null,
    createdAt,
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision,
  };
}

export function makeSourceVideo(overrides: Partial<SourceVideo> = {}): SourceVideo {
  return {
    videoId: 'vidDemo0001',
    canonicalUrl: 'https://www.youtube.com/watch?v=vidDemo0001',
    originalUrl: 'https://www.youtube.com/watch?v=vidDemo0001',
    strippedPlaylist: false,
    title: 'Preview Video',
    channel: 'Demo Channel',
    thumbnailUrl: null,
    durationSeconds: 60,
    durationText: '01:00',
    qualities: [
      {
        height: 1080,
        orientation: 'landscape',
        label: '1080p',
        fps: 30,
        estimatedSizeBytes: null,
        estimatedSizeText: null,
      },
      {
        height: 720,
        orientation: 'landscape',
        label: '720p',
        fps: 30,
        estimatedSizeBytes: null,
        estimatedSizeText: null,
      },
    ],
    defaultQualityHeight: 1080,
    subtitleTracks: [
      { id: 'manual:en', languageCode: 'en', languageName: 'English', origin: 'manual', isChinese: false },
      { id: 'auto:zh-Hans', languageCode: 'zh-Hans', languageName: '中文（简体）', origin: 'auto', isChinese: true },
    ],
    defaultSubtitleTrackId: 'manual:en',
    ...overrides,
  };
}

export function makeUnconfiguredTranslationSettings(): PublicSettings {
  return makeSettings({
    translationConfigured: false,
    deepseek: { hasApiKey: false, apiKeyMasked: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
  });
}
