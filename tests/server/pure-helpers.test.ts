import { describe, expect, it } from 'vitest';
import { maskApiKey } from '../../src/server/settingsStore.js';

describe('pure helpers', () => {
  it('masks API keys safely for UI display', () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('sk-1234')).toBe('sk****');
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-1****abcd');
  });
});
