import { afterEach, describe, expect, it } from 'vitest';
import { saveDeepSeekKey } from '../helpers/deepSeekSettings.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { fetchHealth } from '../helpers/health.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

describe('GET /api/health reports Outdated Tools', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  describe('Outdated Tool: ffmpeg below the minimum version', () => {
    function ffmpegReporting(version: string) {
      return async (customPath?: string) => ({ available: true, version, resolvedPath: customPath || 'ffmpeg' });
    }

    it.each([
      { version: '4.4.2', outdated: true },
      { version: '5.0', outdated: false },
      { version: '7.1.1-full_build-www.gyan.dev', outdated: false },
      { version: '6.1.1-3ubuntu5', outdated: false },
      { version: '2021-12-31-git-4f3c9f2f03-full_build-www.gyan.dev', outdated: true },
      { version: '2025-01-15-git-4f3c9f2f03-full_build-www.gyan.dev', outdated: false },
      { version: 'N-118250-g2d8b3d9c1a', outdated: false },
    ])('reports ffmpeg $version as outdated=$outdated against minimum 5.0', async ({ version, outdated }) => {
      const app = await createTestApp({ hostOverrides: { checkFfmpeg: ffmpegReporting(version) } });
      harnesses.push(app);
      await saveDeepSeekKey(app, 'sk-test-key');

      const body = await fetchHealth(app);

      expect(body.status).toBe(outdated ? 'tools_outdated' : 'ready');
      expect(body.ffmpeg).toMatchObject({
        available: true,
        version,
        outdated,
        versionBaseline: { kind: 'minimum', version: '5.0' },
      });
      expect(body.ytDlp.outdated).toBe(false);
    });

    it('does not report a missing ffmpeg as outdated', async () => {
      const app = await createTestApp({
        hostOverrides: {
          async checkFfmpeg() {
            return { available: false, version: null, resolvedPath: 'ffmpeg', error: 'not found' };
          },
        },
      });
      harnesses.push(app);
      await saveDeepSeekKey(app, 'sk-test-key');

      const body = await fetchHealth(app);

      expect(body.status).toBe('missing_dependencies');
      expect(body.ffmpeg.outdated).toBe(false);
    });

    it('stays missing_dependencies when ffmpeg is outdated but yt-dlp is missing', async () => {
      const app = await createTestApp({
        hostOverrides: {
          checkFfmpeg: ffmpegReporting('4.4.2'),
          async checkYtDlp() {
            return { available: false, version: null, resolvedPath: 'yt-dlp', error: 'not found' };
          },
        },
      });
      harnesses.push(app);

      const body = await fetchHealth(app);

      expect(body.status).toBe('missing_dependencies');
      expect(body.ffmpeg.outdated).toBe(true);
    });

    it('ranks tools_outdated above translation_unconfigured', async () => {
      const app = await createTestApp({ hostOverrides: { checkFfmpeg: ffmpegReporting('4.4.2') } });
      harnesses.push(app);

      const body = await fetchHealth(app);

      expect(body.status).toBe('tools_outdated');
      expect(body.deepseek.configured).toBe(false);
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
        const app = await createTestApp({
          hostPlatform: createFakeHostPlatform(platform),
          hostOverrides: { checkFfmpeg: ffmpegReporting('4.4.2') },
        });
        harnesses.push(app);

        const body = await fetchHealth(app);

        expect(body.ffmpeg).toMatchObject({
          outdated: true,
          upgradeCommand,
          upgradeInstruction,
          upgradeNote: '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级。',
        });
      },
    );
  });

  it('assesses tools found at custom paths the same way as tools found on PATH', async () => {
    const reporting = (version: string) => async (customPath?: string) => ({
      available: customPath !== undefined,
      version: customPath === undefined ? null : version,
      resolvedPath: customPath ?? 'missing',
    });
    const app = await createTestApp({
      hostOverrides: {
        checkYtDlp: reporting('2025.06.30'),
        checkFfmpeg: reporting('4.4.2'),
        fetchLatestYtDlpRelease: async () => '2025.11.12',
      },
    });
    harnesses.push(app);
    await saveDeepSeekKey(app, 'sk-test-key');
    const saved = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ binaries: { ytDlpPath: '/opt/tools/yt-dlp', ffmpegPath: '/opt/tools/ffmpeg' } }),
    });
    expect(saved.status).toBe(200);

    const body = await fetchHealth(app);

    expect(body.status).toBe('tools_outdated');
    expect(body.ytDlp).toMatchObject({
      resolvedPath: '/opt/tools/yt-dlp',
      outdated: true,
      versionBaseline: { kind: 'latest', version: '2025.11.12', isEstimate: false },
    });
    expect(body.ffmpeg).toMatchObject({
      resolvedPath: '/opt/tools/ffmpeg',
      outdated: true,
      versionBaseline: { kind: 'minimum', version: '5.0' },
    });
  });

  describe('Outdated Tool: yt-dlp behind the latest release', () => {
    function ytDlpReporting(version: string) {
      return async (customPath?: string) => ({ available: true, version, resolvedPath: customPath || 'yt-dlp' });
    }

    function latestRelease(version: string | null) {
      return async () => version;
    }

    it('reports yt-dlp 2025.06.30 as outdated when the latest release is 2025.11.12', async () => {
      const app = await createTestApp({
        hostOverrides: {
          checkYtDlp: ytDlpReporting('2025.06.30'),
          fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
        },
      });
      harnesses.push(app);
      await saveDeepSeekKey(app, 'sk-test-key');

      const body = await fetchHealth(app);

      expect(body.status).toBe('tools_outdated');
      expect(body.ytDlp).toMatchObject({
        available: true,
        version: '2025.06.30',
        outdated: true,
        versionBaseline: { kind: 'latest', version: '2025.11.12', isEstimate: false },
      });
    });

    it.each([
      { local: '2025.11.12', latest: '2025.11.12' },
      { local: '2025.11.20.232808', latest: '2025.11.12' },
      { local: 'nightly-unknown', latest: '2025.11.12' },
    ])('does not report yt-dlp $local as outdated against latest $latest', async ({ local, latest }) => {
      const app = await createTestApp({
        hostOverrides: { checkYtDlp: ytDlpReporting(local), fetchLatestYtDlpRelease: latestRelease(latest) },
      });
      harnesses.push(app);
      await saveDeepSeekKey(app, 'sk-test-key');

      const body = await fetchHealth(app);

      expect(body.status).toBe('ready');
      expect(body.ytDlp).toMatchObject({
        outdated: false,
        versionBaseline: { kind: 'latest', version: latest, isEstimate: false },
      });
    });

    it.each([
      { local: '2025.11.01', outdated: true },
      { local: '2025.11.02', outdated: false },
      { local: '2025.12.20.181143', outdated: false },
    ])(
      'estimates yt-dlp $local as outdated=$outdated from its release date when the latest release query fails',
      async ({ local, outdated }) => {
        const app = await createTestApp({
          hostPlatform: createFakeHostPlatform('linux', { clock: createFakeClock() }),
          hostOverrides: {
            checkYtDlp: ytDlpReporting(local),
            async fetchLatestYtDlpRelease() {
              throw new Error('network down');
            },
          },
        });
        harnesses.push(app);
        await saveDeepSeekKey(app, 'sk-test-key');

        const body = await fetchHealth(app);

        expect(body.status).toBe(outdated ? 'tools_outdated' : 'ready');
        expect(body.ytDlp).toMatchObject({
          outdated,
          versionBaseline: { kind: 'latest', version: null, isEstimate: true },
        });
      },
    );

    it('does not estimate an unparseable yt-dlp version as outdated when the latest release query fails', async () => {
      const app = await createTestApp({
        hostPlatform: createFakeHostPlatform('linux', { clock: createFakeClock() }),
        hostOverrides: { checkYtDlp: ytDlpReporting('nightly-unknown'), fetchLatestYtDlpRelease: latestRelease(null) },
      });
      harnesses.push(app);

      const body = await fetchHealth(app);

      expect(body.ytDlp.outdated).toBe(false);
    });

    it('does not report a missing yt-dlp as outdated', async () => {
      const app = await createTestApp({
        hostOverrides: {
          async checkYtDlp() {
            return { available: false, version: null, resolvedPath: 'yt-dlp', error: 'not found' };
          },
          fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
        },
      });
      harnesses.push(app);

      const body = await fetchHealth(app);

      expect(body.status).toBe('missing_dependencies');
      expect(body.ytDlp.outdated).toBe(false);
    });

    it('does not ask GitHub for the latest release while yt-dlp is unavailable', async () => {
      const app = await createTestApp({
        hostOverrides: {
          async checkYtDlp() {
            return { available: false, version: null, resolvedPath: 'yt-dlp', error: 'not found' };
          },
        },
      });
      harnesses.push(app);

      const body = await fetchHealth(app);

      expect(body.ytDlp.outdated).toBe(false);
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(0);
    });

    it('reuses the latest release for 6 hours and queries again afterwards', async () => {
      const clock = createFakeClock();
      const app = await createTestApp({
        hostPlatform: createFakeHostPlatform('linux', { clock }),
        hostOverrides: {
          checkYtDlp: ytDlpReporting('2025.06.30'),
          fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
        },
      });
      harnesses.push(app);

      await fetchHealth(app);
      await clock.advance(6 * HOUR_MS - 1);
      const cached = await fetchHealth(app);
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(1);
      expect(cached.ytDlp.outdated).toBe(true);

      await clock.advance(1);
      await fetchHealth(app);
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(2);
    });

    it('remembers a failed latest release query for 30 minutes and queries again afterwards', async () => {
      const clock = createFakeClock();
      const app = await createTestApp({
        hostPlatform: createFakeHostPlatform('linux', { clock }),
        hostOverrides: { checkYtDlp: ytDlpReporting('2025.06.30'), fetchLatestYtDlpRelease: latestRelease(null) },
      });
      harnesses.push(app);

      await fetchHealth(app);
      await clock.advance(30 * MINUTE_MS - 1);
      const cached = await fetchHealth(app);
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(1);
      expect(cached.ytDlp).toMatchObject({ outdated: true, versionBaseline: { isEstimate: true } });

      await clock.advance(1);
      await fetchHealth(app);
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(2);
    });

    it('skips a remembered failed query when asked to refresh', async () => {
      let latest: string | null = null;
      const app = await createTestApp({
        hostPlatform: createFakeHostPlatform('linux', { clock: createFakeClock() }),
        hostOverrides: { checkYtDlp: ytDlpReporting('2025.11.12'), fetchLatestYtDlpRelease: async () => latest },
      });
      harnesses.push(app);
      await fetchHealth(app);
      latest = '2025.12.01';

      const cached = await fetchHealth(app);
      expect(cached.ytDlp.versionBaseline).toMatchObject({ isEstimate: true });
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(1);

      const refreshed = await fetchHealth(app, '?refresh=1');
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(2);
      expect(refreshed.ytDlp).toMatchObject({
        outdated: true,
        versionBaseline: { kind: 'latest', version: '2025.12.01', isEstimate: false },
      });
    });

    it('skips the cached latest release when asked to refresh', async () => {
      let latest = '2025.11.12';
      const app = await createTestApp({
        hostOverrides: { checkYtDlp: ytDlpReporting('2025.11.12'), fetchLatestYtDlpRelease: async () => latest },
      });
      harnesses.push(app);
      await fetchHealth(app);
      latest = '2025.12.01';

      const cached = await fetchHealth(app);
      expect(cached.ytDlp.outdated).toBe(false);
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(1);

      const refreshed = await fetchHealth(app, '?refresh=1');
      expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(2);
      expect(refreshed.ytDlp).toMatchObject({
        outdated: true,
        versionBaseline: { kind: 'latest', version: '2025.12.01', isEstimate: false },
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
        const app = await createTestApp({
          hostPlatform: createFakeHostPlatform(platform),
          hostOverrides: {
            checkYtDlp: ytDlpReporting('2025.06.30'),
            fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
          },
        });
        harnesses.push(app);

        const body = await fetchHealth(app);

        expect(body.ytDlp).toMatchObject({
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
