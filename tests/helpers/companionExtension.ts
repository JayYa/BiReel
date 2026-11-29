import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function companionExtensionOrigin(): Promise<string> {
  const publicKey = await fs.readFile(path.resolve('extension/key.pub.txt'), 'utf8');
  const digest = crypto.createHash('sha256').update(Buffer.from(publicKey.trim(), 'base64')).digest('hex');
  const id = digest
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (nibble) => String.fromCharCode('a'.charCodeAt(0) + Number.parseInt(nibble, 16)));
  return `chrome-extension://${id}`;
}

export interface PushedCookie {
  domain: string;
  path: string;
  name: string;
  value: string;
  secure: boolean;
  httpOnly: boolean;
  expirationDate?: number;
}

export const LOGIN_COOKIES: PushedCookie[] = [
  { domain: '.youtube.com', path: '/', name: 'SID', value: 'sid-v1', secure: true, httpOnly: false, expirationDate: 1893456000.5 },
  { domain: '.youtube.com', path: '/', name: 'HSID', value: 'hsid-v1', secure: true, httpOnly: true, expirationDate: 1893456000 },
  { domain: 'www.youtube.com', path: '/feed', name: 'PREF', value: 'f6=8', secure: false, httpOnly: false },
];

export function pushCookies(baseUrl: string, cookies: unknown, origin: string | null): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (origin !== null) {
    headers.Origin = origin;
  }
  return fetch(`${baseUrl}/api/extension/cookies`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ cookies }),
  });
}

export async function readJson<T>(res: Response): Promise<T> {
  const body: T = await res.json();
  return body;
}
