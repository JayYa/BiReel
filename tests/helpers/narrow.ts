import type { Guard } from '../../src/shared/guards.js';

function preview(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

export function expectShape<T>(value: unknown, guard: Guard<T>, what = 'value'): T {
  if (!guard(value)) {
    throw new Error(`Expected ${what} to match its guard, got ${preview(value)}`);
  }
  return value;
}

export async function readJson<T>(res: Response, guard: Guard<T>): Promise<T> {
  const body: unknown = await res.json();
  return expectShape(body, guard, `JSON body of ${res.status} ${res.url}`);
}

export function parseJson<T>(text: string, guard: Guard<T>, what = 'parsed JSON'): T {
  const value: unknown = JSON.parse(text);
  return expectShape(value, guard, what);
}

export function required<T>(value: T, what = 'value'): NonNullable<T> {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${what} to be present, got ${String(value)}`);
  }
  return value;
}

export function instanceOf<T>(value: unknown, ctor: abstract new (...args: never[]) => T, what = 'value'): T {
  if (!(value instanceof ctor)) {
    throw new Error(`Expected ${what} to be a ${ctor.name}, got ${Object.prototype.toString.call(value)}`);
  }
  return value;
}

export async function rejection(promise: Promise<unknown>, what = 'promise'): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error(`Expected ${what} to reject, but it resolved`);
}
