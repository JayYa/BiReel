import { describe, expect, it } from 'vitest';
import { cached, environmentCheckWith, latestRelease, refreshed, stubConfig } from '../helpers/environmentCheck.js';
import { binaryNotFound, ffmpegReporting, ytDlpReporting } from '../helpers/fakeManagedBinaries.js';
import { createFakeClock } from '../helpers/fakeClock.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

describe('Environment Check reports Outdated Tools', () => {
  describe('Outdated Tool: ffmpeg below the minimum version', () => {
    it.each([
      { version: '4.4.2', outdated: true },
      { version: '5.0', outdated: false },
      { version: '7.1.1-full_build-www.gyan.dev', outdated: false },
      { version: '6.1.1-3ubuntu5', outdated: false },
      {
        version: '2021-12-31-git-4f3c9f2f03-full_build-www.gyan.dev',
        outdated: true,
      },
      {
        version: '2025-01-15-git-4f3c9f2f03-full_build-www.gyan.dev',
        outdated: false,
      },
      { version: 'N-118250-g2d8b3d9c1a', outdated: false },
    ])('reports ffmpeg $version as outdated=$outdated against minimum 5.0', async ({ version, outdated }) => {
      const { environmentCheck } = environmentCheckWith({
        binaries: { ffmpeg: ffmpegReporting(version) },
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe(outdated ? 'tools_outdated' : 'ready');
      expect(result.ffmpeg).toMatchObject({
        available: true,
        version,
        outdated,
        versionBaseline: { kind: 'minimum', version: '5.0' },
      });
      expect(result.ytDlp.outdated).toBe(false);
    });

    it.each([
      {
        platform: 'win32',
        upgradeCommand: 'winget upgrade Gyan.FFmpeg',
        upgradeInstruction: '在终端运行 winget upgrade Gyan.FFmpeg 升级',
      },
      {
        platform: 'darwin',
        upgradeCommand: 'brew upgrade ffmpeg',
        upgradeInstruction: '在终端运行 brew upgrade ffmpeg 升级',
      },
      {
        platform: 'linux',
        upgradeCommand: null,
        upgradeInstruction: '用发行版包管理器升级（如 sudo apt install --only-upgrade ffmpeg）',
      },
    ] as const)(
      'gives $platform upgrade guidance for an outdated ffmpeg',
      async ({ platform, upgradeCommand, upgradeInstruction }) => {
        const { environmentCheck } = environmentCheckWith({
          platform,
          binaries: { ffmpeg: ffmpegReporting('4.4.2') },
        });

        const result = await environmentCheck.run(cached);

        expect(result.ffmpeg).toMatchObject({
          outdated: true,
          upgradeCommand,
          upgradeInstruction,
          upgradeNote: '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级。',
        });
      },
    );
  });

  describe('Outdated Tool: yt-dlp behind the latest release', () => {
    it('reports yt-dlp 2025.06.30 as outdated when the latest release is 2025.11.12', async () => {
      const { environmentCheck } = environmentCheckWith({
        binaries: { ytDlp: ytDlpReporting('2025.06.30') },
        fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe('tools_outdated');
      expect(result.ytDlp).toMatchObject({
        available: true,
        version: '2025.06.30',
        outdated: true,
        versionBaseline: {
          kind: 'latest',
          version: '2025.11.12',
          isEstimate: false,
        },
      });
    });

    it.each([
      { local: '2025.11.12', latest: '2025.11.12' },
      { local: '2025.11.20.232808', latest: '2025.11.12' },
      { local: 'nightly-unknown', latest: '2025.11.12' },
    ])('does not report yt-dlp $local as outdated against latest $latest', async ({ local, latest }) => {
      const { environmentCheck } = environmentCheckWith({
        binaries: { ytDlp: ytDlpReporting(local) },
        fetchLatestYtDlpRelease: latestRelease(latest),
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe('ready');
      expect(result.ytDlp).toMatchObject({
        outdated: false,
        versionBaseline: {
          kind: 'latest',
          version: latest,
          isEstimate: false,
        },
      });
    });

    it.each([
      { local: '2025.11.01', outdated: true },
      { local: '2025.11.02', outdated: false },
      { local: '2025.12.20.181143', outdated: false },
    ])(
      'estimates yt-dlp $local as outdated=$outdated from its release date when the latest release query fails',
      async ({ local, outdated }) => {
        const { environmentCheck } = environmentCheckWith({
          binaries: { ytDlp: ytDlpReporting(local) },
          async fetchLatestYtDlpRelease() {
            throw new Error('network down');
          },
        });

        const result = await environmentCheck.run(cached);

        expect(result.status).toBe(outdated ? 'tools_outdated' : 'ready');
        expect(result.ytDlp).toMatchObject({
          outdated,
          versionBaseline: { kind: 'latest', version: null, isEstimate: true },
        });
      },
    );

    it('does not estimate an unparseable yt-dlp version as outdated when the latest release query fails', async () => {
      const { environmentCheck } = environmentCheckWith({
        binaries: { ytDlp: ytDlpReporting('nightly-unknown') },
        fetchLatestYtDlpRelease: latestRelease(null),
      });

      const result = await environmentCheck.run(cached);

      expect(result.ytDlp.outdated).toBe(false);
    });

    it('does not ask GitHub for the latest release while yt-dlp is unavailable', async () => {
      const { environmentCheck, calls } = environmentCheckWith({
        binaries: { ytDlp: binaryNotFound },
        fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
      });

      const result = await environmentCheck.run(refreshed);

      expect(result.status).toBe('tools_missing');
      expect(result.ytDlp.outdated).toBe(false);
      expect(calls.latestYtDlpReleaseFetches).toBe(0);
    });

    it('assesses a yt-dlp found at a custom path the same way as one found on PATH', async () => {
      const { environmentCheck } = environmentCheckWith({
        config: stubConfig({ ytDlpPath: '/opt/tools/yt-dlp' }),
        binaries: { ytDlp: ytDlpReporting('2025.06.30') },
        fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
      });

      const result = await environmentCheck.run(cached);

      expect(result.ytDlp).toMatchObject({
        resolvedPath: '/opt/tools/yt-dlp',
        outdated: true,
      });
    });

    it('reuses the latest release for 6 hours and queries again afterwards', async () => {
      const clock = createFakeClock();
      const { environmentCheck, calls } = environmentCheckWith({
        clock,
        binaries: { ytDlp: ytDlpReporting('2025.06.30') },
        fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
      });

      await environmentCheck.run(cached);
      await clock.advance(6 * HOUR_MS - 1);
      const reused = await environmentCheck.run(cached);
      expect(calls.latestYtDlpReleaseFetches).toBe(1);
      expect(reused.ytDlp.outdated).toBe(true);

      await clock.advance(1);
      await environmentCheck.run(cached);
      expect(calls.latestYtDlpReleaseFetches).toBe(2);
    });

    it('remembers a failed latest release query for 30 minutes and queries again afterwards', async () => {
      const clock = createFakeClock();
      const { environmentCheck, calls } = environmentCheckWith({
        clock,
        binaries: { ytDlp: ytDlpReporting('2025.06.30') },
        fetchLatestYtDlpRelease: latestRelease(null),
      });

      await environmentCheck.run(cached);
      await clock.advance(30 * MINUTE_MS - 1);
      const reused = await environmentCheck.run(cached);
      expect(calls.latestYtDlpReleaseFetches).toBe(1);
      expect(reused.ytDlp).toMatchObject({
        outdated: true,
        versionBaseline: { isEstimate: true },
      });

      await clock.advance(1);
      await environmentCheck.run(cached);
      expect(calls.latestYtDlpReleaseFetches).toBe(2);
    });

    it.each([
      { name: 'a remembered failed query', first: null },
      { name: 'the cached latest release', first: '2025.11.12' },
    ])('skips $name when asked to refresh', async ({ first }) => {
      let latest: string | null = first;
      const { environmentCheck, calls } = environmentCheckWith({
        binaries: { ytDlp: ytDlpReporting('2025.11.12') },
        fetchLatestYtDlpRelease: async () => latest,
      });
      await environmentCheck.run(cached);
      latest = '2025.12.01';

      const reused = await environmentCheck.run(cached);
      expect(reused.ytDlp.versionBaseline).toMatchObject({ version: first });
      expect(calls.latestYtDlpReleaseFetches).toBe(1);

      const result = await environmentCheck.run(refreshed);
      expect(calls.latestYtDlpReleaseFetches).toBe(2);
      expect(result.ytDlp).toMatchObject({
        outdated: true,
        versionBaseline: {
          kind: 'latest',
          version: '2025.12.01',
          isEstimate: false,
        },
      });
    });

    it.each([
      {
        platform: 'win32',
        upgradeCommand: 'winget upgrade yt-dlp.yt-dlp',
        upgradeInstruction: '在终端运行 winget upgrade yt-dlp.yt-dlp 升级',
      },
      {
        platform: 'darwin',
        upgradeCommand: 'brew upgrade yt-dlp',
        upgradeInstruction: '在终端运行 brew upgrade yt-dlp 升级',
      },
      {
        platform: 'linux',
        upgradeCommand: 'pipx upgrade yt-dlp',
        upgradeInstruction: '在终端运行 pipx upgrade yt-dlp 升级',
      },
    ] as const)(
      'gives $platform upgrade guidance with the yt-dlp -U hint for an outdated yt-dlp',
      async ({ platform, upgradeCommand, upgradeInstruction }) => {
        const { environmentCheck } = environmentCheckWith({
          platform,
          binaries: { ytDlp: ytDlpReporting('2025.06.30') },
          fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
        });

        const result = await environmentCheck.run(cached);

        expect(result.ytDlp).toMatchObject({
          outdated: true,
          upgradeCommand,
          upgradeInstruction,
          upgradeNote:
            '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级；独立 exe 版可运行 yt-dlp -U 自更新。',
        });
      },
    );
  });
});
