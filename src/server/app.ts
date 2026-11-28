import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type {
  ApiErrorResponse,
  CookiesTestRequest,
  CookiesTestResponse,
  CookieUploadRequest,
  CreateJobRequest,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  DeleteJobResponse,
  FolderPickerHealth,
  HealthResponse,
  InspectVideoRequest,
  InspectVideoResponse,
  Job,
  JobsListResponse,
  OpenJobFolderResponse,
  PickFolderResponse,
  PublicSettings,
  SettingsUpdateInput,
} from '../shared/types.js';
import {
  buildYtDlpCookieArgs,
  diagnoseCookieTestError,
  formatCookieTestSuccessMessage,
  wrapHostAdapterWithCookieSource,
} from './cookies.js';
import { testDeepSeekConnection } from './deepseek.js';
import { FolderPickerUnavailableError } from './folderPicker.js';
import {
  createSystemHostAdapter,
  type BinaryVersionResult,
  type HostAdapter,
} from './hostAdapter.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { installGuidanceFor } from './installGuidance.js';
import {
  JobOrchestrator,
  JobValidationError,
  type JobQueuedForTranslationHandler,
} from './jobOrchestrator.js';
import { JobStore } from './jobStore.js';
import { SettingsStore, validateCookieSourceInput } from './settingsStore.js';
import type { TranslationPipelineOptions } from './subtitleTranslator.js';
import {
  formatYtDlpInspectError,
  normalizeYouTubeUrl,
  parseYtDlpMetadata,
} from './videoInspector.js';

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
  jobStore: JobStore;
  jobOrchestrator: JobOrchestrator;
  hostAdapter: HostAdapter;
  checkHealth: () => Promise<HealthResponse>;
  start: (port?: number, host?: string) => Promise<{ url: string; port: number }>;
  stop: () => Promise<void>;
}

function sendJobRouteError(
  res: Response<ApiErrorResponse>,
  err: unknown,
  fallbackMessage: string,
): void {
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

async function settleFolderPickerCheck(
  check: Promise<FolderPickerHealth>,
): Promise<FolderPickerHealth> {
  try {
    return await check;
  } catch (err) {
    console.warn(`[BiReel] 文件夹选择器检测失败：${errorMessage(err)}`);
    return { available: false, tool: null };
  }
}

export function createApp(options: CreateAppOptions = {}): BiReelApp {
  const hostPlatform = options.hostPlatform ?? currentHostPlatform();
  const settingsStore = new SettingsStore({
    dataDir: options.dataDir,
    defaultDownloadDir: options.defaultDownloadDir,
    hostPlatform,
  });

  const resolveActiveCookieArgs = async (): Promise<string[]> => {
    const config = await settingsStore.getConfig();
    return buildYtDlpCookieArgs(config.cookieSource, settingsStore.getCookiesFilePath());
  };

  const rawHostAdapter = options.hostAdapter ?? createSystemHostAdapter({ hostPlatform });
  const hostAdapter = wrapHostAdapterWithCookieSource(rawHostAdapter, resolveActiveCookieArgs);
  const jobStore = new JobStore(settingsStore.dataDir, hostPlatform.clock);
  const jobOrchestrator = new JobOrchestrator({
    jobStore,
    settingsStore,
    hostAdapter,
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
    const patch = (req.body ?? {}) as SettingsUpdateInput;
    try {
      const updated = await settingsStore.update(patch);
      res.json(updated);
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存设置失败';
      res.status(400).json({ error: message } satisfies ApiErrorResponse);
    }
  });

  expressApp.post(
    '/api/settings/pick-folder',
    async (req: Request, res: Response<PickFolderResponse | ApiErrorResponse>) => {
      const body = (req.body ?? {}) as { initialDir?: string };
      const config = await settingsStore.getConfig();
      const initialDir =
        typeof body.initialDir === 'string' && body.initialDir.trim().length > 0
          ? body.initialDir.trim()
          : config.defaultDownloadDir;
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

  expressApp.post(
    '/api/settings/deepseek/test',
    async (req: Request, res: Response<DeepSeekTestResponse>) => {
      const body = (req.body ?? {}) as DeepSeekTestRequest;
      const config = await settingsStore.getConfig();
      const apiKey =
        typeof body.apiKey === 'string' && body.apiKey.trim().length > 0
          ? body.apiKey.trim()
          : config.deepseek.apiKey;
      const baseUrl =
        typeof body.baseUrl === 'string' && body.baseUrl.trim().length > 0
          ? body.baseUrl.trim()
          : config.deepseek.baseUrl;
      const model =
        typeof body.model === 'string' && body.model.trim().length > 0
          ? body.model.trim()
          : config.deepseek.model;

      const result = await testDeepSeekConnection({ apiKey, baseUrl, model, clock: hostPlatform.clock });
      res.json(result);
    },
  );

  const handleInspectVideo = async (
    req: Request,
    res: Response<InspectVideoResponse | ApiErrorResponse>,
  ) => {
    const body = (req.body ?? {}) as Partial<InspectVideoRequest>;
    const rawUrl = typeof body.url === 'string' ? body.url : '';

    let normalized;
    try {
      normalized = normalizeYouTubeUrl(rawUrl);
    } catch (err) {
      const inspectErr = formatYtDlpInspectError(err);
      res.status(inspectErr.statusCode).json({
        error: inspectErr.message,
        code: inspectErr.code,
      });
      return;
    }

    const config = await settingsStore.getConfig();

    try {
      const rawStdout = await hostAdapter.inspectVideo({
        url: normalized.canonicalUrl,
        ytDlpPath: config.binaries.ytDlpPath || undefined,
      });
      const video = parseYtDlpMetadata(rawStdout, normalized);
      res.json(video);
    } catch (err) {
      const inspectErr = formatYtDlpInspectError(err);
      res.status(inspectErr.statusCode).json({
        error: inspectErr.message,
        code: inspectErr.code,
      });
    }
  };

  expressApp.post('/api/inspect', handleInspectVideo);
  expressApp.post('/api/videos/inspect', handleInspectVideo);

  expressApp.post(
    '/api/settings/cookies/upload',
    async (req: Request, res: Response<PublicSettings | ApiErrorResponse>) => {
      const body = (req.body ?? {}) as Partial<CookieUploadRequest>;
      try {
        const updated = await settingsStore.saveUploadedCookies(
          body.fileName,
          typeof body.content === 'string' ? body.content : '',
        );
        res.json(updated);
      } catch (err) {
        const message = err instanceof Error ? err.message : '上传 cookies.txt 失败';
        res.status(400).json({ error: message });
      }
    },
  );

  expressApp.delete(
    '/api/settings/cookies',
    async (_req: Request, res: Response<PublicSettings | ApiErrorResponse>) => {
      try {
        const updated = await settingsStore.clearUploadedCookies();
        res.json(updated);
      } catch (err) {
        const message = err instanceof Error ? err.message : '清除 cookies.txt 失败';
        res.status(500).json({ error: message });
      }
    },
  );

  expressApp.post(
    '/api/settings/cookies/test',
    async (req: Request, res: Response<CookiesTestResponse | ApiErrorResponse>) => {
      const body = (req.body ?? {}) as CookiesTestRequest;
      const config = await settingsStore.getConfig();

      let targetCookieSource = config.cookieSource;
      if (body.cookieSource !== undefined) {
        try {
          targetCookieSource = validateCookieSourceInput(body.cookieSource, hostPlatform.clock);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Cookie Source 参数无效';
          res.status(400).json({ error: message });
          return;
        }
      }

      const ytDlpPath =
        typeof body.ytDlpPath === 'string' && body.ytDlpPath.trim().length > 0
          ? body.ytDlpPath.trim()
          : config.binaries.ytDlpPath;

      if (targetCookieSource.mode === 'file') {
        const exists = await settingsStore.hasUploadedCookiesFile();
        if (!exists) {
          res.json({
            ok: false,
            mode: 'file',
            errorKind: 'cookies_file_missing',
            message: '尚未上传 cookies.txt 文件，请先上传后再检测。',
            hint: '请先在下方拖拽或点击选择导出的 Netscape 格式 cookies.txt 文件完成上传。',
            latencyMs: 0,
          });
          return;
        }
      }

      const cookieArgs = buildYtDlpCookieArgs(
        targetCookieSource,
        settingsStore.getCookiesFilePath(),
      );
      const startedAt = hostPlatform.clock.now();
      const result = await hostAdapter.testCookies({
        ytDlpPath: ytDlpPath || undefined,
        cookieArgs,
      });
      const latencyMs = hostPlatform.clock.now() - startedAt;

      if (result.ok) {
        res.json({
          ok: true,
          mode: targetCookieSource.mode,
          message: formatCookieTestSuccessMessage(targetCookieSource),
          latencyMs,
        });
        return;
      }

      const diagnostic = diagnoseCookieTestError(result.error ?? '', targetCookieSource);
      res.json({
        ok: false,
        mode: targetCookieSource.mode,
        errorKind: diagnostic.errorKind,
        message: diagnostic.message,
        ...(diagnostic.hint ? { hint: diagnostic.hint } : {}),
        ...(diagnostic.detail ? { detail: diagnostic.detail } : {}),
        latencyMs,
      });
    },
  );

  expressApp.get('/api/jobs', async (_req: Request, res: Response<JobsListResponse>) => {
    const jobs = await jobOrchestrator.listJobs();
    res.json({ jobs });
  });

  expressApp.post(
    '/api/jobs',
    handleJobRoute<Job>('创建下载任务失败', async (req, res) => {
      const body = (req.body ?? {}) as Partial<CreateJobRequest>;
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
      const body = (req.body ?? {}) as { deleteFiles?: unknown };
      const deleteFiles =
        rawQuery === 'true' ||
        rawQuery === '1' ||
        body.deleteFiles === true;
      const result = await jobOrchestrator.deleteJob(jobId, { deleteFiles });
      res.json(result);
    }),
  );

  expressApp.post(
    '/api/jobs/:id/open-folder',
    handleJobRoute<OpenJobFolderResponse>('打开所在文件夹失败', async (req, res) => {
      const jobId = typeof req.params.id === 'string' ? req.params.id : '';
      const folderPath = await jobOrchestrator.openJobFolder(jobId);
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

  expressApp.use(
    (err: unknown, _req: Request, res: Response<ApiErrorResponse>, _next: NextFunction) => {
      const message = err instanceof Error ? err.message : '服务器内部错误';
      res.status(500).json({ error: message });
    },
  );

  const server = http.createServer(expressApp);

  const start = async (port = 3179, host = '127.0.0.1'): Promise<{ url: string; port: number }> => {
    await settingsStore.ensureDataDir();
    await settingsStore.ensureLoaded();
    await jobStore.ensureLoaded();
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
    const addr = server.address() as AddressInfo;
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
    jobStore,
    jobOrchestrator,
    hostAdapter,
    checkHealth,
    start,
    stop,
  };
}
