export function messageOf(err: unknown, fallback: string): string {
  return Error.isError(err) ? err.message : fallback;
}
