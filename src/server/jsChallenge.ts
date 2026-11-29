const JS_CHALLENGE_FAILURE_PATTERNS: readonly RegExp[] = [
  /n challenge solving failed/i,
  /the page needs to be reloaded/i,
  /challenge solver script/i,
  /yt-dlp-ejs/i,
  /\[jsc\]/i,
];

export const YT_DLP_EJS_UPGRADE_COMMAND = 'pip install -U "yt-dlp[default]"';

export const JS_CHALLENGE_FAILURE_MESSAGE =
  'YouTube 要求 yt-dlp 解 JS 挑战，但当前 yt-dlp 缺少 EJS 解题脚本';

export const JS_CHALLENGE_UPGRADE_HINT = `请在终端运行 ${YT_DLP_EJS_UPGRADE_COMMAND}（会一并安装 yt-dlp-ejs）后重试。`;

export function isJsChallengeFailure(ytDlpOutput: string): boolean {
  return JS_CHALLENGE_FAILURE_PATTERNS.some((re) => re.test(ytDlpOutput));
}
