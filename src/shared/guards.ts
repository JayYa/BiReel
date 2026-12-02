export type Guard<T> = (value: unknown) => value is T;

export type Shape<T> = { [K in keyof T]-?: Guard<T[K]> };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

export function literal<const T extends readonly (string | number | boolean)[]>(...values: T): Guard<T[number]> {
  return (value): value is T[number] => values.some((candidate) => candidate === value);
}

export function nullable<T>(guard: Guard<T>): Guard<T | null> {
  return (value): value is T | null => value === null || guard(value);
}

export function optional<T>(guard: Guard<T>): Guard<T | undefined> {
  return (value): value is T | undefined => value === undefined || guard(value);
}

export function arrayOf<T>(guard: Guard<T>): Guard<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.every((item) => guard(item));
}

export function objectOf<T>(shape: Shape<T>): Guard<T> {
  const entries: [string, Guard<unknown>][] = Object.entries(shape);
  return (value): value is T => isRecord(value) && entries.every(([key, guard]) => guard(value[key]));
}

export function allOf<A, B>(first: Guard<A>, second: Guard<B>): Guard<A & B> {
  return (value): value is A & B => first(value) && second(value);
}

export function oneOf<T>(...guards: Guard<T>[]): Guard<T> {
  return (value): value is T => guards.some((guard) => guard(value));
}
