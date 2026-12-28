export function createRequestGuard() {
  let current: symbol | undefined;
  return {
    begin() {
      const token = Symbol();
      current = token;
      return () => token === current;
    },
    invalidate() {
      current = undefined;
    },
  };
}
