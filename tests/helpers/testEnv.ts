import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp, type BiReelApp } from '../../src/server/app.js';
import {
  createSystemHostAdapter,
  type HostAdapter,
  type YtDlpCookiesTestOptions,
  type YtDlpDownloadOptions,
  type YtDlpInspectOptions,
} from '../../src/server/hostAdapter.js';
import { createHostPlatform, type HostPlatform } from '../../src/server/hostPlatform.js';
import type { TranslationPipelineOptions } from '../../src/server/subtitleTranslator.js';
import type { JobSseEvent } from '../../src/shared/types.js';
import { createFakeHostPlatform } from './fakeHostPlatform.js';
import type { FakeYtDlp } from './fakeYtDlp.js';
import { listenOnFetchSafePort, startAppOnFetchSafePort } from './ports.js';

export interface RecordedHostCalls {
  checkYtDlpPaths: Array<string | undefined>;
  checkFfmpegPaths: Array<string | undefined>;
  pickFolderInitialDirs: Array<string | undefined>;
  openedFolders: string[];
  openedBrowsers: string[];
  inspectVideoCalls: YtDlpInspectOptions[];
  testCookiesCalls: YtDlpCookiesTestOptions[];
  downloadWithYtDlpCalls: YtDlpDownloadOptions[];
}

export interface FakeHostAdapterBundle {
  adapter: HostAdapter;
  calls: RecordedHostCalls;
}

export function createFakeHostAdapter(
  overrides: Partial<HostAdapter> = {},
  base?: HostAdapter,
): FakeHostAdapterBundle {
  const calls: RecordedHostCalls = {
    checkYtDlpPaths: [],
    checkFfmpegPaths: [],
    pickFolderInitialDirs: [],
    openedFolders: [],
    openedBrowsers: [],
    inspectVideoCalls: [],
    testCookiesCalls: [],
    downloadWithYtDlpCalls: [],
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
    async checkFolderPicker() {
      if (overrides.checkFolderPicker) {
        return overrides.checkFolderPicker();
      }
      if (base) {
        return base.checkFolderPicker();
      }
      return { available: true, tool: 'powershell' };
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
    async inspectVideo(options) {
      calls.inspectVideoCalls.push(options);
      if (overrides.inspectVideo) {
        return overrides.inspectVideo(options);
      }
      if (base) {
        return base.inspectVideo(options);
      }
      throw new Error('inspectVideo stub not configured');
    },
    async testCookies(options) {
      calls.testCookiesCalls.push(options);
      if (overrides.testCookies) {
        return overrides.testCookies(options);
      }
      if (base) {
        return base.testCookies(options);
      }
      return { ok: true };
    },
    async downloadWithYtDlp(options) {
      calls.downloadWithYtDlpCalls.push(options);
      if (overrides.downloadWithYtDlp) {
        return overrides.downloadWithYtDlp(options);
      }
      if (base) {
        return base.downloadWithYtDlp(options);
      }
      throw new Error('downloadWithYtDlp stub not configured');
    },
  };

  return { adapter, calls };
}

function withFakeYtDlp(host: HostPlatform, fakeYtDlp: FakeYtDlp): HostPlatform {
  return { ...host, commands: fakeYtDlp.wrap(host.commands) };
}

function realYtDlpMethods(
  host: HostPlatform,
): Pick<HostAdapter, 'inspectVideo' | 'testCookies' | 'downloadWithYtDlp'> {
  const real = createSystemHostAdapter({ hostPlatform: host });
  return {
    inspectVideo: (o) => real.inspectVideo(o),
    testCookies: (o) => real.testCookies(o),
    downloadWithYtDlp: (o) => real.downloadWithYtDlp(o),
  };
}

export interface TestAppHarness {
  baseUrl: string;
  dataDir: string;
  defaultDownloadDir: string;
  hostCalls: RecordedHostCalls;
  app: BiReelApp;
  restart: (overrides?: Partial<HostAdapter>) => Promise<void>;
  cleanup: () => Promise<void>;
}

export async function createTestApp(options?: {
  hostOverrides?: Partial<HostAdapter>;
  baseHostAdapter?: HostAdapter;
  staticDir?: string;
  translationOptions?: TranslationPipelineOptions;
  hostPlatform?: HostPlatform;
  freshInstall?: boolean;
  fakeYtDlp?: FakeYtDlp;
}): Promise<TestAppHarness> {
  const rootTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-test-'));
  const dataDir = path.join(rootTempDir, 'appdata');
  const defaultDownloadDir = path.join(rootTempDir, 'downloads');
  const fakeYtDlp = options?.fakeYtDlp;
  const hostPlatform = fakeYtDlp
    ? withFakeYtDlp(options?.hostPlatform ?? createFakeHostPlatform('linux'), fakeYtDlp)
    : (options?.hostPlatform ?? createHostPlatform({ platform: 'linux' }));
  const makeHostBundle = (overrides?: Partial<HostAdapter>) =>
    createFakeHostAdapter(
      fakeYtDlp ? { ...realYtDlpMethods(hostPlatform), ...overrides } : overrides,
      options?.baseHostAdapter,
    );
  let hostBundle = makeHostBundle(options?.hostOverrides);

  let instance = createApp({
    dataDir,
    defaultDownloadDir,
    hostAdapter: hostBundle.adapter,
    staticDir: options?.staticDir,
    translationOptions: options?.translationOptions,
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
        translationOptions: options?.translationOptions,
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

export interface RecordedHttpRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  bodyJson: unknown;
}

export interface DeepSeekStubServer {
  baseUrl: string;
  requests: RecordedHttpRequest[];
  close: () => Promise<void>;
}

export async function createDeepSeekStubServer(
  responder?: (req: RecordedHttpRequest) => {
    status?: number;
    body?: unknown;
  },
): Promise<DeepSeekStubServer> {
  const requests: RecordedHttpRequest[] = [];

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
      requests.push(recorded);

      const reply = responder
        ? responder(recorded)
        : {
            status: 200,
            body: {
              id: 'chatcmpl-test',
              object: 'chat.completion',
              model: 'deepseek-flash',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'OK' },
                  finish_reason: 'stop',
                },
              ],
            },
          };

      res.statusCode = reply.status ?? 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(reply.body ?? {}));
    });
  });

  const port = await listenOnFetchSafePort(server);

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

export interface SseTestClient {
  events: JobSseEvent[];
  close: () => void;
  ready: Promise<void>;
}

export function connectSse(url: string): SseTestClient {
  const events: JobSseEvent[] = [];
  let req: http.ClientRequest | null = null;
  let resStream: http.IncomingMessage | null = null;
  let settled = false;
  let resolveReady!: () => void;
  let rejectReady!: (err: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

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
          const event = JSON.parse(dataLines.join('\n')) as JobSseEvent;
          events.push(event);
          if (!settled && event.type === 'snapshot') {
            settled = true;
            resolveReady();
          }
        }
      }
    });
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
    close() {
      resStream?.destroy();
      req?.destroy();
    },
  };
}
