import type { AppSseEvent } from '../shared/types.js';
import { createEventStream } from './eventStream.js';
import { ToolExecutionGate } from './toolExecutionGate.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { isRecord } from '../shared/guards.js';
import { resolveCompanionExtensionDir } from './companionExtension.js';
import { createDeepSeekAdapter, testDeepSeekConnection } from './deepseek.js';
import { createSystemDesktopShell, type DesktopShell } from './desktopShell/index.js';
import {
  createEnvironmentCheck,
  type EnvironmentCheck,
  type FetchLatestYtDlpRelease,
} from './environmentCheck/index.js';
import { ApiRouteNotFoundError, errorResponseOf } from './errorResponse.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { createJobs, type Jobs } from './jobs/index.js';
import { loopbackGuard } from './loopbackGuard.js';
import { createSettings, type Settings } from './settings/index.js';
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
  settings: Settings;
  jobs: Jobs;
  desktopShell: DesktopShell;
  environmentCheck: EnvironmentCheck;
  start: (port?: number, host?: string) => Promise<{ url: string; port: number }>;
  stop: () => Promise<void>;
}

const jobIdOf = (req: Request) => (typeof req.params.id === 'string' ? req.params.id : '');

export function createApp(options: CreateAppOptions = {}): BiReelApp {
  const hostPlatform = options.hostPlatform ?? currentHostPlatform();
  const desktopShell = options.desktopShell ?? createSystemDesktopShell(hostPlatform);
  const settings = createSettings({
    dataDir: options.dataDir,
    defaultDownloadDir: options.defaultDownloadDir,
    hostPlatform,
    testDeepSeek: (config) => testDeepSeekConnection(config, { clock: hostPlatform.clock }),
  });
  const ytDlp = createYtDlp({
    dataDir: settings.dataDir,
    hostPlatform,
    readSettings: () => settings.readYtDlpSettings(),
  });
  const toolGate = new ToolExecutionGate();
  const environmentCheck = createEnvironmentCheck({
    toolGate,
    readConfig: () => settings.getConfig(),
    hostPlatform,
    fetchLatestYtDlpRelease: options.fetchLatestYtDlpRelease,
  });
  const jobs = createJobs({
    dataDir: settings.dataDir,
    settingsStore: settings,
    openFolder: (folderPath) => desktopShell.openFolder(folderPath),
    ytDlp,
    videoFolders: createVideoFolders({ host: hostPlatform, dataDir: settings.dataDir }),
    createDeepSeekPort: createDeepSeekAdapter,
    loadSubtitleFonts: createSubtitleFontLoader(),
    hostPlatform,
    toolGate,
  });
  const eventStream = createEventStream<AppSseEvent>(hostPlatform.clock, [
    {
      snapshot: () => ({ type: 'snapshot', ...jobs.currentSnapshot() }),
      subscribe: (listener) => jobs.subscribe(listener),
    },
    {
      snapshot: () => ({ type: 'tool_update', update: environmentCheck.updates.getSnapshot() }),
      subscribe: (emit) => environmentCheck.updates.subscribe((update) => emit({ type: 'tool_update', update })),
    },
  ]);

  const expressApp = express();
  expressApp.use(loopbackGuard);
  expressApp.use(express.json({ limit: '2mb' }));

  expressApp.get('/api/environment-check', async (req, res) => {
    res.json(await environmentCheck.run({ refreshLatestRelease: req.query.refresh === '1' }));
  });
  expressApp.get('/api/environment-check/update', (_req, res) => {
    res.json({ update: environmentCheck.updates.getSnapshot() });
  });
  expressApp.post('/api/environment-check/update', async (req, res) => {
    const tool = isRecord(req.body) ? req.body.tool : undefined;
    res.status(202).json(await environmentCheck.updates.start(tool));
  });
  expressApp.post('/api/environment-check/update/cancel', async (_req, res) => {
    res.json(await environmentCheck.updates.cancel());
  });
  expressApp.get('/api/settings', async (_req, res) => {
    res.json(await settings.getPublicSettings());
  });
  expressApp.put('/api/settings', async (req, res) => {
    res.json(await settings.update(req.body));
  });
  expressApp.post('/api/settings/pick-folder/warmup', (_req, res) => {
    desktopShell.warmupFolderPicker();
    res.status(204).end();
  });
  expressApp.post('/api/settings/pick-folder', async (req, res) => {
    const input: unknown = req.body;
    const requestedDir = isRecord(input) && typeof input.initialDir === 'string' ? input.initialDir.trim() : '';
    const selected = await desktopShell.pickFolder(requestedDir || (await settings.getConfig()).defaultDownloadDir);
    res.json({ cancelled: selected === null, path: selected });
  });
  expressApp.post('/api/settings/cookie-migration-notice/seen', async (_req, res) => {
    res.json(await settings.markCookieMigrationNoticeSeen());
  });
  expressApp.post('/api/settings/cookies/test', async (req, res) => {
    res.json(await ytDlp.testCookies(await settings.resolveCookieTestTarget(req.body)));
  });
  expressApp.post('/api/settings/deepseek/test', async (req, res) => {
    res.json(await settings.testDeepSeek(req.body));
  });
  expressApp.post('/api/extension/open-folder', async (_req, res) => {
    const folderPath = resolveCompanionExtensionDir();
    await desktopShell.openFolder(folderPath).catch((err: unknown) => {
      throw new Error(`打开扩展文件夹失败：${Error.isError(err) ? err.message : String(err)}`, { cause: err });
    });
    res.json({ ok: true, folderPath });
  });
  expressApp.get('/api/extension/identity', (_req, res) => {
    res.json({ app: 'BiReel', protocol: 1 });
  });
  expressApp.post('/api/extension/cookies', async (req, res) => {
    res.json(await settings.receiveSyncedCookiesPush(req.get('origin'), req.body));
  });
  expressApp.get('/api/jobs', async (_req, res) => {
    res.json(await jobs.listJobs());
  });
  expressApp.post('/api/jobs', async (req, res) => {
    res.status(201).json(await jobs.createJob(req.body));
  });
  expressApp.post('/api/jobs/:id/cancel', async (req, res) => {
    const result = await jobs.cancelJob(jobIdOf(req));
    if (result.kind === 'removed') {
      res.status(204).end();
      return;
    }
    res.json(result.job);
  });
  expressApp.post('/api/jobs/:id/start-download', async (req, res) => {
    res.json(await jobs.startDownload(jobIdOf(req), req.body));
  });
  expressApp.post('/api/jobs/:id/retry-inspection', async (req, res) => {
    res.json(await jobs.retryInspectionJob(jobIdOf(req)));
  });
  expressApp.post('/api/jobs/:id/retry-download', async (req, res) => {
    res.json(await jobs.retryDownloadJob(jobIdOf(req)));
  });
  expressApp.post('/api/jobs/:id/export', async (req, res) => {
    res.json(await jobs.exportJob(jobIdOf(req), req.body));
  });
  expressApp.post('/api/jobs/:id/retry-translation', async (req, res) => {
    res.json(await jobs.retryTranslationJob(jobIdOf(req)));
  });
  expressApp.delete('/api/jobs/:id', async (req, res) => {
    const deleteFiles =
      req.query.deleteFiles === 'true' ||
      req.query.deleteFiles === '1' ||
      (isRecord(req.body) && req.body.deleteFiles === true);
    res.json(await jobs.deleteJob(jobIdOf(req), { deleteFiles }));
  });
  expressApp.post('/api/jobs/:id/open-folder', async (req, res) => {
    res.json({ ok: true, folderPath: await jobs.openVideoFolder(jobIdOf(req)) });
  });
  expressApp.get('/api/events', async (_req, res) => {
    await jobs.ensureLoaded();
    eventStream.attach(res);
  });

  if (options.staticDir && fs.existsSync(options.staticDir)) {
    const resolvedStaticDir = path.resolve(options.staticDir);
    const indexHtmlPath = path.join(resolvedStaticDir, 'index.html');
    expressApp.use(express.static(resolvedStaticDir));
    expressApp.get(/^\/(?!api(?:\/|$)).*/, (_req, res, next: NextFunction) => {
      if (fs.existsSync(indexHtmlPath)) res.sendFile(indexHtmlPath);
      else next();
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
    await settings.ensureDataDir();
    await settings.ensureLoaded();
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
    if (addr === null || typeof addr === 'string') throw new Error('Server is not listening on a TCP port');
    return { port: addr.port, url: `http://${host}:${addr.port}` };
  };

  const stop = async (): Promise<void> => {
    try {
      await Promise.all([jobs.shutdown(), environmentCheck.updates.shutdown()]);
    } finally {
      eventStream.close();
      await desktopShell.dispose();
    }
    if (!server.listening) return;
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return {
    expressApp,
    server,
    dataDir: settings.dataDir,
    settings,
    jobs,
    desktopShell,
    environmentCheck,
    start,
    stop,
  };
}
