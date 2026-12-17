import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type {
  CompanionExtensionIdentity,
  CookiesTestResponse,
  DeepSeekTestResponse,
  DeleteJobResponse,
  EnvironmentCheckResult,
  InspectVideoResponse,
  Job,
  JobsListResponse,
  OpenCompanionExtensionFolderResponse,
  OpenVideoFolderResponse,
  PickFolderResponse,
  PublicSettings,
  SyncedCookiesStatus,
} from '../shared/types.js';
import { resolveCompanionExtensionDir } from './companionExtension.js';
import { testDeepSeekConnection } from './deepseek.js';
import { createSystemDesktopShell, type DesktopShell } from './desktopShell/index.js';
import {
  createEnvironmentCheck,
  type EnvironmentCheck,
  type FetchLatestYtDlpRelease,
} from './environmentCheck/index.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { ApiRouteNotFoundError, errorResponseOf } from './errorResponse.js';
import { createJobs, type Jobs } from './jobs/index.js';
import { loopbackGuard } from './loopbackGuard.js';
import { SettingsStore } from './settings/index.js';
import { createSubtitleFontLoader } from './subtitleFontFiles.js';
import { createVideoFolders } from './videoFolder/index.js';
import { createYtDlp } from './ytDlp/index.js';

export interface CreateAppOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  desktopShell?: DesktopShell;
  hostPlatform?: HostPlatform;
  fetchLatestYtDlpRelease?: FetchLatestYtDlpRelease;
  staticDir?: string;
}

export interface BiReelApp {
  expressApp: Express;
  server: http.Server;
  dataDir: string;
  settingsStore: SettingsStore;
  jobs: Jobs;
  desktopShell: DesktopShell;
  environmentCheck: EnvironmentCheck;
  start: (port?: number, host?: string) => Promise<{ url: string; port: number }>;
  stop: () => Promise<void>;
}

function jobIdParamOf(req: Request): string {
  return typeof req.params.id === 'string' ? req.params.id : '';
}

export function createApp(options: CreateAppOptions = {}): BiReelApp {
  const hostPlatform = options.hostPlatform ?? currentHostPlatform();
  const settingsStore = new SettingsStore({
    dataDir: options.dataDir,
    defaultDownloadDir: options.defaultDownloadDir,
    hostPlatform,
  });

  const desktopShell = options.desktopShell ?? createSystemDesktopShell(hostPlatform);
  const ytDlp = createYtDlp({
    dataDir: settingsStore.dataDir,
    hostPlatform,
    readSettings: async () => {
      const [config, syncedCookiesFile] = await Promise.all([
        settingsStore.getConfig(),
        settingsStore.resolveSyncedCookiesFile(),
      ]);
      return {
        cookieSource: config.cookieSource,
        syncedCookiesFile,
        ytDlpPath: config.binaries.ytDlpPath,
        ffmpegPath: config.binaries.ffmpegPath,
      };
    },
  });
  const jobs = createJobs({
    dataDir: settingsStore.dataDir,
    settingsStore,
    openFolder: (folderPath) => desktopShell.openFolder(folderPath),
    ytDlp,
    videoFolders: createVideoFolders({
      host: hostPlatform,
      dataDir: settingsStore.dataDir,
    }),
    loadSubtitleFonts: createSubtitleFontLoader(),
    hostPlatform,
  });

  const environmentCheck = createEnvironmentCheck({
    readConfig: () => settingsStore.getConfig(),
    hostPlatform,
    fetchLatestYtDlpRelease: options.fetchLatestYtDlpRelease,
  });

  const expressApp = express();
  expressApp.use(loopbackGuard);
  expressApp.use(express.json({ limit: '2mb' }));

  expressApp.get('/api/environment-check', async (req: Request, res: Response<EnvironmentCheckResult>) => {
    res.json(await environmentCheck.run({ refreshLatestRelease: req.query.refresh === '1' }));
  });

  expressApp.get('/api/settings', async (_req: Request, res: Response) => {
    const settings = await settingsStore.getPublicSettings();
    res.json(settings);
  });

  expressApp.put('/api/settings', async (req: Request, res: Response<PublicSettings>) => {
    res.json(await settingsStore.update(req.body));
  });

  expressApp.post('/api/settings/pick-folder/warmup', (_req: Request, res: Response) => {
    desktopShell.warmupFolderPicker();
    res.status(204).end();
  });

  expressApp.post('/api/settings/pick-folder', async (req: Request, res: Response<PickFolderResponse>) => {
    const body: unknown = req.body;
    const requestedDir =
      typeof body === 'object' && body !== null && 'initialDir' in body && typeof body.initialDir === 'string'
        ? body.initialDir.trim()
        : '';
    const config = await settingsStore.getConfig();
    const initialDir = requestedDir.length > 0 ? requestedDir : config.defaultDownloadDir;
    const selected = await desktopShell.pickFolder(initialDir);
    res.json({
      cancelled: selected === null,
      path: selected,
    });
  });

  expressApp.post(
    '/api/settings/cookie-migration-notice/seen',
    async (_req: Request, res: Response<PublicSettings>) => {
      res.json(await settingsStore.markCookieMigrationNoticeSeen());
    },
  );

  expressApp.post('/api/settings/cookies/test', async (req: Request, res: Response<CookiesTestResponse>) => {
    const draft = await settingsStore.resolveCookieTestDraft(req.body);
    res.json(await ytDlp.testCookies(draft));
  });

  expressApp.post('/api/settings/deepseek/test', async (req: Request, res: Response<DeepSeekTestResponse>) => {
    const config = await settingsStore.resolveDeepSeekDraft(req.body);
    res.json(await testDeepSeekConnection(config, { clock: hostPlatform.clock }));
  });

  const handleInspectVideo = async (req: Request, res: Response<InspectVideoResponse>) => {
    const body: unknown = req.body;
    const rawUrl =
      typeof body === 'object' && body !== null && 'url' in body && typeof body.url === 'string' ? body.url : '';

    res.json(await ytDlp.inspect(rawUrl));
  };

  expressApp.post('/api/inspect', handleInspectVideo);
  expressApp.post('/api/videos/inspect', handleInspectVideo);

  expressApp.post(
    '/api/extension/open-folder',
    async (_req: Request, res: Response<OpenCompanionExtensionFolderResponse>) => {
      const folderPath = resolveCompanionExtensionDir();
      await desktopShell.openFolder(folderPath).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`打开扩展文件夹失败：${message}`, { cause: err });
      });
      res.json({ ok: true, folderPath });
    },
  );

  expressApp.get('/api/extension/identity', (_req: Request, res: Response<CompanionExtensionIdentity>) => {
    res.json({ app: 'BiReel', protocol: 1 });
  });

  expressApp.post('/api/extension/cookies', async (req: Request, res: Response<SyncedCookiesStatus>) => {
    res.json(await settingsStore.receiveSyncedCookiesPush(req.get('origin'), req.body));
  });

  expressApp.get('/api/jobs', async (_req: Request, res: Response<JobsListResponse>) => {
    res.json(await jobs.listJobs());
  });

  expressApp.post('/api/jobs', async (req: Request, res: Response<Job>) => {
    const body: unknown = req.body;
    const job = await jobs.createJob(body);
    res.status(201).json(job);
  });

  expressApp.post('/api/jobs/:id/cancel', async (req: Request, res: Response<Job>) => {
    const jobId = jobIdParamOf(req);
    const job = await jobs.cancelJob(jobId);
    res.json(job);
  });

  expressApp.post('/api/jobs/:id/start-download', async (req: Request, res: Response<Job>) => {
    res.json(await jobs.startDownload(jobIdParamOf(req), req.body));
  });
  expressApp.post('/api/jobs/:id/retry-download', async (req: Request, res: Response<Job>) => {
    const jobId = jobIdParamOf(req);
    const job = await jobs.retryDownloadJob(jobId);
    res.json(job);
  });

  expressApp.post('/api/jobs/:id/retry-translation', async (req: Request, res: Response<Job>) => {
    const jobId = jobIdParamOf(req);
    const job = await jobs.retryTranslationJob(jobId);
    res.json(job);
  });

  expressApp.delete('/api/jobs/:id', async (req: Request, res: Response<DeleteJobResponse>) => {
    const jobId = jobIdParamOf(req);
    const rawQuery = req.query.deleteFiles;
    const body: unknown = req.body;
    const deleteFiles =
      rawQuery === 'true' ||
      rawQuery === '1' ||
      (typeof body === 'object' && body !== null && 'deleteFiles' in body && body.deleteFiles === true);
    const result = await jobs.deleteJob(jobId, { deleteFiles });
    res.json(result);
  });

  expressApp.post('/api/jobs/:id/open-folder', async (req: Request, res: Response<OpenVideoFolderResponse>) => {
    const jobId = jobIdParamOf(req);
    const folderPath = await jobs.openVideoFolder(jobId);
    res.json({ ok: true, folderPath });
  });

  expressApp.get('/api/events', async (_req: Request, res: Response) => {
    await jobs.attachSseClient(res);
  });

  if (options.staticDir && fs.existsSync(options.staticDir)) {
    const resolvedStaticDir = path.resolve(options.staticDir);
    const indexHtmlPath = path.join(resolvedStaticDir, 'index.html');
    expressApp.use(express.static(resolvedStaticDir));
    expressApp.get(/^\/(?!api(?:\/|$)).*/, (_req: Request, res: Response, next: NextFunction) => {
      if (fs.existsSync(indexHtmlPath)) {
        res.sendFile(indexHtmlPath);
      } else {
        next();
      }
    });
  }

  expressApp.use('/api', () => {
    throw new ApiRouteNotFoundError();
  });

  expressApp.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const { status, body } = errorResponseOf(err);
    res.status(status).json(body);
  });

  const server = http.createServer(expressApp);

  const start = async (port = 3179, host = '127.0.0.1'): Promise<{ url: string; port: number }> => {
    await settingsStore.ensureDataDir();
    await settingsStore.ensureLoaded();
    await jobs.ensureLoaded();
    await ytDlp.pruneExpiredInspectionSnapshots();
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    const addr = server.address();
    if (addr === null || typeof addr === 'string') {
      throw new Error('Server is not listening on a TCP port');
    }
    return {
      port: addr.port,
      url: `http://${host}:${addr.port}`,
    };
  };

  const stop = async (): Promise<void> => {
    try {
      await jobs.shutdown();
    } finally {
      await desktopShell.dispose();
    }
    if (!server.listening) {
      return;
    }
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return {
    expressApp,
    server,
    dataDir: settingsStore.dataDir,
    settingsStore,
    jobs,
    desktopShell,
    environmentCheck,
    start,
    stop,
  };
}
