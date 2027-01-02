import { getBrowserLabel, type CookieSource, type YtDlpFailure, type YtDlpFailureKind } from '../../shared/types.js';

function cookieFailureContext(source: CookieSource): Pick<FailureContext, 'loginHint' | 'browserLabel'> {
  switch (source.mode) {
    case 'browser': {
      const browserLabel = getBrowserLabel(source.browser);
      return { browserLabel, loginHint: `请确认 ${browserLabel} 已登录 YouTube，或在「设置」页改用「扩展同步」。` };
    }
    case 'extension':
      return {
        browserLabel: undefined,
        loginHint: '请在浏览器中重新登录 YouTube，再在配套扩展弹窗中点击「立即同步」后重试。',
      };
    case 'none':
      return {
        browserLabel: undefined,
        loginHint: '请前往「设置」页将「YouTube 登录来源（Cookie）」设为「扩展同步」并完成同步后重试。',
      };
  }
}

const SCENARIOS = {
  inspect: { failedPrefix: '解析视频失败', consequence: '无法解析视频', jsChallengeEnding: '。' },
  download: { failedPrefix: '下载失败', consequence: '无法下载', jsChallengeEnding: '，无法下载。' },
  cookieTest: {
    failedPrefix: 'Cookies 有效性检测失败',
    consequence: '无法完成 Cookies 有效性检测',
    jsChallengeEnding: '，无法完成 Cookies 有效性检测。',
  },
} as const;

export type YtDlpScenario = keyof typeof SCENARIOS;

interface FailureContext {
  scenario: YtDlpScenario;
  loginHint: string;
  browserLabel: string | undefined;
  errorCode: unknown;
  output: string;
}

interface FailureRule {
  kind: YtDlpFailureKind;
  scenarios?: readonly YtDlpScenario[];
  matches(ctx: FailureContext): boolean;
  describe(ctx: FailureContext): { message: string; hint?: string };
}

const MAX_DETAIL_CHARS = 800;

const MISSING_EXECUTABLE_PATTERNS: readonly RegExp[] = [
  /\benoent\b/i,
  /未找到可执行文件/,
  /is not recognized as an internal or external command/i,
];

const LOGIN_PATTERNS: readonly RegExp[] = [
  /sign in to confirm/i,
  /not a bot/i,
  /use --cookies/i,
  /cookies are no longer valid/i,
];

const COOKIE_TEST_AUTH_PATTERNS: readonly RegExp[] = [
  /login required/i,
  /http error 401/i,
  /http error 403/i,
  /confirm your age/i,
];

const BROWSER_NOT_FOUND_PATTERNS: readonly RegExp[] = [
  /could not find .*cookies/i,
  /unsupported browser/i,
  /browser.*not found/i,
  /profile.*not found/i,
];

const BROWSER_LOCK_OR_ENCRYPTION_PATTERNS: readonly RegExp[] = [
  /could not copy .*cookie database/i,
  /failed to decrypt with dpapi/i,
  /app-bound encryption/i,
  /app_bound_encrypted_key/i,
  /cannot decrypt/i,
  /decryption failed/i,
  /database is locked/i,
  /unable to open database file/i,
  /permissionerror/i,
  /permission denied/i,
  /errno 13/i,
  /being used by another process/i,
  /access is denied/i,
  /winerror 32/i,
  /winerror 5/i,
  /v20.*cookie/i,
];

const VIDEO_UNAVAILABLE_PATTERNS: readonly RegExp[] = [
  /private video/i,
  /video unavailable/i,
  /this video has been removed/i,
  /members-only/i,
];

const JS_CHALLENGE_FAILURE_PATTERNS: readonly RegExp[] = [
  /n challenge solving failed/i,
  /the page needs to be reloaded/i,
  /challenge solver script/i,
  /yt-dlp-ejs/i,
];

const FORMAT_LOST_TO_JS_CHALLENGE = /requested format is not available/i;

const YT_DLP_UPGRADE_WITH_EXTRAS_COMMAND = 'pip install -U "yt-dlp[default]"';

const JS_CHALLENGE_FAILURE_SUMMARY = 'YouTube 要求 yt-dlp 解 JS 挑战，但当前 yt-dlp 缺少 EJS 解题脚本';

const JS_CHALLENGE_UPGRADE_HINT = `请在终端运行 ${YT_DLP_UPGRADE_WITH_EXTRAS_COMMAND}（会一并安装 yt-dlp-ejs）后重试。`;

function mentionsJsChallenge(line: string): boolean {
  return JS_CHALLENGE_FAILURE_PATTERNS.some((re) => re.test(line));
}

function isJsChallengeFailure(ytDlpOutput: string): boolean {
  const lines = ytDlpOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^\[debug\]/i.test(line));
  const warnings = lines.filter((line) => /^warning:/i.test(line));
  const failures = lines.filter((line) => !/^warning:/i.test(line));

  if (failures.some(mentionsJsChallenge)) {
    return true;
  }
  const errors = failures.filter((line) => /^error:/i.test(line));
  return warnings.some(mentionsJsChallenge) && errors.every((line) => FORMAT_LOST_TO_JS_CHALLENGE.test(line));
}

function anyMatch(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((re) => re.test(text));
}

function errorSummary(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^\[debug\]/i.test(line));
  const errors = lines.filter((line) => /^error:/i.test(line));
  return errors.at(-1) ?? lines.at(-1) ?? 'yt-dlp 未返回错误信息';
}

const RULES: readonly FailureRule[] = [
  {
    kind: 'yt_dlp_missing',
    matches: (ctx) => ctx.errorCode === 'ENOENT' || anyMatch(MISSING_EXECUTABLE_PATTERNS, ctx.output),
    describe: (ctx) => ({
      message: `未检测到 yt-dlp，${SCENARIOS[ctx.scenario].consequence}。`,
      hint: '请先前往「设置」页检查环境，或填写自定义 yt-dlp 路径。',
    }),
  },
  {
    kind: 'login_required',
    matches: (ctx) =>
      anyMatch(LOGIN_PATTERNS, ctx.output) ||
      (ctx.scenario === 'cookieTest' && anyMatch(COOKIE_TEST_AUTH_PATTERNS, ctx.output)),
    describe: (ctx) => ({
      message: `YouTube 触发了登录或人机验证，${SCENARIOS[ctx.scenario].consequence}。`,
      hint: ctx.loginHint,
    }),
  },
  {
    kind: 'browser_locked_or_encrypted',
    matches: (ctx) => ctx.browserLabel !== undefined && anyMatch(BROWSER_LOCK_OR_ENCRYPTION_PATTERNS, ctx.output),
    describe: (ctx) => ({
      message: `无法读取 ${ctx.browserLabel ?? '浏览器'} 的 Cookies（浏览器文件占用或加密限制）。`,
      hint: '浏览器运行时可能锁定 Cookie 数据库，导致 yt-dlp 无法直接读取。建议完全关闭该浏览器后重试，或切换到「扩展同步」模式。',
    }),
  },
  {
    kind: 'browser_not_found',
    scenarios: ['cookieTest'],
    matches: (ctx) => ctx.browserLabel !== undefined && anyMatch(BROWSER_NOT_FOUND_PATTERNS, ctx.output),
    describe: (ctx) => ({
      message: `未找到 ${ctx.browserLabel ?? '浏览器'} 的本地 Cookies 数据。`,
      hint: '请确认本机已安装该浏览器并登录过 YouTube，或切换到「扩展同步」模式。',
    }),
  },
  {
    kind: 'video_unavailable',
    matches: (ctx) => anyMatch(VIDEO_UNAVAILABLE_PATTERNS, ctx.output),
    describe: () => ({
      message: '无法访问该视频（可能为私享视频、会员专享、已删除或受地区限制）。',
    }),
  },
  {
    kind: 'ffmpeg_missing',
    matches: (ctx) =>
      ctx.output
        .split(/\r?\n/)
        .some((line) => !/^\s*warning:/i.test(line) && /ffmpeg (?:is )?not (?:installed|found)/i.test(line)),
    describe: (ctx) => ({
      message: `未检测到 ffmpeg，${SCENARIOS[ctx.scenario].consequence}。`,
      hint: '请前往「设置」页按指引安装 ffmpeg，或填写自定义 ffmpeg 路径。',
    }),
  },
  {
    kind: 'js_challenge_unsolved',
    matches: (ctx) => isJsChallengeFailure(ctx.output),
    describe: (ctx) => ({
      message: `${JS_CHALLENGE_FAILURE_SUMMARY}${SCENARIOS[ctx.scenario].jsChallengeEnding}`,
      hint: JS_CHALLENGE_UPGRADE_HINT,
    }),
  },
];

const FALLBACK_RULE: FailureRule = {
  kind: 'unknown',
  matches: () => true,
  describe: (ctx) => ({
    message: `${SCENARIOS[ctx.scenario].failedPrefix}：${errorSummary(ctx.output)}`,
  }),
};

export function unreadableMetadataFailure(): YtDlpFailure {
  return { kind: 'unknown', message: '解析 yt-dlp 返回的视频信息失败，请稍后重试或升级 yt-dlp' };
}

export function syncedCookiesMissingFailure(): YtDlpFailure {
  return {
    kind: 'synced_cookies_missing',
    message: '尚未从配套扩展同步 YouTube Cookies。',
    hint: '请在「设置」页按指引加载配套扩展（Companion Extension），在浏览器中登录 YouTube，并在扩展弹窗中点击「立即同步」后重试。',
  };
}

export function classifyFailure(
  scenario: YtDlpScenario,
  cookieSource: CookieSource,
  failed: { exitOutput: string } | { error: unknown },
): YtDlpFailure {
  const { errorCode, output } =
    'error' in failed ? processOutput(failed.error) : { errorCode: undefined, output: failed.exitOutput };
  const ctx: FailureContext = {
    scenario,
    ...cookieFailureContext(cookieSource),
    errorCode,
    output,
  };
  const rule =
    RULES.find(
      (candidate) => (!candidate.scenarios || candidate.scenarios.includes(ctx.scenario)) && candidate.matches(ctx),
    ) ?? FALLBACK_RULE;
  const { message, hint } = rule.describe(ctx);
  const detail = ctx.output.trim().slice(-MAX_DETAIL_CHARS);
  return {
    kind: rule.kind,
    message,
    ...(hint ? { hint } : {}),
    ...(detail ? { detail } : {}),
  };
}

function processOutput(err: unknown): { errorCode: unknown; output: string } {
  if (!err || typeof err !== 'object') {
    return { errorCode: undefined, output: String(err) };
  }
  const code: unknown = Reflect.get(err, 'code');
  const stderr: unknown = Reflect.get(err, 'stderr');
  const message: unknown = Reflect.get(err, 'message');
  const output = (typeof stderr === 'string' && stderr.trim()) || (typeof message === 'string' && message.trim()) || '';
  return { errorCode: code, output };
}
