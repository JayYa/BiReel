import {
  type ApiErrorCode,
  type ErrorNotice,
  errorNoticeForCode,
  errorNoticeForYtDlpFailure,
  isApiErrorCode,
} from '../shared/apiErrors.js';
import { isRecord, type Guard } from '../shared/guards.js';
import {
  isAppSseEvent,
  isCookiesTestResponse,
  isDeepSeekTestResponse,
  isDeleteJobResponse,
  isEnvironmentCheckResult,
  isJob,
  isJobsListResponse,
  isOpenCompanionExtensionFolderResponse,
  isOpenVideoFolderResponse,
  isPickFolderResponse,
  isPublicSettings,
  isToolUpdateSnapshot,
  isToolUpdateStateResponse,
  isYtDlpFailure,
} from '../shared/payloadGuards.js';
import type {
  AppSseEvent,
  CookiesTestRequest,
  CookiesTestResponse,
  CreateJobRequest,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  DeleteJobResponse,
  EnvironmentCheckResult,
  Job,
  JobsListResponse,
  ManagedBinaryName,
  OpenCompanionExtensionFolderResponse,
  OpenVideoFolderResponse,
  PickFolderResponse,
  PublicSettings,
  SettingsUpdateInput,
  StartDownloadRequest,
  ToolUpdateSnapshot,
  ToolUpdateStateResponse,
  YtDlpFailure,
} from '../shared/types.js';

export class ApiRequestError extends Error {
  readonly code: ApiErrorCode | undefined;
  readonly failure: YtDlpFailure | undefined;

  constructor(message: string, options: { code?: ApiErrorCode; failure?: YtDlpFailure } = {}) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = options.code;
    this.failure = options.failure;
  }
}

export function errorMessage(err: unknown, fallback: string): string {
  return Error.isError(err) ? err.message.trim() || fallback : fallback;
}

export function errorNotice(err: unknown, fallbackMessage: string): ErrorNotice {
  const requestError = err instanceof ApiRequestError ? err : undefined;
  if (requestError?.failure) {
    const notice = errorNoticeForYtDlpFailure(requestError.failure);
    return { ...notice, message: notice.message.trim() || fallbackMessage };
  }
  return errorNoticeForCode(requestError?.code, errorMessage(err, fallbackMessage));
}

export interface BiReelApiClient {
  fetchEnvironmentCheck(options: { refresh: boolean }): Promise<EnvironmentCheckResult>;
  fetchToolUpdate(): Promise<ToolUpdateStateResponse>;
  startToolUpdate(tool: ManagedBinaryName): Promise<ToolUpdateSnapshot>;
  cancelToolUpdate(): Promise<ToolUpdateSnapshot>;
  fetchSettings(): Promise<PublicSettings>;
  updateSettings(patch: SettingsUpdateInput): Promise<PublicSettings>;
  pickFolder(initialDir?: string): Promise<PickFolderResponse>;
  warmupFolderPicker(): Promise<void>;
  testDeepSeek(payload: DeepSeekTestRequest): Promise<DeepSeekTestResponse>;
  markCookieMigrationNoticeSeen(): Promise<PublicSettings>;
  testCookies(payload: CookiesTestRequest): Promise<CookiesTestResponse>;
  fetchJobs(): Promise<JobsListResponse>;
  createJob(payload: CreateJobRequest): Promise<Job>;
  startDownload(jobId: string, request: StartDownloadRequest): Promise<Job>;
  cancelJob(jobId: string): Promise<Job | null>;
  retryJobInspection(jobId: string): Promise<Job>;
  retryJobDownload(jobId: string): Promise<Job>;
  exportJob(jobId: string, revision: number): Promise<Job>;
  retryJobTranslation(jobId: string): Promise<Job>;
  deleteJob(jobId: string, options?: { deleteFiles?: boolean }): Promise<DeleteJobResponse>;
  openVideoFolder(jobId: string): Promise<OpenVideoFolderResponse>;
  openCompanionExtensionFolder(): Promise<OpenCompanionExtensionFolderResponse>;
  subscribeToEvents(onEvent: (event: AppSseEvent) => void): () => void;
}

export const MALFORMED_RESPONSE_MESSAGE = '服务器返回的数据格式异常，请刷新页面后重试';

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function parseJsonResponse<T>(response: Response, isExpected: Guard<T>): Promise<T> {
  const data = parseJson(await response.text());
  if (!response.ok) {
    const body = isRecord(data) ? data : {};
    throw new ApiRequestError(typeof body.error === 'string' ? body.error : `请求失败（HTTP ${response.status}）`, {
      code: isApiErrorCode(body.code) ? body.code : undefined,
      failure: isYtDlpFailure(body.failure) ? body.failure : undefined,
    });
  }
  if (!isExpected(data)) throw new ApiRequestError(MALFORMED_RESPONSE_MESSAGE);
  return data;
}

export function createApiClient(baseUrl = '', options?: { EventSource?: typeof EventSource }): BiReelApiClient {
  const prefix = baseUrl.replace(/\/+$/, '');
  const json = <T>(path: string, guard: Guard<T>, method?: string, body?: unknown) =>
    fetch(`${prefix}${path}`, {
      ...(method ? { method } : {}),
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    }).then((res) => parseJsonResponse(res, guard));
  const jobPath = (jobId: string, suffix = '') => `/api/jobs/${encodeURIComponent(jobId)}${suffix}`;

  return {
    fetchEnvironmentCheck: ({ refresh }) =>
      json(`/api/environment-check${refresh ? '?refresh=1' : ''}`, isEnvironmentCheckResult),
    fetchToolUpdate: () => json('/api/environment-check/update', isToolUpdateStateResponse),
    startToolUpdate: (tool) => json('/api/environment-check/update', isToolUpdateSnapshot, 'POST', { tool }),
    cancelToolUpdate: () => json('/api/environment-check/update/cancel', isToolUpdateSnapshot, 'POST'),
    fetchSettings: () => json('/api/settings', isPublicSettings),
    updateSettings: (patch) => json('/api/settings', isPublicSettings, 'PUT', patch),
    pickFolder: (initialDir) =>
      json('/api/settings/pick-folder', isPickFolderResponse, 'POST', initialDir ? { initialDir } : {}),
    warmupFolderPicker: async () => {
      await fetch(`${prefix}/api/settings/pick-folder/warmup`, { method: 'POST' });
    },
    testDeepSeek: (payload) => json('/api/settings/deepseek/test', isDeepSeekTestResponse, 'POST', payload),
    markCookieMigrationNoticeSeen: () => json('/api/settings/cookie-migration-notice/seen', isPublicSettings, 'POST'),
    testCookies: (payload) => json('/api/settings/cookies/test', isCookiesTestResponse, 'POST', payload),
    fetchJobs: () => json('/api/jobs', isJobsListResponse),
    createJob: (payload) => json('/api/jobs', isJob, 'POST', payload),
    startDownload: (jobId, payload) => json(jobPath(jobId, '/start-download'), isJob, 'POST', payload),
    cancelJob: async (jobId) => {
      const res = await fetch(`${prefix}${jobPath(jobId, '/cancel')}`, { method: 'POST' });
      return res.status === 204 ? null : parseJsonResponse(res, isJob);
    },
    retryJobInspection: (jobId) => json(jobPath(jobId, '/retry-inspection'), isJob, 'POST'),
    retryJobDownload: (jobId) => json(jobPath(jobId, '/retry-download'), isJob, 'POST'),
    exportJob: (jobId, revision) => json(jobPath(jobId, '/export'), isJob, 'POST', { revision }),
    retryJobTranslation: (jobId) => json(jobPath(jobId, '/retry-translation'), isJob, 'POST'),
    deleteJob: (jobId, options) =>
      json(`${jobPath(jobId)}?deleteFiles=${Boolean(options?.deleteFiles)}`, isDeleteJobResponse, 'DELETE'),
    openVideoFolder: (jobId) => json(jobPath(jobId, '/open-folder'), isOpenVideoFolderResponse, 'POST'),
    openCompanionExtensionFolder: () =>
      json('/api/extension/open-folder', isOpenCompanionExtensionFolderResponse, 'POST'),
    subscribeToEvents(onEvent) {
      const Source = options?.EventSource ?? globalThis.EventSource;
      const source = new Source(prefix + '/api/events');
      const types = ['snapshot', 'job_updated', 'job_deleted', 'tool_update'] as const;
      function receive(event: Event) {
        if (!('data' in event) || typeof event.data !== 'string') return;
        const data = parseJson(event.data);
        if (isAppSseEvent(data)) onEvent(data);
      }
      for (const type of types) source.addEventListener(type, receive);
      return () => {
        for (const type of types) source.removeEventListener(type, receive);
        source.close();
      };
    },
  };
}
