import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type {
  ApiErrorResponse,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  HealthResponse,
  InspectVideoRequest,
  InspectVideoResponse,
  PickFolderResponse,
  SettingsUpdateInput,
} from '../shared/types.js';
import { testDeepSeekConnection } from './deepseek.js';
import { createSystemHostAdapter, type HostAdapter } from './hostAdapter.js';
import { SettingsStore } from './settingsStore.js';
import {
  buildCookieArgs,
  formatYtDlpInspectError,
  normalizeYouTubeUrl,
  parseYtDlpMetadata,
} from './videoInspector.js';

export interface CreateAppOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  hostAdapter?: HostAdapter;
  staticDir?: string;
}

export interface BiReelApp {
  expressApp: Express;
  server: http.Server;
  dataDir: string;
  settingsStore: SettingsStore;
  hostAdapter: HostAdapter;
  start: (port?: number, host?: string) => Promise<{ url: string; port: number }>;
  stop: () => Promise<void>;
}

const YT_DLP_INSTALL_COMMAND = 'winget install yt-dlp.yt-dlp';
const YT_DLP_INSTALL_HINT =
  '未检测到 yt-dlp。可在终端运行 `winget install yt-dlp.yt-dlp` 安装（安装后重开终端/重启 BiReel），或在下方填写自定义 yt-dlp.exe 路径。';

const FFMPEG_INSTALL_COMMAND = 'winget install Gyan.FFmpeg';
const FFMPEG_INSTALL_HINT =
  '未检测到 ffmpeg。可在终端运行 `winget install Gyan.FFmpeg` 安装（安装后重开终端/重启 BiReel），或在下方填写自定义 ffmpeg.exe 路径。';

export function createApp(options: CreateAppOptions = {}): BiReelApp {
  const hostAdapter = options.hostAdapter ?? createSystemHostAdapter();
  const settingsStore = new SettingsStore({
    dataDir: options.dataDir,
    defaultDownloadDir: options.defaultDownloadDir,
  });

  const expressApp = express();
  expressApp.use(express.json({ limit: '2mb' }));

  expressApp.get('/api/health', async (_req: Request, res: Response<HealthResponse>) => {
    const config = await settingsStore.getConfig();
    const [ytDlpCheck, ffmpegCheck] = await Promise.all([
      hostAdapter.checkYtDlp(config.binaries.ytDlpPath || undefined),
      hostAdapter.checkFfmpeg(config.binaries.ffmpegPath || undefined),
    ]);

    const ready = ytDlpCheck.available && ffmpegCheck.available;
    res.json({
      status: ready ? 'ready' : 'missing_dependencies',
      ytDlp: {
        available: ytDlpCheck.available,
        version: ytDlpCheck.version,
        resolvedPath: ytDlpCheck.resolvedPath,
        customPath: config.binaries.ytDlpPath,
        installCommand: YT_DLP_INSTALL_COMMAND,
        installHint: YT_DLP_INSTALL_HINT,
        ...(ytDlpCheck.error ? { error: ytDlpCheck.error } : {}),
      },
      ffmpeg: {
        available: ffmpegCheck.available,
        version: ffmpegCheck.version,
        resolvedPath: ffmpegCheck.resolvedPath,
        customPath: config.binaries.ffmpegPath,
        installCommand: FFMPEG_INSTALL_COMMAND,
        installHint: FFMPEG_INSTALL_HINT,
        ...(ffmpegCheck.error ? { error: ffmpegCheck.error } : {}),
      },
    });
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

      const result = await testDeepSeekConnection({ apiKey, baseUrl, model });
      res.json(result);
    },
  );

  expressApp.post(
    '/api/videos/inspect',
    async (req: Request, res: Response<InspectVideoResponse | ApiErrorResponse>) => {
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
      const cookieArgs = buildCookieArgs(config.cookieSource, settingsStore.getCookiesFilePath());

      try {
        const rawStdout = await hostAdapter.inspectVideo({
          url: normalized.canonicalUrl,
          ytDlpPath: config.binaries.ytDlpPath || undefined,
          cookieArgs,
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
    },
  );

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
    await settingsStore.ensureLoaded();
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
    hostAdapter,
    start,
    stop,
  };
}
