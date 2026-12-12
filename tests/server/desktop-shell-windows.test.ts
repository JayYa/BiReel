import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSystemDesktopShell, FolderPickerBusyError } from '../../src/server/desktopShell/index.js';
import { isRecord } from '../../src/shared/guards.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeCommandRunner, createFakeHostPlatform, type FakeChildProcess } from '../helpers/fakeHostPlatform.js';
import { rejection, required } from '../helpers/narrow.js';

const PROMPT_ZH_HANS = '选择 BiReel 默认下载目录';
const PROMPT_ZH_HANT = '選擇 BiReel 預設下載目錄';
const PROMPT_EN = 'Select BiReel Default Download Folder';

function parseFakeWorkerRequest(line: string): { id: number; initialDir?: string } {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed) || typeof parsed.id !== 'number') {
    throw new Error(`Invalid fake worker request: ${line}`);
  }
  return typeof parsed.initialDir === 'string' ? { id: parsed.id, initialDir: parsed.initialDir } : { id: parsed.id };
}

function wireFakeWindowsWorker(
  child: FakeChildProcess,
  responder: (req: {
    id: number;
    initialDir?: string;
  }) => { cancelled: boolean; path: string | null } | { crash: true },
): Array<{ id: number; initialDir?: string }> {
  const received: Array<{ id: number; initialDir?: string }> = [];
  let buffer = '';
  child.stdin.on('data', (chunk: Buffer | string) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        const req = parseFakeWorkerRequest(line);
        received.push(req);
        const reply = responder(req);
        if ('crash' in reply) {
          child.finish(1);
        } else {
          child.writeStdout(`${JSON.stringify({ id: req.id, ...reply })}\n`);
        }
      }
      newlineIndex = buffer.indexOf('\n');
    }
  });
  return received;
}

describe('Folder picker on Windows', () => {
  it('reuses a warmed PowerShell STA helper across warmup and multiple pickFolder calls', async () => {
    const host = createFakeHostPlatform('win32', { env: { PATH: 'C:\\Windows' } });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    expect(host.commands.commands).toHaveLength(1);
    expect(host.commands.commands[0]).toMatchObject({
      kind: 'spawn',
      command: 'powershell.exe',
      args: ['-NoProfile', '-NoLogo', '-NonInteractive', '-STA', '-Command', expect.any(String)],
      options: { env: { PATH: 'C:\\Windows' }, windowsHide: true },
    });

    const worker = required(host.commands.children[0], 'windows worker');
    const received = wireFakeWindowsWorker(worker, (req) =>
      req.id === 1 ? { cancelled: false, path: 'D:\\Videos' } : { cancelled: true, path: null },
    );

    const first = await shell.pickFolder('D:\\Start');
    const second = await shell.pickFolder();

    expect(first).toBe('D:\\Videos');
    expect(second).toBeNull();
    expect(host.commands.commands).toHaveLength(1);
    expect(received).toEqual([{ id: 1, initialDir: 'D:\\Start' }, { id: 2 }]);

    await shell.dispose();
    expect(worker.stdin.writableEnded).toBe(true);
  });

  it('declares per-monitor V2 DPI awareness before UI init and uses IFileOpenDialog with FolderBrowserDialog fallback', async () => {
    const host = createFakeHostPlatform('win32');
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const { args } = required(host.commands.commands[0], 'picker command');
    const script = required(args[args.length - 1], 'powershell script');
    const perMonitorV2 = script.indexOf('SetProcessDpiAwarenessContext((IntPtr)(-4))');
    const systemAwareFallback = script.indexOf('SetProcessDPIAware()');
    const firstWindow = script.indexOf('EnableVisualStyles');
    expect(perMonitorV2).toBeGreaterThanOrEqual(0);
    expect(systemAwareFallback).toBeGreaterThanOrEqual(0);
    expect(firstWindow).toBeGreaterThan(Math.max(perMonitorV2, systemAwareFallback));
    expect(script).toContain('IFileOpenDialog');
    expect(script).toContain('0x00000020');
    expect(script).toContain('FolderBrowserDialog');

    await shell.dispose();
  });

  it('resolves the Windows dialog labels from preferred user language, loads the shared BiReel icon, and brings the dialog to the foreground', async () => {
    const host = createFakeHostPlatform('win32');
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const { args } = required(host.commands.commands[0], 'picker command');
    const script = required(args[args.length - 1], 'powershell script');

    expect(script).toContain('User Profile');
    expect(script).toContain('CurrentCulture');
    expect(script).toContain('CurrentUICulture');
    expect(script).toContain(PROMPT_ZH_HANS);
    expect(script).toContain(PROMPT_ZH_HANT);
    expect(script).toContain(PROMPT_EN);
    expect(script).toContain('SetOkButtonLabel');
    expect(script).toContain('SetFileNameLabel');
    expect(script).toContain('选择文件夹');
    expect(script).toContain('owner.Icon');
    expect(script).toContain('WM_SETICON');
    expect(script).toContain('EnumThreadWindows');
    expect(script).toContain('GW_OWNER');
    expect(script).not.toContain('GetLastActivePopup');
    expect(script).toContain('owner.TopMost = false');
    expect(script).toContain('SetWindowPos');
    expect(script).toContain('SetForegroundWindow');
    expect(script).toContain('AttachThreadInput');
    expect(script).toContain('favicon.ico');

    const repoIconPath = path.resolve(import.meta.dirname, '../../public/favicon.ico');
    expect(fs.existsSync(repoIconPath)).toBe(true);

    await shell.dispose();
  });

  it('rejects concurrent pickFolder requests with FOLDER_PICKER_BUSY while a dialog is already open', async () => {
    const host = createFakeHostPlatform('win32');
    const shell = createSystemDesktopShell(host);

    const firstPick = shell.pickFolder('D:\\Start');
    const worker = required(host.commands.children[0], 'windows worker');

    const busyError = await rejection(shell.pickFolder('D:\\Other'));
    expect(busyError).toBeInstanceOf(FolderPickerBusyError);
    expect(busyError).toMatchObject({ code: 'FOLDER_PICKER_BUSY' });

    worker.writeStdout(`${JSON.stringify({ id: 1, cancelled: false, path: 'D:\\Picked' })}\n`);
    await expect(firstPick).resolves.toBe('D:\\Picked');
    await shell.dispose();
  });

  it('transparently restarts the helper and retries once when it crashes mid-request', async () => {
    const secondSpawned = Promise.withResolvers<FakeChildProcess>();
    const baseCommands = createFakeCommandRunner();
    const commands = {
      ...baseCommands,
      spawn(command: string, args: readonly string[], options: Parameters<typeof baseCommands.spawn>[2]) {
        const child = baseCommands.spawn(command, args, options);
        if (baseCommands.children.length === 2) {
          secondSpawned.resolve(required(baseCommands.children[1], 'second worker'));
        }
        return child;
      },
    };
    const host = createFakeHostPlatform('win32', { commands });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const firstWorker = required(baseCommands.children[0], 'first worker');
    wireFakeWindowsWorker(firstWorker, () => ({ crash: true }));

    const pickPromise = shell.pickFolder('D:\\Start');
    const secondWorker = await secondSpawned.promise;

    expect(baseCommands.children).toHaveLength(2);
    secondWorker.writeStdout(`${JSON.stringify({ id: 2, cancelled: false, path: 'D:\\Recovered' })}\n`);

    await expect(pickPromise).resolves.toBe('D:\\Recovered');
    await shell.dispose();
  });

  it('ignores late close events from an idle-retired worker so a replacement pick succeeds', async () => {
    const clock = createFakeClock();
    const host = createFakeHostPlatform('win32', { clock });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const retiredWorker = required(host.commands.children[0], 'retired worker');
    await clock.advance(5 * 60 * 1000);
    expect(retiredWorker.stdin.writableEnded).toBe(true);

    const pickPromise = shell.pickFolder('D:\\Start');
    const replacementWorker = required(host.commands.children[1], 'replacement worker');

    retiredWorker.finish(0);
    replacementWorker.writeStdout(`${JSON.stringify({ id: 1, cancelled: false, path: 'D:\\Replacement' })}\n`);

    await expect(pickPromise).resolves.toBe('D:\\Replacement');
    await shell.dispose();
  });

  it('recovers when the warmed worker stdin is already ended instead of hanging', async () => {
    const secondSpawned = Promise.withResolvers<FakeChildProcess>();
    const baseCommands = createFakeCommandRunner();
    const commands = {
      ...baseCommands,
      spawn(command: string, args: readonly string[], options: Parameters<typeof baseCommands.spawn>[2]) {
        const child = baseCommands.spawn(command, args, options);
        if (baseCommands.children.length === 2) {
          secondSpawned.resolve(required(baseCommands.children[1], 'second worker'));
        }
        return child;
      },
    };
    const host = createFakeHostPlatform('win32', { commands });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const deadStdinWorker = required(baseCommands.children[0], 'dead stdin worker');
    deadStdinWorker.stdin.end();

    const pickPromise = shell.pickFolder('D:\\Start');
    const secondWorker = await secondSpawned.promise;
    secondWorker.writeStdout(`${JSON.stringify({ id: 2, cancelled: false, path: 'D:\\Alive' })}\n`);

    await expect(pickPromise).resolves.toBe('D:\\Alive');
    await shell.dispose();
  });

  it('does not retry when the helper stays alive and reports a script error', async () => {
    const host = createFakeHostPlatform('win32');
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const worker = required(host.commands.children[0], 'windows worker');
    const received = wireFakeWindowsWorker(worker, () => ({ cancelled: false, path: null }));
    worker.stdin.removeAllListeners('data');
    let requestCount = 0;
    worker.stdin.on('data', () => {
      requestCount += 1;
      worker.writeStdout(`${JSON.stringify({ id: requestCount, error: 'Dialog failed' })}\n`);
    });

    await expect(shell.pickFolder('D:\\Start')).rejects.toThrow('Dialog failed');
    expect(requestCount).toBe(1);
    expect(received).toHaveLength(0);
    expect(host.commands.children).toHaveLength(1);
    await shell.dispose();
  });

  it('reclaims the idle Windows helper after 5 minutes without activity', async () => {
    const clock = createFakeClock();
    const host = createFakeHostPlatform('win32', { clock });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const worker = required(host.commands.children[0], 'windows worker');

    await clock.advance(5 * 60 * 1000 - 1);
    expect(worker.stdin.writableEnded).toBe(false);

    await clock.advance(1);
    expect(worker.stdin.writableEnded).toBe(true);

    worker.finish(0);
    shell.warmupFolderPicker();
    expect(host.commands.children).toHaveLength(2);
    await shell.dispose();
  });
});
