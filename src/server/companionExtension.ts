import path from 'node:path';

const COMPANION_EXTENSION_ID = 'ighlflclkcpokiapafflhbhplbljbghk';
export const COMPANION_EXTENSION_ORIGIN = `chrome-extension://${COMPANION_EXTENSION_ID}`;

export interface PushedCookie {
  domain: string;
  path: string;
  name: string;
  value: string;
  secure: boolean;
  httpOnly: boolean;
  expirationDate?: number;
}

export function resolveCompanionExtensionDir(): string {
  return path.resolve(import.meta.dirname, '../../extension');
}
