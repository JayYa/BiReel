import path from 'node:path';
import type { Express, Request, Response } from 'express';
import type {
  ApiErrorResponse,
  CompanionExtensionIdentity,
  OpenCompanionExtensionFolderResponse,
  SyncedCookiesStatus,
} from '../shared/types.js';
import {
  COMPANION_EXTENSION_ORIGIN,
  parseCookiePush,
  SyncedCookiesInputError,
  type SyncedCookiesStore,
} from './syncedCookies.js';
import type { HostAdapter } from './hostAdapter.js';

export function resolveCompanionExtensionDir(): string {
  return path.resolve(import.meta.dirname, '../../extension');
}

export function registerCompanionExtensionRoutes(
  expressApp: Express,
  syncedCookies: SyncedCookiesStore,
  hostAdapter: HostAdapter,
): void {
  expressApp.post(
    '/api/extension/open-folder',
    async (_req: Request, res: Response<OpenCompanionExtensionFolderResponse | ApiErrorResponse>) => {
      const folderPath = resolveCompanionExtensionDir();
      try {
        await hostAdapter.openFolder(folderPath);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: `打开扩展文件夹失败：${message}` });
        return;
      }
      res.json({ ok: true, folderPath });
    },
  );

  expressApp.get(
    '/api/extension/identity',
    (_req: Request, res: Response<CompanionExtensionIdentity>) => {
      res.json({ app: 'BiReel', protocol: 1 });
    },
  );

  expressApp.post(
    '/api/extension/cookies',
    async (req: Request, res: Response<SyncedCookiesStatus | ApiErrorResponse>) => {
      if (req.get('origin') !== COMPANION_EXTENSION_ORIGIN) {
        res.status(403).json({ error: '只接受来自 BiReel 配套扩展的 Cookies 推送' });
        return;
      }
      let cookies;
      try {
        cookies = parseCookiePush(req.body);
      } catch (err) {
        if (err instanceof SyncedCookiesInputError) {
          res.status(400).json({ error: err.message });
          return;
        }
        throw err;
      }
      res.json(await syncedCookies.save(cookies));
    },
  );
}
