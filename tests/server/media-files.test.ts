import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateSafeVideoFolderForDeletion } from '../../src/server/mediaFiles.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

describe('Safe VideoFolder deletion path validation', () => {
  it('accepts a valid BiReel VideoFolder and rejects roots, relative paths, parent/protected dirs, and mismatched folder names', () => {
    const downloadDir = path.resolve(os.tmpdir(), 'bireel-safe-downloads');
    const dataDir = path.resolve(os.tmpdir(), 'bireel-safe-appdata');
    const validFolder = path.join(downloadDir, 'Demo Video [abc12345678]');

    const ok = validateSafeVideoFolderForDeletion(validFolder, {
      videoId: 'abc12345678',
      defaultDownloadDir: downloadDir,
      dataDir,
    });
    expect(ok.safe).toBe(true);
    expect(ok.resolvedPath).toBe(path.resolve(validFolder));

    const rootDir = path.parse(downloadDir).root;
    expect(
      validateSafeVideoFolderForDeletion(rootDir, {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);

    expect(
      validateSafeVideoFolderForDeletion('relative/folder [abc12345678]', {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);

    expect(
      validateSafeVideoFolderForDeletion(downloadDir, {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);

    expect(
      validateSafeVideoFolderForDeletion(os.homedir(), {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);

    expect(
      validateSafeVideoFolderForDeletion(path.join(downloadDir, 'Wrong Name [other999999]'), {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);
  });

  it('rejects a folder that is an ancestor of a protected dir differing only by case', () => {
    const downloadDir = path.resolve(os.tmpdir(), 'bireel-case-downloads');
    const candidate = path.join(downloadDir, 'demo video [abc12345678]');
    const dataDir = path.join(downloadDir, 'Demo Video [abc12345678]', 'appdata');

    const result = validateSafeVideoFolderForDeletion(candidate, {
      videoId: 'abc12345678',
      defaultDownloadDir: downloadDir,
      dataDir,
    });
    expect(result.safe).toBe(false);
  });

  it("protects the host's working directory and its ancestors", () => {
    const downloadDir = path.resolve(os.tmpdir(), 'bireel-cwd-downloads');
    const candidate = path.join(downloadDir, 'Demo Video [abc12345678]');
    const host = createFakeHostPlatform(process.platform === 'win32' ? 'win32' : 'linux', {
      cwd: path.join(candidate, 'project'),
    });

    const result = validateSafeVideoFolderForDeletion(candidate, {
      videoId: 'abc12345678',
      defaultDownloadDir: downloadDir,
      hostPlatform: host,
    });
    expect(result.safe).toBe(false);
  });
});
