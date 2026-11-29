import type {
  ApiErrorResponse,
  CookiesTestRequest,
  CookiesTestResponse,
  CookieUploadRequest,
  CreateJobRequest,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  DeleteJobResponse,
  HealthResponse,
  InspectVideoResponse,
  Job,
  JobsListResponse,
  OpenCompanionExtensionFolderResponse,
  OpenJobFolderResponse,
  PickFolderResponse,
  PublicSettings,
  SettingsUpdateInput,
} from '../shared/types.js';

export interface BiReelApiClient {
  fetchHealth(): Promise<HealthResponse>;
  fetchSettings(): Promise<PublicSettings>;
  updateSettings(patch: SettingsUpdateInput): Promise<PublicSettings>;
  pickFolder(initialDir?: string): Promise<PickFolderResponse>;
  testDeepSeek(payload: DeepSeekTestRequest): Promise<DeepSeekTestResponse>;
  inspectVideo(url: string): Promise<InspectVideoResponse>;
  uploadCookies(payload: CookieUploadRequest): Promise<PublicSettings>;
  clearCookies(): Promise<PublicSettings>;
  testCookies(payload: CookiesTestRequest): Promise<CookiesTestResponse>;
  fetchJobs(): Promise<JobsListResponse>;
  createJob(payload: CreateJobRequest): Promise<Job>;
  cancelJob(jobId: string): Promise<Job>;
  retryJobDownload(jobId: string): Promise<Job>;
  retryJobTranslation(jobId: string): Promise<Job>;
  deleteJob(jobId: string, options?: { deleteFiles?: boolean }): Promise<DeleteJobResponse>;
  openJobFolder(jobId: string): Promise<OpenJobFolderResponse>;
  openCompanionExtensionFolder(): Promise<OpenCompanionExtensionFolderResponse>;
  getEventsUrl(): string;
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  const data = text ? (JSON.parse(text) as T & Partial<ApiErrorResponse>) : ({} as T);
  if (!response.ok) {
    const errorMessage =
      typeof (data as Partial<ApiErrorResponse>).error === 'string'
        ? (data as Partial<ApiErrorResponse>).error!
        : `请求失败（HTTP ${response.status}）`;
    throw new Error(errorMessage);
  }
  return data;
}

export function createApiClient(baseUrl = ''): BiReelApiClient {
  const prefix = baseUrl.replace(/\/+$/, '');

  return {
    async fetchHealth() {
      const res = await fetch(`${prefix}/api/health`);
      return parseJsonResponse<HealthResponse>(res);
    },

    async fetchSettings() {
      const res = await fetch(`${prefix}/api/settings`);
      return parseJsonResponse<PublicSettings>(res);
    },

    async updateSettings(patch) {
      const res = await fetch(`${prefix}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      return parseJsonResponse<PublicSettings>(res);
    },

    async pickFolder(initialDir) {
      const res = await fetch(`${prefix}/api/settings/pick-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(initialDir ? { initialDir } : {}),
      });
      return parseJsonResponse<PickFolderResponse>(res);
    },

    async testDeepSeek(payload) {
      const res = await fetch(`${prefix}/api/settings/deepseek/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return parseJsonResponse<DeepSeekTestResponse>(res);
    },

    async inspectVideo(url) {
      const res = await fetch(`${prefix}/api/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      return parseJsonResponse<InspectVideoResponse>(res);
    },

    async uploadCookies(payload) {
      const res = await fetch(`${prefix}/api/settings/cookies/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return parseJsonResponse<PublicSettings>(res);
    },

    async clearCookies() {
      const res = await fetch(`${prefix}/api/settings/cookies`, {
        method: 'DELETE',
      });
      return parseJsonResponse<PublicSettings>(res);
    },

    async testCookies(payload) {
      const res = await fetch(`${prefix}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return parseJsonResponse<CookiesTestResponse>(res);
    },

    async fetchJobs() {
      const res = await fetch(`${prefix}/api/jobs`);
      return parseJsonResponse<JobsListResponse>(res);
    },

    async createJob(payload) {
      const res = await fetch(`${prefix}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return parseJsonResponse<Job>(res);
    },

    async cancelJob(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
      });
      return parseJsonResponse<Job>(res);
    },

    async retryJobDownload(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/retry-download`, {
        method: 'POST',
      });
      return parseJsonResponse<Job>(res);
    },

    async retryJobTranslation(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/retry-translation`, {
        method: 'POST',
      });
      return parseJsonResponse<Job>(res);
    },

    async deleteJob(jobId, options) {
      const deleteFiles = Boolean(options?.deleteFiles);
      const query = deleteFiles ? '?deleteFiles=true' : '?deleteFiles=false';
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}${query}`, {
        method: 'DELETE',
      });
      return parseJsonResponse<DeleteJobResponse>(res);
    },

    async openJobFolder(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/open-folder`, {
        method: 'POST',
      });
      return parseJsonResponse<OpenJobFolderResponse>(res);
    },

    async openCompanionExtensionFolder() {
      const res = await fetch(`${prefix}/api/extension/open-folder`, { method: 'POST' });
      return parseJsonResponse<OpenCompanionExtensionFolderResponse>(res);
    },

    getEventsUrl() {
      return `${prefix}/api/events`;
    },
  };
}
