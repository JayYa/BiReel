import type { Express, Request, Response } from 'express';
import type {
  ApiErrorResponse,
  CompanionExtensionIdentity,
  SyncedCookiesStatus,
} from '../shared/types.js';
import {
  COMPANION_EXTENSION_ORIGIN,
  parseCookiePush,
  SyncedCookiesInputError,
  type SyncedCookiesStore,
} from './syncedCookies.js';

export function registerCompanionExtensionRoutes(
  expressApp: Express,
  syncedCookies: SyncedCookiesStore,
): void {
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
