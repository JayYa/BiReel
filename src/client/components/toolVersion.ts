import type { ToolVersionBaseline } from '../../shared/types.js';

export function versionBaselineLabel(baseline: ToolVersionBaseline | null): string | null {
  if (baseline === null) return null;
  if (baseline.kind === 'minimum') return `最低版本 ${baseline.version}`;
  if (baseline.isEstimate) return '无法获取最新版本，按发布日期估算';
  return baseline.version === null ? null : `最新版本 ${baseline.version}`;
}
