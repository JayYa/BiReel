import { isRecord } from '../shared/guards.js';

export function readRecord(input: unknown): Record<string, unknown> {
  return isRecord(input) ? { ...input } : {};
}
