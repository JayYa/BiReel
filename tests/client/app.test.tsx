// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

describe('BiReel React UI integration (against real backend)', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
    while (stubs.length > 0) {
      await stubs.pop()!.close();
    }
  });

  it('switches between 工作台 and 设置, shows missing ffmpeg guidance, picks folder, tests DeepSeek, and persists settings across reload', async () => {
    const user = userEvent.setup();
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);

    // Assertions below expect Windows install guidance and paths.
    const backend = await createTestApp({
      hostPlatform: createFakeHostPlatform('win32'),
      hostOverrides: {
        async checkYtDlp(customPath) {
          return {
            available: true,
            version: '2026.08.19',
            resolvedPath: customPath || 'yt-dlp',
          };
        },
        async checkFfmpeg(customPath) {
          return {
            available: false,
            version: null,
            resolvedPath: customPath || 'ffmpeg',
            error: 'ENOENT',
          };
        },
        async pickFolder() {
          return 'E:\\YouTube\\BiReel';
        },
      },
    });
    harnesses.push(backend);

    const { unmount } = render(<App apiBaseUrl={backend.baseUrl} />);

    // Default page is 工作台, showing missing dependency banner with jump to 设置
    expect(screen.getByRole('button', { name: '工作台' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '设置' })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/缺少必要依赖/)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '前往设置' }));

    // On 设置 page: yt-dlp ready, ffmpeg missing with winget command
    await waitFor(() => {
      expect(screen.getByText('2026.08.19')).toBeInTheDocument();
      expect(screen.getByText('winget install Gyan.FFmpeg')).toBeInTheDocument();
    });

    // Pick default download folder via Windows native picker
    await user.click(screen.getByRole('button', { name: '选择文件夹' }));
    const downloadDirInput = screen.getByLabelText('默认下载路径') as HTMLInputElement;
    await waitFor(() => {
      expect(downloadDirInput.value).toBe('E:\\YouTube\\BiReel');
    });

    // Enter DeepSeek API Key
    const apiKeyInput = screen.getByLabelText('DeepSeek API Key') as HTMLInputElement;
    await user.type(apiKeyInput, 'sk-frontend-secret-9876');

    // Expand 高级选项 and check default model deepseek-flash, then point Base URL to local stub
    await user.click(screen.getByRole('button', { name: /高级选项/ }));
    const baseUrlInput = screen.getByLabelText('DeepSeek Base URL') as HTMLInputElement;
    const modelInput = screen.getByLabelText('模型名称') as HTMLInputElement;
    expect(modelInput.value).toBe('deepseek-flash');

    await user.clear(baseUrlInput);
    await user.type(baseUrlInput, stub.baseUrl);

    // Test DeepSeek connectivity before saving
    await user.click(screen.getByRole('button', { name: '测试连通性' }));
    await waitFor(() => {
      expect(screen.getByText(/连接成功/)).toBeInTheDocument();
    });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]!.bodyJson).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
    });

    // Save settings
    await user.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => {
      expect(screen.getByText(/设置已保存/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
    });

    // Simulate full browser refresh by unmounting and remounting App
    unmount();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(() => {
      expect((screen.getByLabelText('默认下载路径') as HTMLInputElement).value).toBe(
        'E:\\YouTube\\BiReel',
      );
      expect(screen.getByText('已配置')).toBeInTheDocument();
      expect(screen.getByText('sk-f****9876')).toBeInTheDocument();
    });

    // Raw secret must never be exposed in the DOM after reload
    expect(document.body.textContent).not.toContain('sk-frontend-secret-9876');
  });
});
