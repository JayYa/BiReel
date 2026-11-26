import type {
  ApiErrorResponse,
  CookiesTestRequest,
  CookiesTestResponse,
  CookieUploadRequest,
  CreateJobRequest,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  HealthResponse,
  InspectVideoResponse,
  Job,
  JobsListResponse,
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
  openJobFolder(jobId: string): Promise<OpenJobFolderResponse>;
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
      const res = await fetch(`${prefix}/api/videos/inspect`, {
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

    async openJobFolder(jobId) {
      const res = await fetch(`${prefix}/api/jobs/${encodeURIComponent(jobId)}/open-folder`, {
        method: 'POST',
      });
      return parseJsonResponse<OpenJobFolderResponse>(res);
    },

    getEventsUrl() {
      return `${prefix}/api/events`;
    },
  };
}
