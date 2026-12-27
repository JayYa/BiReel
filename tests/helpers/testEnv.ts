import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp, type BiReelApp } from '../../src/server/app.js';
import type { FetchLatestYtDlpRelease } from '../../src/server/environmentCheck/index.js';
import type { DesktopShell } from '../../src/server/desktopShell/index.js';
import type { HostPlatform } from '../../src/server/hostPlatform.js';
import { isToolUpdateSseEvent } from '../../src/shared/payloadGuards.js';
import type { Job, JobSseEvent } from '../../src/shared/types.js';
import { createFakeDesktopShell, type DesktopShellCalls, type FakeDesktopShell } from './fakeDesktopShell.js';
import { createFakeHostPlatform, isDefaultFakeCommandRunner } from './fakeHostPlatform.js';
import {
  withFakeManagedBinaries,
  type FakeBinaryProbe,
  type FakeManagedBinaries,
  type ManagedBinaryProbes,
} from './fakeManagedBinaries.js';
import type { FakeYtDlp } from './fakeYtDlp.js';
import { isPreAnalysisRequest } from './lifecycleJobs.js';
import { listenOnFetchSafePort, startAppOnFetchSafePort } from './ports.js';

function withFakeYtDlp(host: HostPlatform, fakeYtDlp: FakeYtDlp | undefined): HostPlatform {
  return fakeYtDlp ? { ...host, commands: fakeYtDlp.wrap(host.commands) } : host;
}

export interface TestAppHarness {
  baseUrl: string;
  dataDir: string;
  defaultDownloadDir: string;
  desktopShellCalls: DesktopShellCalls;
  binaryProbes: ManagedBinaryProbes;
  readonly latestYtDlpReleaseFetches: number;
  fakeYtDlp: FakeYtDlp | undefined;
  app: BiReelApp;
  restart: () => Promise<void>;
  cleanup: () => Promise<void>;
}

type CreateTestAppOptions = {
  desktopShell?: Partial<DesktopShell>;
  fetchLatestYtDlpRelease?: FetchLatestYtDlpRelease;
  staticDir?: string;
  hostPlatform?: HostPlatform;
  freshInstall?: boolean;
} & (
  | { jobs?: (paths: { defaultDownloadDir: string }) => Job[]; jobsFile?: never }
  | { jobs?: never; jobsFile?: (paths: { defaultDownloadDir: string }) => unknown }
) &
  (
    | { fakeYtDlp: FakeYtDlp; binaries?: { ytDlp?: never; ffmpeg?: FakeBinaryProbe } }
    | { fakeYtDlp?: undefined; binaries?: FakeManagedBinaries }
  );

function buildTestHostPlatform(options?: CreateTestAppOptions): {
  hostPlatform: HostPlatform;
  probes: ManagedBinaryProbes;
} {
  const baseHost = options?.hostPlatform ?? createFakeHostPlatform('linux');
  const fakeYtDlp = options?.fakeYtDlp;
  if (fakeYtDlp && options?.binaries?.ytDlp) {
    throw new Error('createTestApp cannot combine fakeYtDlp with binaries.ytDlp; configure version on fakeYtDlp');
  }
  if (!isDefaultFakeCommandRunner(baseHost.commands)) {
    if (options?.binaries) {
      throw new Error('createTestApp cannot combine binaries with a hostPlatform that provides custom commands');
    }
    return {
      hostPlatform: withFakeYtDlp(baseHost, fakeYtDlp),
      probes: { ytDlpPaths: [], ffmpegPaths: [] },
    };
  }
  const { hostPlatform, probes } = withFakeManagedBinaries(baseHost, options?.binaries);
  return { hostPlatform: withFakeYtDlp(hostPlatform, fakeYtDlp), probes };
}

export async function createTestApp(options?: CreateTestAppOptions): Promise<TestAppHarness> {
  const rootTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-test-'));
  const dataDir = path.join(rootTempDir, 'appdata');
  const defaultDownloadDir = path.join(rootTempDir, 'downloads');
  const fakeYtDlp = options?.fakeYtDlp;
  const { hostPlatform, probes } = buildTestHostPlatform(options);
  let latestYtDlpReleaseFetches = 0;
  const fetchLatest = options?.fetchLatestYtDlpRelease ?? (async () => '2026.08.19');
  const fetchLatestYtDlpRelease: FetchLatestYtDlpRelease = () => {
    latestYtDlpReleaseFetches += 1;
    return fetchLatest();
  };
  let desktopShell: FakeDesktopShell = createFakeDesktopShell(options?.desktopShell);
  if (options?.jobs) {
    await seedJobsFile(dataDir, options.jobs({ defaultDownloadDir }));
  } else if (options?.jobsFile) {
    await writeJobsFile(dataDir, options.jobsFile({ defaultDownloadDir }));
  }

  let instance = createApp({
    dataDir,
    defaultDownloadDir,
    desktopShell,
    staticDir: options?.staticDir,
    hostPlatform,
    fetchLatestYtDlpRelease,
  });
  if (!options?.freshInstall) {
    await instance.settings.update({ cookieSource: { mode: 'none' } });
  }
  let started = await startAppOnFetchSafePort(instance);

  const harness: TestAppHarness = {
    get baseUrl() {
      return started.url;
    },
    dataDir,
    defaultDownloadDir,
    get desktopShellCalls() {
      return desktopShell.calls;
    },
    binaryProbes: probes,
    get latestYtDlpReleaseFetches() {
      return latestYtDlpReleaseFetches;
    },
    fakeYtDlp,
    get app() {
      return instance;
    },
    async restart() {
      await instance.stop();
      desktopShell = createFakeDesktopShell(options?.desktopShell);
      instance = createApp({
        dataDir,
        defaultDownloadDir,
        desktopShell,
        staticDir: options?.staticDir,
        hostPlatform,
        fetchLatestYtDlpRelease,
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
  const revision = jobs.reduce((max, job) => Math.max(max, job.revision), 0);
  await writeJobsFile(dataDir, { version: 1, revision, jobs });
}

async function writeJobsFile(dataDir: string, contents: unknown): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(path.join(dataDir, 'jobs.json'), JSON.stringify(contents, null, 2), 'utf8');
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
          if (isToolUpdateSseEvent(event)) continue;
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
