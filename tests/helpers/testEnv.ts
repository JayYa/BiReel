import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp, type BiReelApp } from '../../src/server/app.js';
import type { HostAdapter } from '../../src/server/hostAdapter.js';
import { createHostPlatform, type HostPlatform } from '../../src/server/hostPlatform.js';
import type { Job, JobSseEvent } from '../../src/shared/types.js';
import { createFakeHostPlatform } from './fakeHostPlatform.js';
import type { FakeYtDlp } from './fakeYtDlp.js';
import { isPreAnalysisRequest } from './lifecycleJobs.js';
import { listenOnFetchSafePort, startAppOnFetchSafePort } from './ports.js';

interface RecordedHostCalls {
  checkYtDlpPaths: Array<string | undefined>;
  checkFfmpegPaths: Array<string | undefined>;
  latestYtDlpReleaseFetches: number;
  pickFolderInitialDirs: Array<string | undefined>;
  openedFolders: string[];
  openedBrowsers: string[];
}

interface FakeHostAdapterBundle {
  adapter: HostAdapter;
  calls: RecordedHostCalls;
}

export function createFakeHostAdapter(overrides: Partial<HostAdapter> = {}, base?: HostAdapter): FakeHostAdapterBundle {
  const calls: RecordedHostCalls = {
    checkYtDlpPaths: [],
    checkFfmpegPaths: [],
    latestYtDlpReleaseFetches: 0,
    pickFolderInitialDirs: [],
    openedFolders: [],
    openedBrowsers: [],
  };

  const adapter: HostAdapter = {
    async checkYtDlp(customPath) {
      calls.checkYtDlpPaths.push(customPath);
      if (overrides.checkYtDlp) {
        return overrides.checkYtDlp(customPath);
      }
      if (base) {
        return base.checkYtDlp(customPath);
      }
      return {
        available: true,
        version: '2026.08.19',
        resolvedPath: customPath || 'yt-dlp',
      };
    },
    async checkFfmpeg(customPath) {
      calls.checkFfmpegPaths.push(customPath);
      if (overrides.checkFfmpeg) {
        return overrides.checkFfmpeg(customPath);
      }
      if (base) {
        return base.checkFfmpeg(customPath);
      }
      return {
        available: true,
        version: '7.1.1',
        resolvedPath: customPath || 'ffmpeg',
      };
    },
    async fetchLatestYtDlpRelease() {
      calls.latestYtDlpReleaseFetches += 1;
      if (overrides.fetchLatestYtDlpRelease) {
        return overrides.fetchLatestYtDlpRelease();
      }
      return '2026.08.19';
    },
    async pickFolder(initialDir) {
      calls.pickFolderInitialDirs.push(initialDir);
      if (overrides.pickFolder) {
        return overrides.pickFolder(initialDir);
      }
      if (base) {
        return base.pickFolder(initialDir);
      }
      return null;
    },
    checkFolderPicker() {
      if (overrides.checkFolderPicker) {
        return overrides.checkFolderPicker();
      }
      if (base) {
        return base.checkFolderPicker();
      }
      return Promise.resolve({ available: true, tool: 'powershell' });
    },
    async openFolder(folderPath) {
      calls.openedFolders.push(folderPath);
      if (overrides.openFolder) {
        return overrides.openFolder(folderPath);
      }
      if (base) {
        return base.openFolder(folderPath);
      }
    },
    async openBrowser(url) {
      calls.openedBrowsers.push(url);
      if (overrides.openBrowser) {
        return overrides.openBrowser(url);
      }
      if (base) {
        return base.openBrowser(url);
      }
    },
  };

  return { adapter, calls };
}

function withFakeYtDlp(host: HostPlatform, fakeYtDlp: FakeYtDlp): HostPlatform {
  return { ...host, commands: fakeYtDlp.wrap(host.commands) };
}

export interface TestAppHarness {
  baseUrl: string;
  dataDir: string;
  defaultDownloadDir: string;
  hostCalls: RecordedHostCalls;
  fakeYtDlp: FakeYtDlp | undefined;
  app: BiReelApp;
  restart: (overrides?: Partial<HostAdapter>) => Promise<void>;
  cleanup: () => Promise<void>;
}

export async function createTestApp(options?: {
  hostOverrides?: Partial<HostAdapter>;
  baseHostAdapter?: HostAdapter;
  staticDir?: string;
  hostPlatform?: HostPlatform;
  freshInstall?: boolean;
  fakeYtDlp?: FakeYtDlp;
  jobs?: (paths: { defaultDownloadDir: string }) => Job[];
}): Promise<TestAppHarness> {
  const rootTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-test-'));
  const dataDir = path.join(rootTempDir, 'appdata');
  const defaultDownloadDir = path.join(rootTempDir, 'downloads');
  const fakeYtDlp = options?.fakeYtDlp;
  const hostPlatform = fakeYtDlp
    ? withFakeYtDlp(options?.hostPlatform ?? createFakeHostPlatform('linux'), fakeYtDlp)
    : (options?.hostPlatform ?? createHostPlatform({ platform: 'linux' }));
  const makeHostBundle = (overrides?: Partial<HostAdapter>) =>
    createFakeHostAdapter(overrides, options?.baseHostAdapter);
  let hostBundle = makeHostBundle(options?.hostOverrides);
  if (options?.jobs) {
    await seedJobsFile(dataDir, options.jobs({ defaultDownloadDir }));
  }

  let instance = createApp({
    dataDir,
    defaultDownloadDir,
    hostAdapter: hostBundle.adapter,
    staticDir: options?.staticDir,
    hostPlatform,
  });
  if (!options?.freshInstall) {
    await instance.settingsStore.update({ cookieSource: { mode: 'none' } });
  }
  let started = await startAppOnFetchSafePort(instance);

  const harness: TestAppHarness = {
    get baseUrl() {
      return started.url;
    },
    dataDir,
    defaultDownloadDir,
    get hostCalls() {
      return hostBundle.calls;
    },
    fakeYtDlp,
    get app() {
      return instance;
    },
    async restart(overrides) {
      await instance.stop();
      hostBundle = makeHostBundle(overrides ?? options?.hostOverrides);
      instance = createApp({
        dataDir,
        defaultDownloadDir,
        hostAdapter: hostBundle.adapter,
        staticDir: options?.staticDir,
        hostPlatform,
      });
      started = await startAppOnFetchSafePort(instance);
    },
    async cleanup() {
      await instance.stop();
      await fs.rm(rootTempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };

  return harness;
}

async function seedJobsFile(dataDir: string, jobs: Job[]): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  const revision = jobs.reduce((max, job) => Math.max(max, job.revision), 0);
  await fs.writeFile(path.join(dataDir, 'jobs.json'), JSON.stringify({ version: 1, revision, jobs }, null, 2), 'utf8');
}

interface RecordedHttpRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  bodyJson: unknown;
}

export interface DeepSeekStubServer {
  baseUrl: string;
  requests: RecordedHttpRequest[];
  preAnalysisRequests: RecordedHttpRequest[];
  close: () => Promise<void>;
}

export type DeepSeekStubReply = { status?: number; body?: unknown };

export function deepSeekCompletion(content: string): DeepSeekStubReply {
  return {
    status: 200,
    body: {
      id: 'chatcmpl-test',
      object: 'chat.completion',
      model: 'deepseek-flash',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    },
  };
}

export async function createDeepSeekStubServer(
  responder?: (req: RecordedHttpRequest) => DeepSeekStubReply,
  options: { preAnalysis?: (req: RecordedHttpRequest) => DeepSeekStubReply } = {},
): Promise<DeepSeekStubServer> {
  const requests: RecordedHttpRequest[] = [];
  const preAnalysisRequests: RecordedHttpRequest[] = [];
  const respondToPreAnalysis =
    options.preAnalysis ?? (() => deepSeekCompletion(JSON.stringify({ summary: '测试视频摘要' })));

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let bodyJson: unknown;
      try {
        bodyJson = bodyText ? JSON.parse(bodyText) : undefined;
      } catch {
        bodyJson = undefined;
      }
      const recorded: RecordedHttpRequest = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        bodyText,
        bodyJson,
      };
      const preAnalysis = isPreAnalysisRequest(bodyJson);
      (preAnalysis ? preAnalysisRequests : requests).push(recorded);

      const respond = preAnalysis ? respondToPreAnalysis : (responder ?? (() => deepSeekCompletion('OK')));
      const reply = respond(recorded);

      res.statusCode = reply.status ?? 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(reply.body ?? {}));
    });
  });

  const port = await listenOnFetchSafePort(server);

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    preAnalysisRequests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function isJobSseEvent(value: unknown): value is JobSseEvent {
  if (typeof value !== 'object' || value === null || !('type' in value)) return false;
  return (
    (value.type === 'snapshot' && 'jobs' in value) ||
    (value.type === 'job_updated' && 'job' in value) ||
    (value.type === 'job_deleted' && 'jobId' in value)
  );
}

interface SseTestClient {
  events: JobSseEvent[];
  close: () => void;
  ready: Promise<void>;
  ended: Promise<void>;
}

export function connectSse(url: string): SseTestClient {
  const events: JobSseEvent[] = [];
  let req: http.ClientRequest | null = null;
  let resStream: http.IncomingMessage | null = null;
  let settled = false;
  const { promise: ended, resolve: resolveEnded } = Promise.withResolvers<void>();
  const { promise: ready, resolve: resolveReady, reject: rejectReady } = Promise.withResolvers<void>();

  req = http.get(url, (res) => {
    resStream = res;
    res.setEncoding('utf8');
    let buffer = '';
    res.on('data', (chunk: string) => {
      buffer += chunk;
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const dataLines = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());
        if (dataLines.length > 0) {
          const event: unknown = JSON.parse(dataLines.join('\n'));
          if (!isJobSseEvent(event)) throw new Error(`unexpected SSE event: ${dataLines.join('\n')}`);
          events.push(event);
          if (!settled && event.type === 'snapshot') {
            settled = true;
            resolveReady();
          }
        }
      }
    });
    res.on('end', () => resolveEnded());
    res.on('close', () => {
      if (!settled) {
        settled = true;
        rejectReady(new Error('SSE stream closed before initial snapshot event'));
      }
    });
  });

  req.on('error', (err) => {
    if (!settled) {
      settled = true;
      rejectReady(err);
    }
  });

  return {
    events,
    ready,
    ended,
    close() {
      resStream?.destroy();
      req?.destroy();
    },
  };
}
