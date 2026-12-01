export function errnoCodeOf(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return undefined;
  }
  const { code } = err;
  return typeof code === 'string' ? code : undefined;
}

export function isErrnoCode(err: unknown, ...codes: string[]): boolean {
  const code = errnoCodeOf(err);
  return code !== undefined && codes.includes(code);
}

export function describeFsError(err: unknown): string {
  return errnoCodeOf(err) ?? (err instanceof Error ? err.message : String(err));
}

const WINDOWS_LOCK_ERROR_CODES = ['EPERM', 'EBUSY', 'EACCES'];

export function isWindowsLockError(err: unknown): boolean {
  return isErrnoCode(err, ...WINDOWS_LOCK_ERROR_CODES);
}
