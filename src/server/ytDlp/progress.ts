export interface YtDlpProgress {
  percent: number;
  totalSizeText?: string;
  speedText?: string;
  etaText?: string;
}

const YT_DLP_PROGRESS_RE =
  /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(~?\s*\S+)(?:\s+in\s+\S+)?(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/i;

export function parseProgressLine(rawLine: string): YtDlpProgress | null {
  const trimmed = rawLine.trim();
  const match = trimmed.match(YT_DLP_PROGRESS_RE);
  if (!match?.[1]) {
    return null;
  }

  const percent = Number.parseFloat(match[1]);
  if (!Number.isFinite(percent)) {
    return null;
  }

  const sizeText = match[2]?.replace(/\s+/g, '');
  const totalSizeText = sizeText && sizeText !== 'N/A' ? sizeText : undefined;
  const speedText = match[3] && match[3] !== 'Unknown' && match[3] !== 'N/A' ? match[3] : undefined;
  const etaText = match[4] && match[4] !== 'Unknown' && match[4] !== 'N/A' ? match[4] : undefined;

  return {
    percent: Math.min(100, Math.max(0, percent)),
    ...(totalSizeText ? { totalSizeText } : {}),
    ...(speedText ? { speedText } : {}),
    ...(etaText ? { etaText } : {}),
  };
}
