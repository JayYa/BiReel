import path from 'node:path';
import type { Express, Request, Response } from 'express';
import type {
  CompanionExtensionIdentity,
  OpenCompanionExtensionFolderResponse,
  SyncedCookiesStatus,
} from '../shared/types.js';
import {
  COMPANION_EXTENSION_ORIGIN,
  CookiePushOriginError,
  parseCookiePush,
  type SyncedCookiesStore,
} from './settings/index.js';
import type { DesktopShell } from './desktopShell.js';

export function resolveCompanionExtensionDir(): string {
  return path.resolve(import.meta.dirname, '../../extension');
}

export function registerCompanionExtensionRoutes(
  expressApp: Express,
  syncedCookies: SyncedCookiesStore,
  desktopShell: Pick<DesktopShell, 'openFolder'>,
): void {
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
    if (req.get('origin') !== COMPANION_EXTENSION_ORIGIN) {
      throw new CookiePushOriginError();
    }
    res.json(await syncedCookies.save(parseCookiePush(req.body)));
  });
}
