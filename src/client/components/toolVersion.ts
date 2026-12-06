import type { ToolVersionBaseline } from '../../shared/types.js';

export function versionBaselineLabel(baseline: ToolVersionBaseline | null): string | null {
  if (baseline === null) return null;
  if (baseline.kind === 'minimum') return `最低版本 ${baseline.version}`;
  return baseline.version === null ? null : `最新版本 ${baseline.version}`;
}
