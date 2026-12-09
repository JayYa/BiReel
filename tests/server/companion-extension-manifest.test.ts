import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPANION_EXTENSION_ORIGIN } from '../../src/server/companionExtension.js';
import { companionExtensionOrigin } from '../helpers/companionExtension.js';

async function readManifest(): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await fs.readFile(path.resolve('extension/manifest.json'), 'utf8'));
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('manifest.json is not an object');
  }
  return Object.fromEntries(Object.entries(parsed));
}

describe('Companion Extension manifest', () => {
  it('pins the extension ID the server accepts cookie pushes from', async () => {
    const manifest = await readManifest();
    const publicKey = await fs.readFile(path.resolve('extension/key.pub.txt'), 'utf8');

    expect(manifest.key).toBe(publicKey.trim());
    expect(await companionExtensionOrigin()).toBe(COMPANION_EXTENSION_ORIGIN);
  });

  it('asks only for the permissions the cookie sync needs', async () => {
    const manifest = await readManifest();

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(['cookies', 'alarms', 'storage']);
    expect(manifest.host_permissions).toEqual(['*://*.youtube.com/*', 'http://127.0.0.1/*']);
  });

  it('loads unpacked without a build step because every referenced file is in the extension folder', async () => {
    const manifest = await readManifest();
    const referenced = [
      JSON.stringify(manifest.background).match(/"service_worker":"([^"]+)"/)?.[1],
      JSON.stringify(manifest.action).match(/"default_popup":"([^"]+)"/)?.[1],
    ];
    const popup = await fs.readFile(path.resolve('extension/popup.html'), 'utf8');
    const popupAssets = [...popup.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);

    for (const file of [...referenced, ...popupAssets]) {
      expect(file).toBeTypeOf('string');
      await expect(fs.access(path.resolve('extension', String(file)))).resolves.toBeUndefined();
    }
  });
});
