import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type {
  BinaryHealth,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  DeleteJobResponse,
  FolderPickerHealth,
  HealthResponse,
  HealthStatus,
  HostPlatformName,
  InspectVideoResponse,
  Job,
  JobsListResponse,
  ManagedBinaryName,
  OpenVideoFolderResponse,
  PickFolderResponse,
  PublicSettings,
} from '../shared/types.js';
import { registerCookieRoutes } from './cookieRoutes.js';
import { registerCompanionExtensionRoutes } from './companionExtensionRoutes.js';
import { testDeepSeekConnection } from './deepseek.js';
import { createSystemHostAdapter, type BinaryVersionResult, type HostAdapter } from './hostAdapter.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { toolGuidanceFor } from './toolGuidance.js';
import { ApiRouteNotFoundError } from './apiRouteNotFound.js';
import { errorResponseOf } from './errorResponse.js';
import { JobOrchestrator } from './jobOrchestrator.js';
import { JobLedger } from './jobLedger.js';
import { loopbackGuard } from './loopbackGuard.js';
import { isDeepSeekConfigured, SettingsSaveError, SettingsStore, settingsUpdateInputOf } from './settingsStore.js';
import { normalizeYouTubeUrl } from './sourceVideo.js';
import { createSubtitleFontLoader } from './subtitleFontFiles.js';
import { createVideoFolders } from './videoFolder/index.js';
import { assessFfmpegVersion, assessYtDlpVersion, type ToolVersionAssessment } from './toolVersions.js';
import { createYtDlpLatestRelease } from './ytDlpLatestRelease.js';
import { createYtDlp } from './ytDlp/index.js';

export interface CreateAppOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  hostAdapter?: HostAdapter;
  hostPlatform?: HostPlatform;
  staticDir?: string;
}

export interface HealthCheckOptions {
  refreshLatestRelease: boolean;
}

export interface BiReelApp {
  expressApp: Express;
  server: http.Server;
  dataDir: string;
  settingsStore: SettingsStore;
  jobLedger: JobLedger;
  jobOrchestrator: JobOrchestrator;
  hostAdapter: HostAdapter;
  checkHealth: (options: HealthCheckOptions) => Promise<HealthResponse>;
  start: (port?: number, host?: string) => Promise<{ url: string; port: number }>;
  stop: () => Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function settleBinaryCheck(
  check: Promise<BinaryVersionResult>,
  fallbackPath: string,
): Promise<BinaryVersionResult> {
  try {
    return await check;
  } catch (err) {
    return { available: false, version: null, resolvedPath: fallbackPath, error: errorMessage(err) };
  }
}

async function settleFolderPickerCheck(check: Promise<FolderPickerHealth>): Promise<FolderPickerHealth> {
  try {
    return await check;
  } catch (err) {
    console.warn(`[BiReel] 文件夹选择器检测失败：${errorMessage(err)}`);
    return { available: false, tool: null };
  }
}

function binaryHealthOf(
  platform: HostPlatformName,
  binary: ManagedBinaryName,
  check: BinaryVersionResult,
  customPath: string,
  assessment: ToolVersionAssessment,
): BinaryHealth {
  return {
    available: check.available,
    version: check.version,
    resolvedPath: check.resolvedPath,
    customPath,
    ...toolGuidanceFor(platform, binary),
    outdated: assessment.outdated,
    versionBaseline: assessment.versionBaseline,
    ...(check.error ? { error: check.error } : {}),
  };
}

function environmentStatusOf(binaries: BinaryHealth[], deepseekConfigured: boolean): HealthStatus {
  if (binaries.some((binary) => !binary.available)) return 'missing_dependencies';
  if (binaries.some((binary) => binary.outdated)) return 'tools_outdated';
  return deepseekConfigured ? 'ready' : 'translation_unconfigured';
}

function jobIdParamOf(req: Request): string {
  return typeof req.params.id === 'string' ? req.params.id : '';
}

function deepSeekTestField(body: unknown, field: keyof DeepSeekTestRequest): string | null {
  if (typeof body !== 'object' || body === null || !(field in body)) {
    return null;
  }
  const value: unknown = Reflect.get(body, field);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function createApp(options: CreateAppOptions = {}): BiReelApp {
  const hostPlatform = options.hostPlatform ?? currentHostPlatform();
  const settingsStore = new SettingsStore({
    dataDir: options.dataDir,
    defaultDownloadDir: options.defaultDownloadDir,
    hostPlatform,
  });

  const hostAdapter = options.hostAdapter ?? createSystemHostAdapter({ hostPlatform });
  const ytDlp = createYtDlp({ hostPlatform, settingsStore });
  const jobLedger = new JobLedger(settingsStore.dataDir, hostPlatform.clock);
  const jobOrchestrator = new JobOrchestrator({
    jobLedger,
    settingsStore,
    hostAdapter,
    ytDlp,
    videoFolders: createVideoFolders({
      host: hostPlatform,
      dataDir: settingsStore.dataDir,
    }),
    loadSubtitleFonts: createSubtitleFontLoader(),
    hostPlatform,
  });

  const ytDlpLatestRelease = createYtDlpLatestRelease({ hostAdapter, clock: hostPlatform.clock });

  const assessYtDlp = async (check: BinaryVersionResult, refresh: boolean): Promise<ToolVersionAssessment> => {
    const latest = check.available ? await ytDlpLatestRelease.lookup({ refresh }) : null;
    return assessYtDlpVersion(check, latest, hostPlatform.clock.now());
  };

  const checkHealth = async ({ refreshLatestRelease }: HealthCheckOptions): Promise<HealthResponse> => {
    const config = await settingsStore.getConfig();
    const ytDlpPath = config.binaries.ytDlpPath.trim() || undefined;
    const ffmpegPath = config.binaries.ffmpegPath.trim() || undefined;
    const [ytDlpCheck, ffmpegCheck, folderPicker] = await Promise.all([
      settleBinaryCheck(hostAdapter.checkYtDlp(ytDlpPath), ytDlpPath || 'yt-dlp'),
      settleBinaryCheck(hostAdapter.checkFfmpeg(ffmpegPath), ffmpegPath || 'ffmpeg'),
      settleFolderPickerCheck(hostAdapter.checkFolderPicker()),
    ]);

    const deepseekConfigured = isDeepSeekConfigured(config);
    const ytDlp = binaryHealthOf(
      hostPlatform.platform,
      'yt-dlp',
      ytDlpCheck,
      config.binaries.ytDlpPath,
      await assessYtDlp(ytDlpCheck, refreshLatestRelease),
    );
    const ffmpeg = binaryHealthOf(
      hostPlatform.platform,
      'ffmpeg',
      ffmpegCheck,
      config.binaries.ffmpegPath,
      assessFfmpegVersion(ffmpegCheck),
    );
    return {
      status: environmentStatusOf([ytDlp, ffmpeg], deepseekConfigured),
      platform: hostPlatform.platform,
      ytDlp,
      ffmpeg,
      folderPicker,
      deepseek: { configured: deepseekConfigured, model: config.deepseek.model },
    };
  };

  const expressApp = express();
  expressApp.use(loopbackGuard);
  expressApp.use(express.json({ limit: '2mb' }));

  expressApp.get('/api/health', async (req: Request, res: Response<HealthResponse>) => {
    const health = await checkHealth({ refreshLatestRelease: req.query.refresh === '1' });
    res.json(health);
  });

  expressApp.get('/api/settings', async (_req: Request, res: Response) => {
    const settings = await settingsStore.getPublicSettings();
    res.json(settings);
  });

  expressApp.put('/api/settings', async (req: Request, res: Response) => {
    let settings: PublicSettings;
    try {
      settings = await settingsStore.update(settingsUpdateInputOf(req.body));
    } catch (err) {
      throw new SettingsSaveError(err instanceof Error ? err.message : '保存设置失败', { cause: err });
    }
    res.json(settings);
  });

  expressApp.post('/api/settings/pick-folder', async (req: Request, res: Response<PickFolderResponse>) => {
    const body: unknown = req.body;
    const requestedDir =
      typeof body === 'object' && body !== null && 'initialDir' in body && typeof body.initialDir === 'string'
        ? body.initialDir.trim()
        : '';
    const config = await settingsStore.getConfig();
    const initialDir = requestedDir.length > 0 ? requestedDir : config.defaultDownloadDir;
    const selected = await hostAdapter.pickFolder(initialDir);
    res.json({
      cancelled: selected === null,
      path: selected,
    });
  });

  expressApp.post('/api/settings/deepseek/test', async (req: Request, res: Response<DeepSeekTestResponse>) => {
    const body: unknown = req.body;
    const config = await settingsStore.getConfig();
    const apiKey = deepSeekTestField(body, 'apiKey') ?? config.deepseek.apiKey;
    const baseUrl = deepSeekTestField(body, 'baseUrl') ?? config.deepseek.baseUrl;
    const model = deepSeekTestField(body, 'model') ?? config.deepseek.model;

    res.json(await testDeepSeekConnection({ apiKey, baseUrl, model }, { clock: hostPlatform.clock }));
  });

  const handleInspectVideo = async (req: Request, res: Response<InspectVideoResponse>) => {
    const body: unknown = req.body;
    const rawUrl =
      typeof body === 'object' && body !== null && 'url' in body && typeof body.url === 'string' ? body.url : '';

    res.json(await ytDlp.inspect(normalizeYouTubeUrl(rawUrl)));
  };

  expressApp.post('/api/inspect', handleInspectVideo);
  expressApp.post('/api/videos/inspect', handleInspectVideo);

  registerCookieRoutes(expressApp, { settingsStore, ytDlp });
  registerCompanionExtensionRoutes(expressApp, settingsStore.syncedCookies, hostAdapter);

  expressApp.get('/api/jobs', async (_req: Request, res: Response<JobsListResponse>) => {
    res.json(await jobOrchestrator.listJobs());
  });

  expressApp.post('/api/jobs', async (req: Request, res: Response<Job>) => {
    const body: unknown = req.body;
    const job = await jobOrchestrator.createJob(body);
    res.status(201).json(job);
  });

  expressApp.post('/api/jobs/:id/cancel', async (req: Request, res: Response<Job>) => {
    const jobId = jobIdParamOf(req);
    const job = await jobOrchestrator.cancelJob(jobId);
    res.json(job);
  });

  expressApp.post('/api/jobs/:id/retry-download', async (req: Request, res: Response<Job>) => {
    const jobId = jobIdParamOf(req);
    const job = await jobOrchestrator.retryDownloadJob(jobId);
    res.json(job);
  });

  expressApp.post('/api/jobs/:id/retry-translation', async (req: Request, res: Response<Job>) => {
    const jobId = jobIdParamOf(req);
    const job = await jobOrchestrator.retryTranslationJob(jobId);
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
    const result = await jobOrchestrator.deleteJob(jobId, { deleteFiles });
    res.json(result);
  });

  expressApp.post('/api/jobs/:id/open-folder', async (req: Request, res: Response<OpenVideoFolderResponse>) => {
    const jobId = jobIdParamOf(req);
    const folderPath = await jobOrchestrator.openVideoFolder(jobId);
    res.json({ ok: true, folderPath });
  });

  expressApp.get('/api/events', async (_req: Request, res: Response) => {
    await jobOrchestrator.attachSseClient(res);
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
    await jobLedger.ensureLoaded();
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
    await jobOrchestrator.shutdown();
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
    jobLedger,
    jobOrchestrator,
    hostAdapter,
    checkHealth,
    start,
    stop,
  };
}
