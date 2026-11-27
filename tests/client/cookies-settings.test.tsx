// @vitest-environment jsdom
import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const VALID_COOKIES_V1 = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tdrag-drop-token',
  '',
].join('\n');

const VALID_COOKIES_V2 = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1999999999\tSID\toverwrite-token',
  '',
].join('\n');

describe('SettingsPage Cookie Source UI integration (against real backend)', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('supports 3 CookieSource modes without manual path or proxy inputs, shows Windows browser lock guidance, and persists browser selection', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      hostOverrides: {
        async testCookies(options) {
          if (options.cookieArgs.includes('chrome')) {
            return {
              ok: false,
              error: 'ERROR: Failed to decrypt with DPAPI. Chrome v127+ uses App-Bound Encryption.',
            };
          }
          return { ok: true };
        },
      },
    });
    harnesses.push(backend);

    const { unmount } = render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(
      () => {
        expect((screen.getByLabelText('默认下载路径') as HTMLInputElement).value).toBe(
          backend.defaultDownloadDir,
        );
        expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
      },
      { timeout: 5000 },
    );

    // Must not expose any proxy configuration
    expect(document.body.textContent).not.toMatch(/代理服务器|HTTP 代理|SOCKS/i);

    // Switch to browser mode and pick Chrome
    await user.click(screen.getByRole('radio', { name: /从本机浏览器读取/ }));
    const browserSelect = screen.getByLabelText('选择浏览器') as HTMLSelectElement;
    expect(browserSelect.value).toBe('edge');

    await user.selectOptions(browserSelect, 'chrome');
    expect(browserSelect.value).toBe('chrome');

    // Click 检测 Cookies -> gets Windows App-Bound Encryption Chinese diagnostic
    await user.click(screen.getByRole('button', { name: '检测 Cookies' }));
    await waitFor(
      () => {
        expect(screen.getByText(/Windows 浏览器文件占用或加密限制/)).toBeInTheDocument();
        expect(screen.getByText(/建议完全关闭该浏览器后重试/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /切换到上传 cookies\.txt 模式/ })).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    // Quick switch button jumps directly to file upload mode, then switch back to browser to test save
    await user.click(screen.getByRole('button', { name: /切换到上传 cookies\.txt 模式/ }));
    expect(screen.getByRole('radio', { name: /上传 cookies\.txt/ })).toBeChecked();
    expect(screen.getByTestId('cookies-dropzone')).toBeInTheDocument();

    // Save browser mode and verify reload persistence
    await user.click(screen.getByRole('radio', { name: /从本机浏览器读取/ }));
    await user.selectOptions(screen.getByLabelText('选择浏览器'), 'firefox');
    await user.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(
      () => {
        expect(screen.getByText(/设置已保存/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
      },
      { timeout: 5000 },
    );

    unmount();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(
      () => {
        expect(screen.getByRole('radio', { name: /从本机浏览器读取/ })).toBeChecked();
        expect((screen.getByLabelText('选择浏览器') as HTMLSelectElement).value).toBe('firefox');
      },
      { timeout: 5000 },
    );
  });

  it('uploads cookies.txt via drag-and-drop, tests validity, overwrites via file picker, persists across reload, and clears cleanly', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp();
    harnesses.push(backend);

    const { unmount } = render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(
      () => {
        expect((screen.getByLabelText('默认下载路径') as HTMLInputElement).value).toBe(
          backend.defaultDownloadDir,
        );
        expect(screen.getByRole('radio', { name: /上传 cookies\.txt/ })).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    await user.click(screen.getByRole('radio', { name: /上传 cookies\.txt/ }));

    // Drag and drop cookies.txt onto the dropzone
    const dropzone = screen.getByTestId('cookies-dropzone');
    const firstFile = new File([VALID_COOKIES_V1], 'yt-first.txt', { type: 'text/plain' });

    fireEvent.dragOver(dropzone, { dataTransfer: { files: [firstFile] } });
    fireEvent.drop(dropzone, { dataTransfer: { files: [firstFile] } });

    await waitFor(
      () => {
        expect(screen.getByText('yt-first.txt')).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    const managedPath = path.join(backend.dataDir, 'cookies.txt');
    expect(await fs.readFile(managedPath, 'utf8')).toBe(VALID_COOKIES_V1);

    // Test uploaded cookies
    await user.click(screen.getByRole('button', { name: '检测 Cookies' }));
    await waitFor(
      () => {
        expect(screen.getByText(/已使用托管的 yt-first\.txt 通过 YouTube 访问验证/)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );
    expect(backend.hostCalls.testCookiesCalls.at(-1)?.cookieArgs).toEqual([
      '--cookies',
      managedPath,
    ]);

    // Overwrite via file input click/upload
    const fileInput = screen.getByLabelText('上传 cookies.txt 文件') as HTMLInputElement;
    const secondFile = new File([VALID_COOKIES_V2], 'yt-second.txt', { type: 'text/plain' });
    await user.upload(fileInput, secondFile);

    await waitFor(
      () => {
        expect(screen.getByText('yt-second.txt')).toBeInTheDocument();
      },
      { timeout: 5000 },
    );
    expect(await fs.readFile(managedPath, 'utf8')).toBe(VALID_COOKIES_V2);

    // Survives reload
    unmount();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await waitFor(
      () => {
        expect(screen.getByRole('radio', { name: /上传 cookies\.txt/ })).toBeChecked();
        expect(screen.getByText('yt-second.txt')).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    // Clear uploaded cookies.txt
    await user.click(screen.getByRole('button', { name: '清除 Cookies 文件' }));
    await waitFor(
      () => {
        expect(screen.getByRole('radio', { name: /不使用/ })).toBeChecked();
      },
      { timeout: 5000 },
    );
    await expect(fs.access(managedPath)).rejects.toThrow();
  });
});
