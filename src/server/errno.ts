export function errnoCodeOf(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) {
    return undefined;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

export function isErrnoCode(err: unknown, ...codes: string[]): boolean {
  const code = errnoCodeOf(err);
  return code !== undefined && codes.includes(code);
}

export function describeFsError(err: unknown): string {
  return errnoCodeOf(err) ?? (err instanceof Error ? err.message : String(err));
}
