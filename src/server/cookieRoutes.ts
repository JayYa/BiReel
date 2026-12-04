import type { Express, Request, Response } from 'express';
import type { CookiesTestResponse, PublicSettings } from '../shared/types.js';
import { validateCookieSourceInput, type SettingsStore } from './settingsStore.js';
import type { YtDlp } from './ytDlp/index.js';

function bodyRecord(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  return body && typeof body === 'object' ? Object.fromEntries(Object.entries(body)) : {};
}

export interface CookieRoutesDeps {
  settingsStore: SettingsStore;
  ytDlp: YtDlp;
}

export function registerCookieRoutes(expressApp: Express, deps: CookieRoutesDeps): void {
  const { settingsStore, ytDlp } = deps;

  expressApp.post(
    '/api/settings/cookie-migration-notice/seen',
    async (_req: Request, res: Response<PublicSettings>) => {
      res.json(await settingsStore.markCookieMigrationNoticeSeen());
    },
  );

  expressApp.post('/api/settings/cookies/test', async (req: Request, res: Response<CookiesTestResponse>) => {
    const body = bodyRecord(req);

    const cookieSource = body.cookieSource === undefined ? undefined : validateCookieSourceInput(body.cookieSource);
    const ytDlpPath = typeof body.ytDlpPath === 'string' ? body.ytDlpPath : undefined;

    res.json(await ytDlp.testCookies({ cookieSource, ytDlpPath }));
  });
}
