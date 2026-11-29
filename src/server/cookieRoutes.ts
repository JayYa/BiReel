import type { Express, Request, Response } from 'express';
import type {
  ApiErrorResponse,
  CookiesTestResponse,
  PublicSettings,
} from '../shared/types.js';
import type { Clock } from './clock.js';
import {
  diagnoseCookieTestError,
  formatCookieTestSuccessMessage,
  resolveYtDlpCookieArgs,
} from './cookies.js';
import type { HostAdapter } from './hostAdapter.js';
import { validateCookieSourceInput, type SettingsStore } from './settingsStore.js';
import { SyncedCookiesMissingError } from './syncedCookies.js';

function bodyRecord(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  return body && typeof body === 'object' ? Object.fromEntries(Object.entries(body)) : {};
}

export interface CookieRoutesDeps {
  settingsStore: SettingsStore;
  hostAdapter: HostAdapter;
  clock: Clock;
}

export function registerCookieRoutes(expressApp: Express, deps: CookieRoutesDeps): void {
  const { settingsStore, hostAdapter, clock } = deps;

  expressApp.post(
    '/api/settings/cookies/upload',
    async (req: Request, res: Response<PublicSettings | ApiErrorResponse>) => {
      const body = bodyRecord(req);
      try {
        const updated = await settingsStore.saveUploadedCookies(
          typeof body.fileName === 'string' ? body.fileName : undefined,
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
      const body = bodyRecord(req);
      const config = await settingsStore.getConfig();

      let targetCookieSource = config.cookieSource;
      if (body.cookieSource !== undefined) {
        try {
          targetCookieSource = validateCookieSourceInput(body.cookieSource, clock);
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

      let cookieArgs: string[];
      try {
        cookieArgs = await resolveYtDlpCookieArgs(
          targetCookieSource,
          settingsStore.managedCookieFiles(),
        );
      } catch (err) {
        if (!(err instanceof SyncedCookiesMissingError)) {
          throw err;
        }
        res.json({
          ok: false,
          mode: targetCookieSource.mode,
          errorKind: 'synced_cookies_missing',
          message: err.message,
          latencyMs: 0,
        });
        return;
      }

      const startedAt = clock.now();
      const result = await hostAdapter.testCookies({
        ytDlpPath: ytDlpPath || undefined,
        cookieArgs,
      });
      const latencyMs = clock.now() - startedAt;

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
}
