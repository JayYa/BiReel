import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import { CustomTermsStore } from '../../src/server/customTermsStore.js';
import type { CustomTermInput } from '../../src/shared/types.js';

export function customTerm(source: string, target: string, note = ''): CustomTermInput {
  return { source, target, note };
}

export function createTempCustomTermsStore(): CustomTermsStore {
  const dataDir = path.join(os.tmpdir(), `bireel-custom-terms-${randomUUID()}`);
  onTestFinished(() => fs.rm(dataDir, { recursive: true, force: true }));
  return new CustomTermsStore({ dataDir, privateModes: null });
}

export async function customTermsStoreWith(terms: readonly CustomTermInput[]): Promise<CustomTermsStore> {
  const store = createTempCustomTermsStore();
  let version = 0;
  for (const term of terms) {
    version = (await store.add(version, term)).version;
  }
  return store;
}

export async function storedTerms(store: CustomTermsStore) {
  return (await store.list()).entries;
}
