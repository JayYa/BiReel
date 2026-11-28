import { describe, expect, it } from 'vitest';
import { isErrnoCode } from '../../src/server/errno.js';

describe('isErrnoCode', () => {
  it('matches an error whose code is one of the expected codes', () => {
    const err = Object.assign(new Error('gone'), { code: 'ENOENT' });
    expect(isErrnoCode(err, 'ENOTDIR', 'ENOENT')).toBe(true);
  });

  it('rejects an error whose code is not expected', () => {
    const err = Object.assign(new Error('denied'), { code: 'EACCES' });
    expect(isErrnoCode(err, 'ENOENT', 'ENOTDIR')).toBe(false);
  });

  it('rejects non-object values', () => {
    expect(isErrnoCode('ENOENT', 'ENOENT')).toBe(false);
    expect(isErrnoCode(null, 'ENOENT')).toBe(false);
    expect(isErrnoCode(undefined, 'ENOENT')).toBe(false);
  });

  it('rejects an object without a code', () => {
    expect(isErrnoCode(new Error('plain'), 'ENOENT')).toBe(false);
    expect(isErrnoCode({ code: 2 }, 'ENOENT')).toBe(false);
  });
});
