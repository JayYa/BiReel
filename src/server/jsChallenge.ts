const JS_CHALLENGE_FAILURE_PATTERNS: readonly RegExp[] = [
  /n challenge solving failed/i,
  /the page needs to be reloaded/i,
  /challenge solver script/i,
  /yt-dlp-ejs/i,
];

const FORMAT_LOST_TO_JS_CHALLENGE = /requested format is not available/i;

const YT_DLP_UPGRADE_WITH_EXTRAS_COMMAND = 'pip install -U "yt-dlp[default]"';

const JS_CHALLENGE_FAILURE_SUMMARY =
  'YouTube 要求 yt-dlp 解 JS 挑战，但当前 yt-dlp 缺少 EJS 解题脚本';

const JS_CHALLENGE_UPGRADE_HINT = `请在终端运行 ${YT_DLP_UPGRADE_WITH_EXTRAS_COMMAND}（会一并安装 yt-dlp-ejs）后重试。`;

const JS_CHALLENGE_CONSEQUENCE = {
  inspect: '。',
  download: '，无法下载。',
  cookieTest: '，无法完成 Cookies 有效性检测。',
} as const;

export type JsChallengeContext = keyof typeof JS_CHALLENGE_CONSEQUENCE;

export interface JsChallengeGuidance {
  message: string;
  hint: string;
  text: string;
}

export function jsChallengeGuidance(context: JsChallengeContext): JsChallengeGuidance {
  const message = `${JS_CHALLENGE_FAILURE_SUMMARY}${JS_CHALLENGE_CONSEQUENCE[context]}`;
  return { message, hint: JS_CHALLENGE_UPGRADE_HINT, text: `${message}${JS_CHALLENGE_UPGRADE_HINT}` };
}

function mentionsJsChallenge(line: string): boolean {
  return JS_CHALLENGE_FAILURE_PATTERNS.some((re) => re.test(line));
}

export function isJsChallengeFailure(ytDlpOutput: string): boolean {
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
  return (
    warnings.some(mentionsJsChallenge) &&
    errors.every((line) => FORMAT_LOST_TO_JS_CHALLENGE.test(line))
  );
}
