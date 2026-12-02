import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type {
  ApiErrorResponse,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  DeleteJobResponse,
  FolderPickerHealth,
  HealthResponse,
  InspectVideoResponse,
  Job,
  JobsListResponse,
  OpenVideoFolderResponse,
  PickFolderResponse,
  YtDlpFailureKind,
} from '../shared/types.js';
import { registerCookieRoutes } from './cookieRoutes.js';
import { registerCompanionExtensionRoutes } from './companionExtensionRoutes.js';
import { createDeepSeekAdapter, normalizeDeepSeekConfig } from './deepseek.js';
import { FolderPickerUnavailableError } from './folderPicker.js';
import { createSystemHostAdapter, type BinaryVersionResult, type HostAdapter } from './hostAdapter.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { installGuidanceFor } from './installGuidance.js';
import { JobOrchestrator, JobValidationError, type JobQueuedForTranslationHandler } from './jobOrchestrator.js';
import { JobLedger } from './jobLedger.js';
import { loopbackGuard } from './loopbackGuard.js';
import { SettingsStore, settingsUpdateInputOf } from './settingsStore.js';
import type { TranslationPipelineOptions } from './subtitleTranslator.js';
import { normalizeYouTubeUrl, SourceVideoUrlError } from './sourceVideo.js';
import { createVideoFolders } from './videoFolder/index.js';
import { createYtDlp, YtDlpError } from './ytDlp/index.js';

export interface CreateAppOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  hostAdapter?: HostAdapter;
  hostPlatform?: HostPlatform;
  staticDir?: string;
  onJobQueuedForTranslation?: JobQueuedForTranslationHandler;
  translationOptions?: TranslationPipelineOptions;
}

export interface BiReelApp {
  expressApp: Express;
  server: http.Server;
  dataDir: string;
  settingsStore: SettingsStore;
  jobLedger: JobLedger;
  jobOrchestrator: JobOrchestrator;
  hostAdapter: HostAdapter;
  checkHealth: () => Promise<HealthResponse>;
  start: (port?: number, host?: string) => Promise<{ url: string; port: number }>;
  stop: () => Promise<void>;
}

function sendJobRouteError(res: Response<ApiErrorResponse>, err: unknown, fallbackMessage: string): void {
  if (err instanceof JobValidationError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  const message = err instanceof Error ? err.message : fallbackMessage;
  res.status(500).json({ error: message });
}

function handleJobRoute<T>(
  fallbackMessage: string,
  handler: (req: Request, res: Response<T | ApiErrorResponse>) => Promise<void>,
): (req: Request, res: Response<T | ApiErrorResponse>) => Promise<void> {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      sendJobRouteError(res, err, fallbackMessage);
    }
  };
}

const INSPECT_FAILURE_STATUS: Record<YtDlpFailureKind, number> = {
  yt_dlp_missing: 502,
  synced_cookies_missing: 409,
  login_required: 502,
  browser_locked_or_encrypted: 502,
  browser_not_found: 502,
  video_unavailable: 502,
  ffmpeg_missing: 502,
  js_challenge_unsolved: 502,
  unknown: 502,
};

function sendInspectError(res: Response<ApiErrorResponse>, err: unknown): void {
  if (err instanceof YtDlpError) {
    res.status(INSPECT_FAILURE_STATUS[err.failure.kind]).json({ error: err.message, failure: err.failure });
    return;
  }
  if (err instanceof SourceVideoUrlError) {
    res.status(400).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : '解析视频失败' });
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
      clock: hostPlatform.clock,
      host: hostPlatform,
      dataDir: settingsStore.dataDir,
    }),
    hostPlatform,
    onJobQueuedForTranslation: options.onJobQueuedForTranslation,
    translationOptions: options.translationOptions,
  });

  const checkHealth = async (): Promise<HealthResponse> => {
    const config = await settingsStore.getConfig();
    const ytDlpPath = config.binaries.ytDlpPath.trim() || undefined;
    const ffmpegPath = config.binaries.ffmpegPath.trim() || undefined;
    const [ytDlpCheck, ffmpegCheck, folderPicker] = await Promise.all([
      settleBinaryCheck(hostAdapter.checkYtDlp(ytDlpPath), ytDlpPath || 'yt-dlp'),
      settleBinaryCheck(hostAdapter.checkFfmpeg(ffmpegPath), ffmpegPath || 'ffmpeg'),
      settleFolderPickerCheck(hostAdapter.checkFolderPicker()),
    ]);

    const ready = ytDlpCheck.available && ffmpegCheck.available;
    const ytDlpGuidance = installGuidanceFor(hostPlatform.platform, 'yt-dlp');
    const ffmpegGuidance = installGuidanceFor(hostPlatform.platform, 'ffmpeg');
    return {
      status: ready ? 'ready' : 'missing_dependencies',
      platform: hostPlatform.platform,
      ytDlp: {
        available: ytDlpCheck.available,
        version: ytDlpCheck.version,
        resolvedPath: ytDlpCheck.resolvedPath,
        customPath: config.binaries.ytDlpPath,
        installCommand: ytDlpGuidance.installCommand,
        installInstruction: ytDlpGuidance.instruction,
        installHint: ytDlpGuidance.installHint,
        ...(ytDlpCheck.error ? { error: ytDlpCheck.error } : {}),
      },
      ffmpeg: {
        available: ffmpegCheck.available,
        version: ffmpegCheck.version,
        resolvedPath: ffmpegCheck.resolvedPath,
        customPath: config.binaries.ffmpegPath,
        installCommand: ffmpegGuidance.installCommand,
        installInstruction: ffmpegGuidance.instruction,
        installHint: ffmpegGuidance.installHint,
        ...(ffmpegCheck.error ? { error: ffmpegCheck.error } : {}),
      },
      folderPicker,
    };
  };

  const expressApp = express();
  expressApp.use(loopbackGuard);
  expressApp.use(express.json({ limit: '2mb' }));

  expressApp.get('/api/health', async (_req: Request, res: Response<HealthResponse>) => {
    const health = await checkHealth();
    res.json(health);
  });

  expressApp.get('/api/settings', async (_req: Request, res: Response) => {
    const settings = await settingsStore.getPublicSettings();
    res.json(settings);
  });

  expressApp.put('/api/settings', async (req: Request, res: Response) => {
    try {
      const updated = await settingsStore.update(settingsUpdateInputOf(req.body));
      res.json(updated);
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存设置失败';
      res.status(400).json({ error: message } satisfies ApiErrorResponse);
    }
  });

  expressApp.post(
    '/api/settings/pick-folder',
    async (req: Request, res: Response<PickFolderResponse | ApiErrorResponse>) => {
      const body: unknown = req.body;
      const requestedDir =
        typeof body === 'object' && body !== null && 'initialDir' in body && typeof body.initialDir === 'string'
          ? body.initialDir.trim()
          : '';
      const config = await settingsStore.getConfig();
      const initialDir = requestedDir.length > 0 ? requestedDir : config.defaultDownloadDir;
      try {
        const selected = await hostAdapter.pickFolder(initialDir);
        res.json({
          cancelled: selected === null,
          path: selected,
        });
      } catch (err) {
        if (err instanceof FolderPickerUnavailableError) {
          res.status(503).json({ error: err.message, code: err.code });
          return;
        }
        const message = err instanceof Error ? err.message : '打开文件夹选择器失败';
        res.status(500).json({ error: message });
      }
    },
  );

  expressApp.post('/api/settings/deepseek/test', async (req: Request, res: Response<DeepSeekTestResponse>) => {
    const body: unknown = req.body;
    const config = await settingsStore.getConfig();
    const apiKey = deepSeekTestField(body, 'apiKey') ?? config.deepseek.apiKey;
    const baseUrl = deepSeekTestField(body, 'baseUrl') ?? config.deepseek.baseUrl;
    const model = deepSeekTestField(body, 'model') ?? config.deepseek.model;

    let normalized;
    try {
      normalized = normalizeDeepSeekConfig({ apiKey, baseUrl, model });
    } catch (err) {
      res.json({
        ok: false,
        message: err instanceof Error ? err.message : 'DeepSeek Base URL 无效',
        model,
        baseUrl,
        latencyMs: 0,
      });
      return;
    }
    res.json(await createDeepSeekAdapter(normalized, { clock: hostPlatform.clock }).testConnection());
  });

  const handleInspectVideo = async (req: Request, res: Response<InspectVideoResponse | ApiErrorResponse>) => {
    const body: unknown = req.body;
    const rawUrl =
      typeof body === 'object' && body !== null && 'url' in body && typeof body.url === 'string' ? body.url : '';

    try {
      res.json(await ytDlp.inspect(normalizeYouTubeUrl(rawUrl)));
    } catch (err) {
      sendInspectError(res, err);
    }
  };

  expressApp.post('/api/inspect', handleInspectVideo);
  expressApp.post('/api/videos/inspect', handleInspectVideo);

  registerCookieRoutes(expressApp, { settingsStore, ytDlp });
  registerCompanionExtensionRoutes(expressApp, settingsStore.syncedCookies, hostAdapter);

  expressApp.get('/api/jobs', async (_req: Request, res: Response<JobsListResponse>) => {
    res.json(await jobOrchestrator.listJobs());
  });

  expressApp.post(
    '/api/jobs',
    handleJobRoute<Job>('创建下载任务失败', async (req, res) => {
      const body: unknown = req.body;
      const job = await jobOrchestrator.createJob(body);
      res.status(201).json(job);
    }),
  );

  expressApp.post(
    '/api/jobs/:id/cancel',
    handleJobRoute<Job>('取消任务失败', async (req, res) => {
      const jobId = typeof req.params.id === 'string' ? req.params.id : '';
      const job = await jobOrchestrator.cancelJob(jobId);
      res.json(job);
    }),
  );

  expressApp.post(
    '/api/jobs/:id/retry-download',
    handleJobRoute<Job>('重试下载失败', async (req, res) => {
      const jobId = typeof req.params.id === 'string' ? req.params.id : '';
      const job = await jobOrchestrator.retryDownloadJob(jobId);
      res.json(job);
    }),
  );

  expressApp.post(
    '/api/jobs/:id/retry-translation',
    handleJobRoute<Job>('重试翻译失败', async (req, res) => {
      const jobId = typeof req.params.id === 'string' ? req.params.id : '';
      const job = await jobOrchestrator.retryTranslationJob(jobId);
      res.json(job);
    }),
  );

  expressApp.delete(
    '/api/jobs/:id',
    handleJobRoute<DeleteJobResponse>('删除任务记录失败', async (req, res) => {
      const jobId = typeof req.params.id === 'string' ? req.params.id : '';
      const rawQuery = req.query.deleteFiles;
      const body: unknown = req.body;
      const deleteFiles =
        rawQuery === 'true' ||
        rawQuery === '1' ||
        (typeof body === 'object' && body !== null && 'deleteFiles' in body && body.deleteFiles === true);
      const result = await jobOrchestrator.deleteJob(jobId, { deleteFiles });
      res.json(result);
    }),
  );

  expressApp.post(
    '/api/jobs/:id/open-folder',
    handleJobRoute<OpenVideoFolderResponse>('打开所在文件夹失败', async (req, res) => {
      const jobId = typeof req.params.id === 'string' ? req.params.id : '';
      const folderPath = await jobOrchestrator.openVideoFolder(jobId);
      res.json({ ok: true, folderPath });
    }),
  );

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

  expressApp.use('/api', (_req: Request, res: Response<ApiErrorResponse>) => {
    res.status(404).json({ error: '接口不存在' });
  });

  expressApp.use((err: unknown, _req: Request, res: Response<ApiErrorResponse>, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : '服务器内部错误';
    res.status(500).json({ error: message });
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
