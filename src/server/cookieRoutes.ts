import type { Express, Request, Response } from 'express';
import type {
  ApiErrorResponse,
  CookieSource,
  CookiesTestResponse,
  PublicSettings,
} from '../shared/types.js';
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

  expressApp.post(
    '/api/settings/cookies/test',
    async (req: Request, res: Response<CookiesTestResponse | ApiErrorResponse>) => {
      const body = bodyRecord(req);

      let cookieSource: CookieSource | undefined;
      if (body.cookieSource !== undefined) {
        try {
          cookieSource = validateCookieSourceInput(body.cookieSource);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Cookie Source 参数无效';
          res.status(400).json({ error: message });
          return;
        }
      }
      const ytDlpPath = typeof body.ytDlpPath === 'string' ? body.ytDlpPath : undefined;

      res.json(await ytDlp.testCookies({ cookieSource, ytDlpPath }));
    },
  );
}
