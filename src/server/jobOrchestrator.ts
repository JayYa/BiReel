import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Response } from 'express';
import type {
  CreateJobRequest,
  DeleteJobResponse,
  Job,
  JobDownloadProgress,
  JobSseEvent,
  JobStatus,
  SubtitleTrack,
} from '../shared/types.js';
import type { HostAdapter, YtDlpDownloadProgress } from './hostAdapter.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import type { JobStore } from './jobStore.js';
import {
  cleanupPartFiles,
  normalizePathForCompare,
  normalizeSubtitleToSrt,
  parseYtDlpProgressLine,
  resolveVideoFolderLayout,
  validateSafeVideoFolderForDeletion,
  type VideoFolderLayout,
} from './mediaFiles.js';
import type { SettingsStore } from './settingsStore.js';
import {
  parseSubtitleCues,
  preprocessSubtitleCues,
  renderBilingualAss,
} from './subtitlePipeline.js';
import {
  translateSubtitleCues,
  type TranslationPipelineOptions,
} from './subtitleTranslator.js';
import {
  isChineseSubtitleLanguage,
  normalizeYouTubeUrl,
  VideoInspectError,
} from './videoInspector.js';

export type JobQueuedForTranslationHandler = (job: Job) => void | Promise<void>;

export class JobValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'JOB_VALIDATION_ERROR') {
    super(message);
    this.name = 'JobValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface JobOrchestratorOptions {
  jobStore: JobStore;
  settingsStore: SettingsStore;
  hostAdapter: HostAdapter;
  /** Host platform information; defaults to the current process. */
  hostPlatform?: HostPlatform;
  onJobQueuedForTranslation?: JobQueuedForTranslationHandler;
  translationOptions?: TranslationPipelineOptions;
}

const VIDEO_CONTAINER_EXTS = ['.mp4', '.mkv', '.webm', '.mov'] as const;
const SUBTITLE_EXTS = ['.vtt', '.srt'] as const;

const ACTIVE_JOB_STATUSES = new Set<JobStatus>([
  'queued_download',
  'downloading',
  'queued_translation',
  'translating',
]);

function waitBounded(promise: Promise<unknown> | null, timeoutMs: number): Promise<void> {
  if (!promise) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
    promise.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const MP4_INCOMPATIBLE_PATTERNS: readonly RegExp[] = [
  /could not write header/i,
  /codec not currently supported in container/i,
  /not supported in mp4/i,
  /tag .* incompatible with output codec/i,
  /muxer does not support/i,
];

function emptyDownloadProgress(): JobDownloadProgress {
  return {
    percent: null,
    speedText: null,
    totalSizeText: null,
    downloadedText: null,
    etaText: null,
  };
}

function formatYtDlpDownloadError(stderr: string, stdout: string, fallback?: string): string {
  const raw = stderr.trim() || stdout.trim() || fallback || '未知错误';
  const lower = raw.toLowerCase();

  if (lower.includes('enoent') || lower.includes('未找到可执行文件')) {
    return '未检测到 yt-dlp 或 ffmpeg，请前往「设置」页检查环境体检或配置自定义路径。';
  }
  if (
    lower.includes('sign in to confirm') ||
    lower.includes('not a bot') ||
    lower.includes('cookies-from-browser') ||
    lower.includes('could not copy')
  ) {
    return 'YouTube 触发登录/人机校验（或浏览器 Cookies 被占用），请前往「设置」页配置或上传 cookies.txt 后重试。';
  }
  if (lower.includes('ffmpeg is not installed') || lower.includes('ffmpeg not found')) {
    return '未检测到 ffmpeg，无法完成无损封装。请前往「设置」页按指引安装 ffmpeg 或填写自定义路径。';
  }

  const errorLines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const highlighted =
    errorLines.find((line) => /^error:/i.test(line)) ?? errorLines[errorLines.length - 1] ?? raw;

  return `下载失败：${highlighted.slice(0, 400)}`;
}

async function validateDefaultDownloadDir(rawDir: string): Promise<string> {
  const trimmed = typeof rawDir === 'string' ? rawDir.trim() : '';
  if (!trimmed) {
    throw new JobValidationError(
      '尚未配置默认下载路径，请先前往「设置」页选择有效的默认下载目录。',
      400,
      'INVALID_DOWNLOAD_DIR',
    );
  }
  if (!path.isAbsolute(trimmed)) {
    throw new JobValidationError(
      '默认下载路径不是有效的绝对路径，请前往「设置」页重新选择默认下载目录。',
      400,
      'INVALID_DOWNLOAD_DIR',
    );
  }

  try {
    const stat = await fs.stat(trimmed);
    if (!stat.isDirectory()) {
      throw new JobValidationError(
        `默认下载路径指向的不是文件夹（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`,
        400,
        'INVALID_DOWNLOAD_DIR',
      );
    }
    return trimmed;
  } catch (err) {
    if (err instanceof JobValidationError) {
      throw err;
    }
    const code = (err as { code?: string } | null)?.code;
    if (code !== 'ENOENT') {
      throw new JobValidationError(
        `无法访问默认下载路径（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`,
        400,
        'INVALID_DOWNLOAD_DIR',
      );
    }
  }

  try {
    await fs.mkdir(trimmed, { recursive: true });
    return trimmed;
  } catch {
    throw new JobValidationError(
      `无法创建默认下载目录（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`,
      400,
      'INVALID_DOWNLOAD_DIR',
    );
  }
}

const SUBTITLE_LANGUAGE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

function validateCreateJobInput(input: Partial<CreateJobRequest>): CreateJobRequest {
  if (!input || typeof input !== 'object' || !input.video || typeof input.video !== 'object') {
    throw new JobValidationError('缺少视频信息，请先解析 YouTube 链接后再开始下载。');
  }
  const video = input.video;
  if (typeof video.videoId !== 'string' || !video.videoId.trim()) {
    throw new JobValidationError('视频 ID 缺失，请重新解析链接。');
  }
  if (typeof video.canonicalUrl !== 'string' || !video.canonicalUrl.trim()) {
    throw new JobValidationError('视频链接缺失，请重新解析链接。');
  }

  let normalizedUrl;
  try {
    normalizedUrl = normalizeYouTubeUrl(video.canonicalUrl);
  } catch (err) {
    const message =
      err instanceof VideoInspectError
        ? err.message
        : '视频链接无效，请重新解析有效的 YouTube 单个视频链接。';
    throw new JobValidationError(message, 400, 'INVALID_VIDEO_URL');
  }

  if (typeof video.title !== 'string' || !video.title.trim()) {
    throw new JobValidationError('视频标题缺失，请重新解析链接。');
  }
  const qualityHeight = Number(input.qualityHeight);
  if (!Number.isFinite(qualityHeight) || qualityHeight <= 0) {
    throw new JobValidationError('请选择有效的视频清晰度。');
  }

  let subtitleTrack: SubtitleTrack | null = null;
  if (input.subtitleTrack !== null && input.subtitleTrack !== undefined) {
    const rawTrack = input.subtitleTrack;
    if (
      typeof rawTrack !== 'object' ||
      typeof rawTrack.languageCode !== 'string' ||
      !rawTrack.languageCode.trim() ||
      (rawTrack.origin !== 'manual' && rawTrack.origin !== 'auto')
    ) {
      throw new JobValidationError('字幕轨道参数无效，请重新选择字幕轨道。');
    }
    const languageCode = rawTrack.languageCode.trim();
    if (!SUBTITLE_LANGUAGE_CODE_RE.test(languageCode)) {
      throw new JobValidationError(
        '字幕语言代码格式无效，请重新选择字幕轨道。',
        400,
        'INVALID_SUBTITLE_TRACK',
      );
    }
    subtitleTrack = {
      id: typeof rawTrack.id === 'string' && rawTrack.id ? rawTrack.id : `${rawTrack.origin}:${languageCode}`,
      languageCode,
      languageName:
        typeof rawTrack.languageName === 'string' && rawTrack.languageName.trim()
          ? rawTrack.languageName.trim()
          : languageCode,
      origin: rawTrack.origin,
      isChinese: isChineseSubtitleLanguage(languageCode),
    };
  }

  return {
    video: {
      ...video,
      videoId: normalizedUrl.videoId,
      canonicalUrl: normalizedUrl.canonicalUrl,
    },
    qualityHeight: Math.round(qualityHeight),
    subtitleTrack,
  };
}

function buildDownloadArgs(params: {
  canonicalUrl: string;
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
  outputTemplate: string;
  mergeOutputFormat: string;
}): string[] {
  const { canonicalUrl, qualityHeight, subtitleTrack, outputTemplate, mergeOutputFormat } = params;
  const formatSelector = `bv*[height<=${qualityHeight}]+ba/b[height<=${qualityHeight}]/bv*+ba/b`;
  const args: string[] = [
    '--no-playlist',
    '--newline',
    '--force-overwrites',
    '-f',
    formatSelector,
    '--merge-output-format',
    mergeOutputFormat,
    '-o',
    outputTemplate,
  ];

  if (subtitleTrack) {
    args.push(subtitleTrack.origin === 'manual' ? '--write-subs' : '--write-auto-subs');
    args.push('--sub-langs', subtitleTrack.languageCode);
    args.push('--sub-format', 'srt/vtt/best');
  }

  args.push('--', canonicalUrl);
  return args;
}

async function listExistingVideoFiles(
  videoFolder: string,
  baseFileName: string,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  let entries: string[];
  try {
    entries = await fs.readdir(videoFolder);
  } catch {
    return result;
  }
  const baseLower = baseFileName.toLowerCase();
  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    const stem = name.slice(0, name.length - ext.length).toLowerCase();
    if (stem === baseLower && (VIDEO_CONTAINER_EXTS as readonly string[]).includes(ext)) {
      const fullPath = path.join(videoFolder, name);
      try {
        const stat = await fs.stat(fullPath);
        result.set(fullPath, stat.mtimeMs);
      } catch {
        // Ignore vanished file
      }
    }
  }
  return result;
}

async function resolveProducedVideoFile(
  videoFolder: string,
  baseFileName: string,
  beforeFiles: Map<string, number>,
): Promise<string | null> {
  const afterFiles = await listExistingVideoFiles(videoFolder, baseFileName);
  if (afterFiles.size === 0) {
    return null;
  }

  // Prefer newly created container file or file whose mtime increased
  const newlyCreated: string[] = [];
  const updated: string[] = [];
  for (const [filePath, mtimeMs] of afterFiles.entries()) {
    const prevMtime = beforeFiles.get(filePath);
    if (prevMtime === undefined) {
      newlyCreated.push(filePath);
    } else if (mtimeMs > prevMtime) {
      updated.push(filePath);
    }
  }

  const pickBest = (candidates: string[]): string => {
    const sorted = [...candidates].sort((a, b) => {
      const extA = path.extname(a).toLowerCase();
      const extB = path.extname(b).toLowerCase();
      if (extA === '.mp4' && extB !== '.mp4') return -1;
      if (extB === '.mp4' && extA !== '.mp4') return 1;
      if (extA === '.mkv' && extB !== '.mkv') return -1;
      if (extB === '.mkv' && extA !== '.mkv') return 1;
      return (afterFiles.get(b) ?? 0) - (afterFiles.get(a) ?? 0);
    });
    return sorted[0]!;
  };

  const chosen =
    newlyCreated.length > 0
      ? pickBest(newlyCreated)
      : updated.length > 0
        ? pickBest(updated)
        : pickBest(Array.from(afterFiles.keys()));

  // Remove stale alternate container files from prior runs (e.g. old .mkv replaced by .mp4)
  for (const existingPath of afterFiles.keys()) {
    if (existingPath !== chosen) {
      await fs.rm(existingPath, { force: true }).catch(() => {});
    }
  }

  return chosen;
}

async function findDownloadedSourceSubtitle(
  videoFolder: string,
  baseFileName: string,
  languageCode: string,
): Promise<string | null> {
  const entries = await fs.readdir(videoFolder);
  const prefix = `${baseFileName}.`.toLowerCase();
  const langLower = languageCode.trim().toLowerCase();
  const rootChineseSrt = `${baseFileName}.srt`.toLowerCase();

  const candidates = entries.filter((name) => {
    const lower = name.toLowerCase();
    if (lower === rootChineseSrt) {
      return false;
    }
    if (!lower.startsWith(prefix)) {
      return false;
    }
    const ext = path.extname(lower);
    return (SUBTITLE_EXTS as readonly string[]).includes(ext);
  });

  if (candidates.length === 0) {
    return null;
  }

  const exactMatches = candidates.filter((name) => {
    const lower = name.toLowerCase();
    const middle = lower.slice(prefix.length, lower.length - path.extname(lower).length);
    return middle === langLower;
  });

  const prefixMatches = candidates.filter((name) => {
    const lower = name.toLowerCase();
    const middle = lower.slice(prefix.length, lower.length - path.extname(lower).length);
    return middle.startsWith(langLower);
  });

  const pool =
    exactMatches.length > 0 ? exactMatches : prefixMatches.length > 0 ? prefixMatches : candidates;

  // Prefer .srt over .vtt if both exist
  pool.sort((a, b) => {
    const extA = path.extname(a).toLowerCase();
    const extB = path.extname(b).toLowerCase();
    if (extA === '.srt' && extB !== '.srt') return -1;
    if (extB === '.srt' && extA !== '.srt') return 1;
    return a.localeCompare(b);
  });

  return path.join(videoFolder, pool[0]!);
}

async function removeIntermediateSubtitleFiles(
  videoFolder: string,
  baseFileName: string,
): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(videoFolder);
  } catch {
    return;
  }
  const prefix = `${baseFileName}.`.toLowerCase();
  const rootChineseSrt = `${baseFileName}.srt`.toLowerCase();
  for (const name of entries) {
    const lower = name.toLowerCase();
    if (lower === rootChineseSrt) continue;
    const ext = path.extname(lower);
    if (lower.startsWith(prefix) && (SUBTITLE_EXTS as readonly string[]).includes(ext)) {
      await fs.rm(path.join(videoFolder, name), { force: true }).catch(() => {});
    }
  }
}

async function removeConflictingRootSubtitles(
  layout: VideoFolderLayout,
  keep: 'none' | 'chinese' | 'bilingual',
): Promise<void> {
  if (keep !== 'chinese') {
    await fs.rm(layout.chineseSubtitlePath, { force: true }).catch(() => {});
  }
  if (keep !== 'bilingual') {
    await fs.rm(layout.bilingualSubtitlePath, { force: true }).catch(() => {});
  }
}

class SerialJobQueue {
  private readonly queue: string[] = [];
  private pumping = false;
  private activeJobId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private activePromise: Promise<void> | null = null;

  constructor(
    private readonly options: {
      isShuttingDown: () => boolean;
      expectedStatus: JobStatus;
      loadJob: (jobId: string) => Promise<Job | null>;
      runJob: (job: Job, signal: AbortSignal) => Promise<void>;
    },
  ) {}

  enqueue(jobId: string): void {
    if (this.options.isShuttingDown()) {
      return;
    }
    const isActivelyRunning =
      this.activeJobId === jobId && !this.activeAbortController?.signal.aborted;
    if (!this.queue.includes(jobId) && !isActivelyRunning) {
      this.queue.push(jobId);
    }
    void this.pump();
  }

  isActive(jobId: string): boolean {
    return this.activeJobId === jobId;
  }

  getActivePromise(jobId: string): Promise<void> | null {
    return this.activeJobId === jobId ? this.activePromise : null;
  }

  abort(jobId: string): boolean {
    if (this.activeJobId === jobId && this.activeAbortController) {
      this.activeAbortController.abort();
      return true;
    }
    const queuedIdx = this.queue.indexOf(jobId);
    if (queuedIdx !== -1) {
      this.queue.splice(queuedIdx, 1);
      return true;
    }
    return false;
  }

  shutdown(): Promise<void> | null {
    this.queue.length = 0;
    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    return this.activePromise;
  }

  private async pump(): Promise<void> {
    if (this.options.isShuttingDown() || this.pumping) {
      return;
    }
    this.pumping = true;
    try {
      while (!this.options.isShuttingDown() && this.queue.length > 0) {
        const nextJobId = this.queue.shift()!;
        const abortController = new AbortController();
        this.activeJobId = nextJobId;
        this.activeAbortController = abortController;

        const runPromise = this.executeOne(nextJobId, abortController.signal).finally(() => {
          if (this.activeAbortController === abortController) {
            this.activeJobId = null;
            this.activeAbortController = null;
            this.activePromise = null;
          }
        });
        this.activePromise = runPromise;

        await runPromise;
      }
    } finally {
      this.pumping = false;
      if (!this.options.isShuttingDown() && this.queue.length > 0) {
        void this.pump();
      }
    }
  }

  private async executeOne(jobId: string, signal: AbortSignal): Promise<void> {
    const job = await this.options.loadJob(jobId);
    if (
      this.options.isShuttingDown() ||
      signal.aborted ||
      !job ||
      job.status !== this.options.expectedStatus
    ) {
      return;
    }
    await this.options.runJob(job, signal);
  }
}

export class JobOrchestrator {
  private readonly jobStore: JobStore;
  private readonly settingsStore: SettingsStore;
  private readonly hostAdapter: HostAdapter;
  private readonly host: HostPlatform;
  private readonly translationOptions: TranslationPipelineOptions;
  private translationHandler: JobQueuedForTranslationHandler | null;

  private readonly downloadQueue: SerialJobQueue;
  private readonly translationQueue: SerialJobQueue;
  private readonly cancellingJobIds = new Set<string>();

  private shuttingDown = false;

  private readonly sseClients = new Set<Response>();
  private readonly heartbeatTimer: ReturnType<typeof setInterval>;

  constructor(options: JobOrchestratorOptions) {
    this.jobStore = options.jobStore;
    this.settingsStore = options.settingsStore;
    this.hostAdapter = options.hostAdapter;
    this.host = options.hostPlatform ?? currentHostPlatform();
    this.translationOptions = options.translationOptions ?? {};
    this.translationHandler = options.onJobQueuedForTranslation ?? null;

    this.downloadQueue = new SerialJobQueue({
      isShuttingDown: () => this.shuttingDown,
      expectedStatus: 'queued_download',
      loadJob: (jobId) => this.jobStore.getById(jobId),
      runJob: (job, signal) => this.runDownloadJob(job, signal),
    });

    this.translationQueue = new SerialJobQueue({
      isShuttingDown: () => this.shuttingDown,
      expectedStatus: 'queued_translation',
      loadJob: (jobId) => this.jobStore.getById(jobId),
      runJob: (job, signal) => this.runTranslationJob(job, signal),
    });

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.sseClients) {
        if (!client.writableEnded) {
          client.write(': keepalive\n\n');
        }
      }
    }, 25_000);
    this.heartbeatTimer.unref?.();
  }

  registerTranslationHandler(handler: JobQueuedForTranslationHandler | null): void {
    this.translationHandler = handler;
  }

  async attachSseClient(res: Response): Promise<void> {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    this.sseClients.add(res);
    res.on('close', () => {
      this.sseClients.delete(res);
    });

    const jobs = await this.jobStore.list();
    this.writeSseEvent(res, { type: 'snapshot', jobs });
  }

  broadcast(event: JobSseEvent): void {
    for (const client of this.sseClients) {
      if (client.writableEnded) {
        this.sseClients.delete(client);
        continue;
      }
      this.writeSseEvent(client, event);
    }
  }

  private writeSseEvent(res: Response, event: JobSseEvent): void {
    if (res.writableEnded) {
      return;
    }
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  async listJobs(): Promise<Job[]> {
    return this.jobStore.list();
  }

  async getJob(id: string): Promise<Job | null> {
    return this.jobStore.getById(id);
  }

  async updateJob(jobId: string, updater: (current: Job) => Job): Promise<Job | null> {
    const updated = await this.jobStore.update(jobId, (current) => ({
      ...updater(current),
      updatedAt: new Date().toISOString(),
    }));
    if (updated) {
      this.broadcast({ type: 'job_updated', job: updated });
    }
    return updated;
  }

  private async updateJobIf(
    jobId: string,
    predicate: (current: Job) => boolean,
    updater: (current: Job) => Job,
    options: { broadcast?: boolean; allowDuringCancel?: boolean } = {},
  ): Promise<{ job: Job | null; updated: boolean }> {
    let didUpdate = false;
    const job = await this.jobStore.update(jobId, (current) => {
      if (!options.allowDuringCancel && this.cancellingJobIds.has(jobId)) {
        return current;
      }
      if (!predicate(current)) {
        return current;
      }
      didUpdate = true;
      return {
        ...updater(current),
        updatedAt: new Date().toISOString(),
      };
    });
    if (job && didUpdate && options.broadcast !== false) {
      this.broadcast({ type: 'job_updated', job });
    }
    return { job, updated: didUpdate };
  }

  async createJob(rawInput: Partial<CreateJobRequest>): Promise<Job> {
    const input = validateCreateJobInput(rawInput);
    const config = await this.settingsStore.getConfig();

    if (input.subtitleTrack && !input.subtitleTrack.isChinese && !config.deepseek.apiKey.trim()) {
      throw new JobValidationError(
        '尚未配置 DeepSeek API Key，无法翻译非中文字幕。请先前往「设置」页填写并保存 DeepSeek API Key。',
        400,
        'MISSING_DEEPSEEK_API_KEY',
      );
    }

    const downloadDir = await validateDefaultDownloadDir(config.defaultDownloadDir);
    const layout = resolveVideoFolderLayout(
      downloadDir,
      input.video.title,
      input.video.videoId,
      input.subtitleTrack,
    );

    const now = new Date().toISOString();
    const job: Job = {
      id: crypto.randomUUID(),
      videoId: input.video.videoId,
      canonicalUrl: input.video.canonicalUrl,
      title: input.video.title,
      channel: input.video.channel ?? null,
      thumbnailUrl: input.video.thumbnailUrl ?? null,
      durationSeconds: input.video.durationSeconds ?? null,
      durationText: input.video.durationText || '未知时长',
      qualityHeight: input.qualityHeight,
      qualityLabel: `${input.qualityHeight}p`,
      subtitleTrack: input.subtitleTrack,
      status: 'queued_download',
      downloadProgress: emptyDownloadProgress(),
      translationProgress: null,
      output: {
        videoFolder: layout.videoFolder,
        baseFileName: layout.baseFileName,
        videoFilePath: null,
        chineseSubtitlePath: null,
        sourceSubtitlePath: null,
        bilingualSubtitlePath: null,
      },
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };

    const persisted = await this.jobStore.add(job);
    this.broadcast({ type: 'job_updated', job: persisted });
    this.enqueueDownload(persisted.id);
    return persisted;
  }

  enqueueDownload(jobId: string): void {
    this.downloadQueue.enqueue(jobId);
  }

  abortActiveDownload(jobId: string): boolean {
    return this.downloadQueue.abort(jobId);
  }

  enqueueTranslation(jobId: string): void {
    this.translationQueue.enqueue(jobId);
  }

  abortActiveTranslation(jobId: string): boolean {
    return this.translationQueue.abort(jobId);
  }

  async cancelJob(jobId: string): Promise<Job> {
    const existing = await this.jobStore.getById(jobId);
    if (!existing) {
      throw new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
    }
    if (!ACTIVE_JOB_STATUSES.has(existing.status)) {
      throw new JobValidationError(
        '当前任务已结束，无法取消。',
        409,
        'JOB_NOT_CANCELLABLE',
      );
    }

    this.cancellingJobIds.add(jobId);
    try {
      const activeDownloadToAwait = this.downloadQueue.getActivePromise(jobId);
      const activeTranslationToAwait = this.translationQueue.getActivePromise(jobId);

      this.abortActiveDownload(jobId);
      this.abortActiveTranslation(jobId);

      await Promise.all([
        waitBounded(activeDownloadToAwait, 2000),
        waitBounded(activeTranslationToAwait, 2000),
      ]);

      if (existing.output.videoFolder) {
        await cleanupPartFiles(existing.output.videoFolder).catch(() => {});
      }

      const { job: updated, updated: transitioned } = await this.updateJobIf(
        jobId,
        (current) => ACTIVE_JOB_STATUSES.has(current.status),
        (current) => ({
          ...current,
          status: 'cancelled',
          errorMessage: null,
        }),
        { allowDuringCancel: true },
      );
      if (!updated) {
        throw new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
      }
      if (!transitioned) {
        throw new JobValidationError(
          '当前任务已结束，无法取消。',
          409,
          'JOB_NOT_CANCELLABLE',
        );
      }

      return updated;
    } finally {
      this.cancellingJobIds.delete(jobId);
    }
  }

  async retryDownloadJob(jobId: string): Promise<Job> {
    const job = await this.jobStore.getById(jobId);
    if (!job) {
      throw new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
    }
    if (job.status !== 'download_failed' && job.status !== 'cancelled') {
      throw new JobValidationError(
        '仅支持对「下载失败」或「已取消」的任务重试下载。',
        409,
        'JOB_RETRY_DOWNLOAD_NOT_ALLOWED',
      );
    }

    const config = await this.settingsStore.getConfig();
    if (job.subtitleTrack && !job.subtitleTrack.isChinese && !config.deepseek.apiKey.trim()) {
      throw new JobValidationError(
        '尚未配置 DeepSeek API Key，无法翻译非中文字幕。请先前往「设置」页填写并保存 DeepSeek API Key。',
        400,
        'MISSING_DEEPSEEK_API_KEY',
      );
    }

    const downloadDir = await validateDefaultDownloadDir(config.defaultDownloadDir);
    const layout = resolveVideoFolderLayout(
      downloadDir,
      job.title,
      job.videoId,
      job.subtitleTrack,
    );

    const { job: updated, updated: transitioned } = await this.updateJobIf(
      jobId,
      (current) => current.status === 'download_failed' || current.status === 'cancelled',
      (current) => ({
        ...current,
        status: 'queued_download',
        errorMessage: null,
        completedAt: null,
        downloadProgress: emptyDownloadProgress(),
        translationProgress: null,
        output: {
          videoFolder: layout.videoFolder,
          baseFileName: layout.baseFileName,
          videoFilePath: null,
          chineseSubtitlePath: null,
          sourceSubtitlePath: null,
          bilingualSubtitlePath: null,
        },
      }),
    );
    if (!updated) {
      throw new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
    }
    if (!transitioned) {
      throw new JobValidationError(
        '仅支持对「下载失败」或「已取消」的任务重试下载。',
        409,
        'JOB_RETRY_DOWNLOAD_NOT_ALLOWED',
      );
    }

    this.enqueueDownload(updated.id);
    return updated;
  }

  async retryTranslationJob(jobId: string): Promise<Job> {
    const job = await this.jobStore.getById(jobId);
    if (!job) {
      throw new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
    }
    if (ACTIVE_JOB_STATUSES.has(job.status)) {
      throw new JobValidationError(
        '任务正在进行中，无法重试翻译。',
        409,
        'JOB_IS_ACTIVE',
      );
    }
    if (!job.subtitleTrack || job.subtitleTrack.isChinese) {
      throw new JobValidationError(
        '该任务未选择非中文字幕，无需执行翻译。',
        400,
        'TRANSLATION_NOT_APPLICABLE',
      );
    }

    const config = await this.settingsStore.getConfig();
    if (!config.deepseek.apiKey.trim()) {
      throw new JobValidationError(
        '尚未配置 DeepSeek API Key，无法重试翻译。请先前往「设置」页填写并保存 DeepSeek API Key。',
        400,
        'MISSING_DEEPSEEK_API_KEY',
      );
    }

    const sourceSubtitlePath = job.output.sourceSubtitlePath;
    if (!sourceSubtitlePath) {
      throw new JobValidationError(
        '未找到本地原始字幕（Source Subtitle）文件，请点击「重试下载」重新获取视频与字幕。',
        400,
        'SOURCE_SUBTITLE_MISSING',
      );
    }

    try {
      const stat = await fs.stat(sourceSubtitlePath);
      if (!stat.isFile() || stat.size === 0) {
        throw new Error('Invalid source subtitle file');
      }
    } catch {
      throw new JobValidationError(
        `本地原始字幕（Source Subtitle）文件缺失或为空（${sourceSubtitlePath}），请点击「重试下载」重新获取。`,
        400,
        'SOURCE_SUBTITLE_MISSING',
      );
    }

    const { job: updated, updated: transitioned } = await this.updateJobIf(
      jobId,
      (current) => !ACTIVE_JOB_STATUSES.has(current.status),
      (current) => ({
        ...current,
        status: 'queued_translation',
        errorMessage: null,
        completedAt: null,
        translationProgress: null,
      }),
    );
    if (!updated) {
      throw new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
    }
    if (!transitioned) {
      throw new JobValidationError(
        '任务正在进行中，无法重试翻译。',
        409,
        'JOB_IS_ACTIVE',
      );
    }

    if (!this.shuttingDown) {
      if (this.translationHandler) {
        const handler = this.translationHandler;
        queueMicrotask(() => {
          void Promise.resolve(handler(updated)).catch(() => {});
        });
      } else {
        queueMicrotask(() => {
          this.enqueueTranslation(updated.id);
        });
      }
    }

    return updated;
  }

  async deleteJob(
    jobId: string,
    options: { deleteFiles?: boolean } = {},
  ): Promise<DeleteJobResponse> {
    const job = await this.jobStore.getById(jobId);
    if (!job) {
      throw new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
    }
    if (ACTIVE_JOB_STATUSES.has(job.status)) {
      throw new JobValidationError(
        '进行中的任务无法直接删除，请先点击「取消」中止任务后再删除。',
        409,
        'JOB_IS_ACTIVE',
      );
    }

    let deletedFiles = false;
    if (options.deleteFiles) {
      const config = await this.settingsStore.getConfig();
      const validation = validateSafeVideoFolderForDeletion(job.output.videoFolder, {
        videoId: job.videoId,
        defaultDownloadDir: config.defaultDownloadDir,
        dataDir: this.jobStore.dataDir,
        hostPlatform: this.host,
      });
      if (!validation.safe || !validation.resolvedPath) {
        throw new JobValidationError(
          validation.reason ?? '目标本地文件夹路径不安全，已阻止删除。',
          400,
          'UNSAFE_VIDEO_FOLDER_PATH',
        );
      }

      const targetResolved = validation.resolvedPath;
      const targetComparable = normalizePathForCompare(targetResolved, this.host);
      const allJobs = await this.jobStore.list();
      const sharedWithActiveJob = allJobs.some((other) => {
        if (other.id === jobId || !ACTIVE_JOB_STATUSES.has(other.status)) {
          return false;
        }
        const otherFolder = other.output.videoFolder?.trim();
        if (!otherFolder) return false;
        return normalizePathForCompare(otherFolder, this.host) === targetComparable;
      });
      if (sharedWithActiveJob) {
        throw new JobValidationError(
          '该本地文件夹正被另一个进行中的任务使用，请先取消该任务后再删除文件夹。',
          409,
          'VIDEO_FOLDER_IN_USE',
        );
      }

      try {
        const stat = await fs.lstat(targetResolved);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new JobValidationError(
            '目标路径不是常规本地文件夹，已阻止删除磁盘目录。',
            400,
            'UNSAFE_VIDEO_FOLDER_PATH',
          );
        }
        await fs.rm(targetResolved, { recursive: true, force: true });
        deletedFiles = true;
      } catch (err) {
        if (err instanceof JobValidationError) {
          throw err;
        }
        const code = (err as { code?: string } | null)?.code;
        if (code !== 'ENOENT') {
          throw new JobValidationError(
            `删除本地文件夹失败：${err instanceof Error ? err.message : String(err)}`,
            500,
            'DELETE_FILES_FAILED',
          );
        }
      }
    }

    await this.jobStore.remove(jobId);
    this.broadcast({ type: 'job_deleted', jobId });
    return {
      ok: true,
      jobId,
      deletedFiles,
    };
  }

  async openJobFolder(jobId: string): Promise<string> {
    const job = await this.jobStore.getById(jobId);
    if (!job) {
      throw new JobValidationError('未找到对应的任务记录。', 404, 'JOB_NOT_FOUND');
    }
    const folderPath = job.output.videoFolder;
    if (!folderPath) {
      throw new JobValidationError('该任务尚未生成本地文件夹。', 404, 'VIDEO_FOLDER_NOT_FOUND');
    }
    try {
      const stat = await fs.stat(folderPath);
      if (!stat.isDirectory()) {
        throw new Error('Not a directory');
      }
    } catch {
      throw new JobValidationError(
        `对应的本地文件夹不存在或已被移除（${folderPath}）。`,
        404,
        'VIDEO_FOLDER_NOT_FOUND',
      );
    }

    await this.hostAdapter.openFolder(folderPath);
    return folderPath;
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    clearInterval(this.heartbeatTimer);

    const activeDownload = this.downloadQueue.shutdown();
    const activeTranslation = this.translationQueue.shutdown();
    await Promise.all([
      activeDownload?.catch(() => {}),
      activeTranslation?.catch(() => {}),
    ]);

    for (const client of this.sseClients) {
      if (!client.writableEnded) {
        client.end();
      }
    }
    this.sseClients.clear();

    await this.jobStore.flush();
  }

  private async runDownloadJob(initialJob: Job, signal: AbortSignal): Promise<void> {
    const { job: downloadingJob, updated: enteredDownloading } = await this.updateJobIf(
      initialJob.id,
      (current) => current.status === 'queued_download',
      (current) => ({
        ...current,
        status: 'downloading',
        errorMessage: null,
        downloadProgress: {
          percent: 0,
          speedText: null,
          totalSizeText: null,
          downloadedText: null,
          etaText: null,
        },
      }),
    );
    if (!downloadingJob || !enteredDownloading || this.shuttingDown || signal.aborted) {
      return;
    }

    let lastBroadcastAt = 0;
    let currentProgress: JobDownloadProgress = structuredClone(downloadingJob.downloadProgress);

    const handleProgress = (rawProgress: YtDlpDownloadProgress) => {
      if (this.shuttingDown || signal.aborted) {
        return;
      }
      const parsedFromLine = rawProgress.rawLine
        ? parseYtDlpProgressLine(rawProgress.rawLine)
        : null;
      const percent = rawProgress.percent ?? parsedFromLine?.percent;
      const speedText = rawProgress.speedText ?? parsedFromLine?.speedText;
      const totalSizeText = rawProgress.totalSizeText ?? parsedFromLine?.totalSizeText;
      const downloadedText = rawProgress.downloadedText ?? parsedFromLine?.downloadedText;
      const etaText = rawProgress.etaText ?? parsedFromLine?.etaText;

      if (
        percent === undefined &&
        speedText === undefined &&
        totalSizeText === undefined &&
        downloadedText === undefined &&
        etaText === undefined
      ) {
        return;
      }

      currentProgress = {
        percent: percent !== undefined ? Math.round(percent * 10) / 10 : currentProgress.percent,
        speedText: speedText ?? currentProgress.speedText,
        totalSizeText: totalSizeText ?? currentProgress.totalSizeText,
        downloadedText: downloadedText ?? currentProgress.downloadedText,
        etaText: etaText ?? currentProgress.etaText,
      };

      const now = Date.now();
      const shouldPush =
        now - lastBroadcastAt >= 80 ||
        currentProgress.percent === 100 ||
        lastBroadcastAt === 0;
      if (shouldPush) {
        lastBroadcastAt = now;
        const snapshotProgress = structuredClone(currentProgress);
        void this.updateJobIf(
          initialJob.id,
          (current) => current.status === 'downloading',
          (current) => ({ ...current, downloadProgress: snapshotProgress }),
        );
      }
    };

    let activeVideoFolder = initialJob.output.videoFolder;

    try {
      const config = await this.settingsStore.getConfig();
      const downloadDir = await validateDefaultDownloadDir(config.defaultDownloadDir);
      const layout = resolveVideoFolderLayout(
        downloadDir,
        initialJob.title,
        initialJob.videoId,
        initialJob.subtitleTrack,
      );
      activeVideoFolder = layout.videoFolder;

      await fs.mkdir(layout.videoFolder, { recursive: true });
      const beforeVideoFiles = await listExistingVideoFiles(layout.videoFolder, layout.baseFileName);
      if (initialJob.subtitleTrack) {
        await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
      }

      const outputTemplate = path.join(layout.videoFolder, `${layout.baseFileName}.%(ext)s`);
      const primaryArgs = buildDownloadArgs({
        canonicalUrl: initialJob.canonicalUrl,
        qualityHeight: initialJob.qualityHeight,
        subtitleTrack: initialJob.subtitleTrack,
        outputTemplate,
        mergeOutputFormat: 'mp4/mkv',
      });

      if (this.shuttingDown || signal.aborted) {
        return;
      }

      let result = await this.hostAdapter.downloadWithYtDlp({
        args: primaryArgs,
        cwd: layout.videoFolder,
        ytDlpPath: config.binaries.ytDlpPath || undefined,
        ffmpegPath: config.binaries.ffmpegPath || undefined,
        signal,
        onProgress: handleProgress,
      });

      if (this.shuttingDown || signal.aborted) {
        return;
      }

      // Explicit fallback retry to .mkv if yt-dlp/ffmpeg reported an MP4 container codec incompatibility
      if (
        result.exitCode !== 0 &&
        MP4_INCOMPATIBLE_PATTERNS.some((re) => re.test(`${result.stderr}\n${result.stdout}`))
      ) {
        const mkvFallbackArgs = buildDownloadArgs({
          canonicalUrl: initialJob.canonicalUrl,
          qualityHeight: initialJob.qualityHeight,
          subtitleTrack: initialJob.subtitleTrack,
          outputTemplate,
          mergeOutputFormat: 'mkv',
        });
        result = await this.hostAdapter.downloadWithYtDlp({
          args: mkvFallbackArgs,
          cwd: layout.videoFolder,
          ytDlpPath: config.binaries.ytDlpPath || undefined,
          ffmpegPath: config.binaries.ffmpegPath || undefined,
          signal,
          onProgress: handleProgress,
        });
      }

      if (this.shuttingDown || signal.aborted) {
        return;
      }

      if (result.exitCode !== 0) {
        await this.updateJobIf(
          initialJob.id,
          (current) => current.status === 'downloading',
          (current) => ({
            ...current,
            status: 'download_failed',
            errorMessage: formatYtDlpDownloadError(result.stderr, result.stdout),
          }),
        );
        return;
      }

      const videoFilePath = await resolveProducedVideoFile(
        layout.videoFolder,
        layout.baseFileName,
        beforeVideoFiles,
      );
      if (!videoFilePath) {
        await this.updateJobIf(
          initialJob.id,
          (current) => current.status === 'downloading',
          (current) => ({
            ...current,
            status: 'download_failed',
            errorMessage: '下载进程已结束，但未在目标目录中找到生成的视频文件（.mp4 / .mkv）。',
          }),
        );
        return;
      }

      const finishedProgress: JobDownloadProgress = {
        ...currentProgress,
        percent: 100,
      };

      // Branch 1: No subtitle selected -> clean stale root subtitles & completed
      if (!initialJob.subtitleTrack) {
        await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
        await removeConflictingRootSubtitles(layout, 'none');
        if (this.shuttingDown || signal.aborted) {
          return;
        }
        const completedAt = new Date().toISOString();
        await this.updateJobIf(
          initialJob.id,
          (current) => current.status === 'downloading',
          (current) => ({
            ...current,
            status: 'completed',
            downloadProgress: finishedProgress,
            output: {
              ...current.output,
              videoFolder: layout.videoFolder,
              baseFileName: layout.baseFileName,
              videoFilePath,
              chineseSubtitlePath: null,
              sourceSubtitlePath: null,
              bilingualSubtitlePath: null,
            },
            errorMessage: null,
            completedAt,
          }),
        );
        return;
      }

      // Locate downloaded Source Subtitle written by yt-dlp
      const downloadedSourceSubtitlePath = await findDownloadedSourceSubtitle(
        layout.videoFolder,
        layout.baseFileName,
        initialJob.subtitleTrack.languageCode,
      );
      if (this.shuttingDown || signal.aborted) {
        return;
      }
      if (!downloadedSourceSubtitlePath) {
        await this.updateJobIf(
          initialJob.id,
          (current) => current.status === 'downloading',
          (current) => ({
            ...current,
            status: 'download_failed',
            output: {
              ...current.output,
              videoFolder: layout.videoFolder,
              baseFileName: layout.baseFileName,
              videoFilePath,
            },
            errorMessage: `未找到下载的字幕文件（${initialJob.subtitleTrack!.languageCode}），请重试或更换字幕轨道。`,
          }),
        );
        return;
      }

      const sourceSubtitleContent = await fs.readFile(downloadedSourceSubtitlePath, 'utf8');
      if (this.shuttingDown || signal.aborted) {
        return;
      }
      const normalizedSrt = normalizeSubtitleToSrt(sourceSubtitleContent);

      // Branch 2: Chinese Subtitle -> <Cleaned Title>.srt alongside video, remove stale .ass, skip translation -> completed
      if (initialJob.subtitleTrack.isChinese) {
        await fs.writeFile(layout.chineseSubtitlePath, normalizedSrt, 'utf8');
        if (path.resolve(downloadedSourceSubtitlePath) !== path.resolve(layout.chineseSubtitlePath)) {
          await fs.rm(downloadedSourceSubtitlePath, { force: true }).catch(() => {});
        }
        await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
        await removeConflictingRootSubtitles(layout, 'chinese');
        if (this.shuttingDown || signal.aborted) {
          return;
        }

        const completedAt = new Date().toISOString();
        await this.updateJobIf(
          initialJob.id,
          (current) => current.status === 'downloading',
          (current) => ({
            ...current,
            status: 'completed',
            downloadProgress: finishedProgress,
            output: {
              ...current.output,
              videoFolder: layout.videoFolder,
              baseFileName: layout.baseFileName,
              videoFilePath,
              chineseSubtitlePath: layout.chineseSubtitlePath,
              sourceSubtitlePath: null,
              bilingualSubtitlePath: null,
            },
            errorMessage: null,
            completedAt,
          }),
        );
        return;
      }

      // Branch 3: Non-Chinese SubtitleTrack -> source/<Cleaned Title>.<lang>.srt, remove stale root .srt/.ass -> queued_translation
      const sourceSubtitlePath = layout.sourceSubtitlePath!;
      await fs.mkdir(layout.sourceSubtitlesDir, { recursive: true });
      await fs.writeFile(sourceSubtitlePath, normalizedSrt, 'utf8');
      await fs.rm(downloadedSourceSubtitlePath, { force: true }).catch(() => {});
      await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
      await removeConflictingRootSubtitles(layout, 'none');
      if (this.shuttingDown || signal.aborted) {
        return;
      }

      const { job: queuedForTranslationJob, updated: queuedForTranslation } =
        await this.updateJobIf(
          initialJob.id,
          (current) => current.status === 'downloading',
          (current) => ({
            ...current,
            status: 'queued_translation',
            downloadProgress: finishedProgress,
            output: {
              ...current.output,
              videoFolder: layout.videoFolder,
              baseFileName: layout.baseFileName,
              videoFilePath,
              chineseSubtitlePath: null,
              sourceSubtitlePath,
              bilingualSubtitlePath: null,
            },
            errorMessage: null,
          }),
        );

      // Trigger translation asynchronously so the serial download queue never blocks on translation
      if (queuedForTranslationJob && queuedForTranslation && !this.shuttingDown) {
        if (this.translationHandler) {
          const handler = this.translationHandler;
          queueMicrotask(() => {
            void Promise.resolve(handler(queuedForTranslationJob)).catch(() => {});
          });
        } else {
          queueMicrotask(() => {
            this.enqueueTranslation(queuedForTranslationJob.id);
          });
        }
      }
    } catch (err) {
      if (this.shuttingDown || signal.aborted) {
        return;
      }
      const message =
        err instanceof JobValidationError
          ? err.message
          : formatYtDlpDownloadError('', '', err instanceof Error ? err.message : String(err));
      await this.updateJobIf(
        initialJob.id,
        (current) => current.status === 'downloading',
        (current) => ({
          ...current,
          status: 'download_failed',
          errorMessage: message,
        }),
      );
    } finally {
      if (signal.aborted && !this.shuttingDown && activeVideoFolder) {
        await cleanupPartFiles(activeVideoFolder).catch(() => {});
      }
    }
  }

  private async runTranslationJob(initialJob: Job, signal: AbortSignal): Promise<void> {
    const subtitleTrack = initialJob.subtitleTrack;
    const sourceSubtitlePath = initialJob.output.sourceSubtitlePath;

    if (!subtitleTrack || subtitleTrack.isChinese) {
      return;
    }

    if (!sourceSubtitlePath) {
      await this.updateJobIf(
        initialJob.id,
        (current) =>
          current.status === 'queued_translation' || current.status === 'translating',
        (current) => ({
          ...current,
          status: 'translation_failed',
          errorMessage: '未找到原始 Source Subtitle 文件，请重新下载后再试。',
        }),
      );
      return;
    }

    try {
      const sourceSubtitleContent = await fs.readFile(sourceSubtitlePath, 'utf8');
      if (this.shuttingDown || signal.aborted) {
        return;
      }

      const parsedCues = parseSubtitleCues(sourceSubtitleContent);
      const preparedCues = preprocessSubtitleCues(parsedCues, subtitleTrack.origin);
      if (preparedCues.length === 0) {
        throw new Error('预处理后的字幕内容为空，无法翻译。');
      }

      const { job: translatingJob, updated: enteredTranslating } = await this.updateJobIf(
        initialJob.id,
        (current) => current.status === 'queued_translation',
        (current) => ({
          ...current,
          status: 'translating',
          errorMessage: null,
          translationProgress: {
            completedCues: 0,
            totalCues: preparedCues.length,
          },
        }),
      );
      if (!translatingJob || !enteredTranslating || this.shuttingDown || signal.aborted) {
        return;
      }

      const config = await this.settingsStore.getConfig();
      if (!config.deepseek.apiKey.trim()) {
        throw new Error(
          '尚未配置 DeepSeek API Key，请前往「设置」页填写并保存后点击「仅重试翻译」。',
        );
      }

      const bilingualCues = await translateSubtitleCues({
        cues: preparedCues,
        sourceLanguage: `${subtitleTrack.languageName} (${subtitleTrack.languageCode})`,
        videoTitle: initialJob.title,
        config: config.deepseek,
        signal,
        ...this.translationOptions,
        onProgress: (progress) => {
          if (this.shuttingDown || signal.aborted) {
            return;
          }
          const snapshot = { ...progress };
          void this.updateJobIf(
            initialJob.id,
            (current) => current.status === 'translating',
            (current) => ({ ...current, translationProgress: snapshot }),
          );
        },
      });

      if (this.shuttingDown || signal.aborted) {
        return;
      }

      const assContent = renderBilingualAss(bilingualCues, { title: initialJob.title });
      const bilingualSubtitlePath = path.join(
        initialJob.output.videoFolder,
        `${initialJob.output.baseFileName}.ass`,
      );
      await fs.mkdir(initialJob.output.videoFolder, { recursive: true });
      await fs.writeFile(bilingualSubtitlePath, assContent, 'utf8');
      await fs
        .rm(path.join(initialJob.output.videoFolder, `${initialJob.output.baseFileName}.srt`), {
          force: true,
        })
        .catch(() => {});

      if (this.shuttingDown || signal.aborted) {
        return;
      }

      const completedAt = new Date().toISOString();
      await this.updateJobIf(
        initialJob.id,
        (current) => current.status === 'translating',
        (current) => ({
          ...current,
          status: 'completed',
          translationProgress: {
            completedCues: preparedCues.length,
            totalCues: preparedCues.length,
          },
          output: {
            ...current.output,
            chineseSubtitlePath: null,
            bilingualSubtitlePath,
          },
          errorMessage: null,
          completedAt,
        }),
      );
    } catch (err) {
      if (this.shuttingDown || signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      const message =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : '字幕翻译失败，请检查 DeepSeek 配置或网络连接后重试翻译。';
      await this.updateJobIf(
        initialJob.id,
        (current) =>
          current.status === 'queued_translation' || current.status === 'translating',
        (current) => ({
          ...current,
          status: 'translation_failed',
          errorMessage: message,
        }),
      );
    }
  }
}
