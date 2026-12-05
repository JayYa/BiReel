import {
  type ApiErrorCode,
  type ErrorNotice,
  errorNoticeForCode,
  errorNoticeForYtDlpFailure,
  isApiErrorCode,
} from '../shared/apiErrors.js';
import { isRecord, type Guard } from '../shared/guards.js';
import {
  isCookiesTestResponse,
  isCustomTermsResponse,
  isDeepSeekTestResponse,
  isDeleteJobResponse,
  isHealthResponse,
  isJob,
  isJobsListResponse,
  isOpenCompanionExtensionFolderResponse,
  isOpenVideoFolderResponse,
  isPickFolderResponse,
  isPublicSettings,
  isSourceVideo,
  isYtDlpFailure,
} from '../shared/payloadGuards.js';
import type {
  CookiesTestRequest,
  CookiesTestResponse,
  CreateJobRequest,
  CustomTermInput,
  CustomTermsResponse,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  DeleteJobResponse,
  HealthResponse,
  InspectVideoResponse,
  Job,
  JobsListResponse,
  OpenCompanionExtensionFolderResponse,
  OpenVideoFolderResponse,
  PickFolderResponse,
  PublicSettings,
  SettingsUpdateInput,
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

export function errorNotice(err: unknown, fallbackMessage: string): ErrorNotice {
  if (err instanceof ApiRequestError && err.failure) {
    return errorNoticeForYtDlpFailure(err.failure);
  }
  if (err instanceof ApiRequestError) {
    return errorNoticeForCode(err.code, err.message);
  }
  return errorNoticeForCode(undefined, err instanceof Error ? err.message : fallbackMessage);
}

export interface BiReelApiClient {
  fetchHealth(): Promise<HealthResponse>;
  fetchSettings(): Promise<PublicSettings>;
  updateSettings(patch: SettingsUpdateInput): Promise<PublicSettings>;
  pickFolder(initialDir?: string): Promise<PickFolderResponse>;
  testDeepSeek(payload: DeepSeekTestRequest): Promise<DeepSeekTestResponse>;
  inspectVideo(url: string): Promise<InspectVideoResponse>;
  markCookieMigrationNoticeSeen(): Promise<PublicSettings>;
  testCookies(payload: CookiesTestRequest): Promise<CookiesTestResponse>;
  fetchCustomTerms(options?: { signal?: AbortSignal }): Promise<CustomTermsResponse>;
  addCustomTerm(version: number, term: CustomTermInput): Promise<CustomTermsResponse>;
  updateCustomTerm(version: number, id: string, term: CustomTermInput): Promise<CustomTermsResponse>;
  deleteCustomTerm(version: number, id: string): Promise<CustomTermsResponse>;
  fetchJobs(): Promise<JobsListResponse>;
  createJob(payload: CreateJobRequest): Promise<Job>;
  cancelJob(jobId: string): Promise<Job>;
  retryJobDownload(jobId: string): Promise<Job>;
  retryJobTranslation(jobId: string): Promise<Job>;
  deleteJob(jobId: string, options?: { deleteFiles?: boolean }): Promise<DeleteJobResponse>;
  openVideoFolder(jobId: string): Promise<OpenVideoFolderResponse>;
  openCompanionExtensionFolder(): Promise<OpenCompanionExtensionFolderResponse>;
  getEventsUrl(): string;
}

export const MALFORMED_RESPONSE_MESSAGE = '服务器返回的数据格式异常，请刷新页面后重试';

async function parseJsonResponse<T>(response: Response, isExpected: Guard<T>): Promise<T> {
  const text = await response.text();
  const data: unknown = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const body = isRecord(data) ? data : {};
    const errorMessage = typeof body.error === 'string' ? body.error : `请求失败（HTTP ${response.status}）`;
    throw new ApiRequestError(errorMessage, {
      code: isApiErrorCode(body.code) ? body.code : undefined,
      failure: isYtDlpFailure(body.failure) ? body.failure : undefined,
    });
  }
  if (!isExpected(data)) {
    throw new ApiRequestError(MALFORMED_RESPONSE_MESSAGE);
  }
  return data;
}

export function createApiClient(baseUrl = ''): BiReelApiClient {
  const prefix = baseUrl.replace(/\/+$/, '');

  return {
    async fetchHealth() {
      const res = await fetch(`${prefix}/api/health`);
      return parseJsonResponse(res, isHealthResponse);
    },

    async fetchSettings() {
      const res = await fetch(`${prefix}/api/settings`);
      return parseJsonResponse(res, isPublicSettings);
    },

    async updateSettings(patch) {
      const res = await fetch(`${prefix}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      return parseJsonResponse(res, isPublicSettings);
    },

    async pickFolder(initialDir) {
      const res = await fetch(`${prefix}/api/settings/pick-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(initialDir ? { initialDir } : {}),
      });
      return parseJsonResponse(res, isPickFolderResponse);
    },

    async testDeepSeek(payload) {
      const res = await fetch(`${prefix}/api/settings/deepseek/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return parseJsonResponse(res, isDeepSeekTestResponse);
    },

    async inspectVideo(url) {
      const res = await fetch(`${prefix}/api/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      return parseJsonResponse(res, isSourceVideo);
    },

    async markCookieMigrationNoticeSeen() {
      const res = await fetch(`${prefix}/api/settings/cookie-migration-notice/seen`, {
        method: 'POST',
      });
      return parseJsonResponse(res, isPublicSettings);
    },

    async testCookies(payload) {
      const res = await fetch(`${prefix}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return parseJsonResponse(res, isCookiesTestResponse);
    },

    async fetchCustomTerms(options) {
      const res = await fetch(`${prefix}/api/custom-terms`, { signal: options?.signal });
      return parseJsonResponse(res, isCustomTermsResponse);
    },

    async addCustomTerm(version, term) {
      const res = await fetch(`${prefix}/api/custom-terms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, term }),
      });
      return parseJsonResponse(res, isCustomTermsResponse);
    },

    async updateCustomTerm(version, id, term) {
      const res = await fetch(`${prefix}/api/custom-terms/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, term }),
      });
      return parseJsonResponse(res, isCustomTermsResponse);
    },

    async deleteCustomTerm(version, id) {
      const res = await fetch(`${prefix}/api/custom-terms/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version }),
      });
      return parseJsonResponse(res, isCustomTermsResponse);
    },

    async fetchJobs() {
      const res = await fetch(`${prefix}/api/jobs`);
      return parseJsonResponse(res, isJobsListResponse);
    },

    async createJob(payload) {
      const res = await fetch(`${prefix}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return parseJsonResponse(res, isJob);
    },

    async cancelJob(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
      });
      return parseJsonResponse(res, isJob);
    },

    async retryJobDownload(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/retry-download`, {
        method: 'POST',
      });
      return parseJsonResponse(res, isJob);
    },

    async retryJobTranslation(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/retry-translation`, {
        method: 'POST',
      });
      return parseJsonResponse(res, isJob);
    },

    async deleteJob(jobId, options) {
      const deleteFiles = Boolean(options?.deleteFiles);
      const query = deleteFiles ? '?deleteFiles=true' : '?deleteFiles=false';
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}${query}`, {
        method: 'DELETE',
      });
      return parseJsonResponse(res, isDeleteJobResponse);
    },

    async openVideoFolder(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/open-folder`, {
        method: 'POST',
      });
      return parseJsonResponse(res, isOpenVideoFolderResponse);
    },

    async openCompanionExtensionFolder() {
      const res = await fetch(`${prefix}/api/extension/open-folder`, { method: 'POST' });
      return parseJsonResponse(res, isOpenCompanionExtensionFolderResponse);
    },

    getEventsUrl() {
      return `${prefix}/api/events`;
    },
  };
}
