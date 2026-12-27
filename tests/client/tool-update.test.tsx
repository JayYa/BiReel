import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import type { CommandRunner, HostPlatform } from '../../src/server/hostPlatform.js';
import { createFakeChildProcess, createFakeHostPlatform, type FakeChildProcess } from '../helpers/fakeHostPlatform.js';
import { ffmpegReporting, withFakeManagedBinaries, ytDlpReporting } from '../helpers/fakeManagedBinaries.js';
import { trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp } from '../helpers/testEnv.js';
import { expandSettingsChecklist } from '../helpers/uiActions.js';

function createFakeSpawner() {
  const spawned: FakeChildProcess[] = [];
  function wrap(host: HostPlatform): HostPlatform {
    const base = host.commands;
    const commands: CommandRunner = {
      execFile: (command, args, options) => base.execFile(command, args, options),
      spawn() {
        const child = createFakeChildProcess(9999, { onKill: () => queueMicrotask(() => child.finish(1)) });
        spawned.push(child);
        return child;
      },
    };
    return { ...host, commands };
  }
  return { spawned, wrap };
}

describe('设置页工具更新', () => {
  const { harnesses } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('runs an in-app update for an outdated pipx yt-dlp, streams output across tab switches, and rechecks on success', async () => {
    const user = userEvent.setup();
    const spawner = createFakeSpawner();
    let currentVersion = '2025.01.01';
    const base = createFakeHostPlatform('linux');
    const { hostPlatform } = withFakeManagedBinaries(base, {
      ytDlp: async (cmd) => ytDlpReporting(currentVersion)(cmd),
      ffmpeg: ffmpegReporting('7.1.1'),
    });
    const backend = await createTestApp({
      hostPlatform: spawner.wrap(hostPlatform),
      fetchLatestYtDlpRelease: async () => '2026.08.19',
    });
    harnesses.push(backend);
    await backend.app.settings.update({
      binaries: { ytDlpPath: '/home/me/.local/pipx/venvs/yt-dlp/bin/yt-dlp', ffmpegPath: '' },
    });

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await expandSettingsChecklist(user);

    const updateButton = await screen.findByRole('button', { name: '立即更新 yt-dlp' });
    expect(screen.getByText('pipx upgrade yt-dlp')).toBeInTheDocument();

    await user.click(updateButton);
    expect(await screen.findByRole('button', { name: '取消更新' })).toBeInTheDocument();
    expect(screen.getByText(/正在更新/)).toBeInTheDocument();

    spawner.spawned[0]?.writeStdout('upgrading yt-dlp...\n');
    await user.click(screen.getByRole('button', { name: '工作台' }));
    await user.click(screen.getByRole('button', { name: '设置' }));
    await expandSettingsChecklist(user);
    expect(await screen.findByText(/正在更新/)).toBeInTheDocument();

    currentVersion = '2026.08.19';
    spawner.spawned[0]?.finish(0);

    await waitFor(() => {
      expect(screen.getByText('更新已完成')).toBeInTheDocument();
      expect(screen.getByText('2026.08.19')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: '查看更新输出' }));
    expect(await screen.findByText(/upgrading yt-dlp/)).toBeInTheDocument();
  });

  it('shows copyable yt-dlp -U without an auto-update button when install source is unknown', async () => {
    const user = userEvent.setup();
    const base = createFakeHostPlatform('linux');
    const { hostPlatform } = withFakeManagedBinaries(base, {
      ytDlp: ytDlpReporting('2025.01.01'),
      ffmpeg: ffmpegReporting('4.4.2'),
    });
    const backend = await createTestApp({
      hostPlatform,
      fetchLatestYtDlpRelease: async () => '2026.08.19',
    });
    harnesses.push(backend);
    await backend.app.settings.update({
      binaries: { ytDlpPath: '/opt/custom/yt-dlp', ffmpegPath: '/opt/custom/ffmpeg' },
    });

    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);
    await expandSettingsChecklist(user);

    expect(await screen.findByText('yt-dlp -U')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /立即更新/ })).not.toBeInTheDocument();
    expect(
      screen.getByText('未识别安装方式，请使用原安装方式更新；如为官方独立可执行版，可尝试运行 yt-dlp -U。'),
    ).toBeInTheDocument();
    expect(screen.getByText('未识别安装方式，请使用原安装方式更新。')).toBeInTheDocument();
  });
});
