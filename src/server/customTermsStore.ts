import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isCustomTerm } from '../shared/payloadGuards.js';
import { CUSTOM_TERMS_VERSION_CONFLICT_MESSAGE, customTermsLockedMessage } from '../shared/customTerms.js';
import type { CustomTermsPort, PreAnalysisLock } from './subtitles/index.js';
import type { CustomTerm, CustomTermInput, CustomTermsResponse } from '../shared/types.js';
import { atomicWriteJson } from './atomicWrite.js';
import { CodedError } from './codedError.js';
import { isErrnoCode } from './errno.js';
import { ensurePrivateDir, type PrivateFileModes } from './filePermissions.js';
import { readRecord } from './record.js';

const CUSTOM_TERMS_FILE = 'custom-terms.json';

export class CustomTermsVersionConflictError extends CodedError<'CUSTOM_TERMS_VERSION_CONFLICT'> {
  constructor() {
    super('CUSTOM_TERMS_VERSION_CONFLICT', CUSTOM_TERMS_VERSION_CONFLICT_MESSAGE);
  }
}

export class CustomTermsLockedError extends CodedError<'CUSTOM_TERMS_LOCKED'> {
  constructor(videoTitle: string) {
    super('CUSTOM_TERMS_LOCKED', customTermsLockedMessage(videoTitle));
  }
}

export class InvalidCustomTermError extends CodedError<'INVALID_CUSTOM_TERM'> {
  constructor(message: string) {
    super('INVALID_CUSTOM_TERM', message);
  }
}

export class DuplicateCustomTermError extends CodedError<'DUPLICATE_CUSTOM_TERM'> {
  constructor(source: string) {
    super('DUPLICATE_CUSTOM_TERM', `术语表中已有相同原文和译文的条目：${source}`);
  }
}

export class CustomTermNotFoundError extends CodedError<'CUSTOM_TERM_NOT_FOUND'> {
  constructor() {
    super('CUSTOM_TERM_NOT_FOUND', '术语条目不存在，请刷新后重试');
  }
}

export function customTermInputOf(value: unknown): CustomTermInput {
  const raw = readRecord(value);
  const field = (key: keyof CustomTermInput): string => {
    const item = raw[key];
    if (item === undefined) return '';
    if (typeof item !== 'string') throw new InvalidCustomTermError('术语条目格式无效');
    return item.trim();
  };
  const input = { source: field('source'), target: field('target'), note: field('note') };
  if (!input.source) {
    throw new InvalidCustomTermError('原文不能为空');
  }
  return input;
}

export function customTermsVersionOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new InvalidCustomTermError('缺少术语表版本号');
  }
  return value;
}

function isDuplicate(a: CustomTermInput, b: CustomTermInput): boolean {
  return a.source.toLowerCase() === b.source.toLowerCase() && a.target === b.target;
}

export interface CustomTermsStoreOptions {
  dataDir: string;
  privateModes: PrivateFileModes | null;
}

export class CustomTermsStore implements CustomTermsPort {
  readonly filePath: string;
  private readonly dataDir: string;
  private readonly privateModes: PrivateFileModes | null;
  private table: CustomTermsResponse | null = null;
  private chain: Promise<void> = Promise.resolve();
  private readonly lockHolders: PreAnalysisLock[] = [];

  constructor(options: CustomTermsStoreOptions) {
    this.dataDir = options.dataDir;
    this.privateModes = options.privateModes;
    this.filePath = path.join(options.dataDir, CUSTOM_TERMS_FILE);
  }

  async list(): Promise<CustomTermsResponse> {
    const table = structuredClone(await this.load());
    const holder = this.lockHolders[0];
    return holder === undefined ? table : { ...table, lockedByVideoTitle: holder.videoTitle };
  }

  add(expectedVersion: number, input: CustomTermInput): Promise<CustomTermsResponse> {
    return this.write(expectedVersion, (entries) => {
      if (entries.some((entry) => isDuplicate(entry, input))) {
        throw new DuplicateCustomTermError(input.source);
      }
      return [...entries, { id: crypto.randomUUID(), ...input, origin: 'manual' }];
    });
  }

  update(expectedVersion: number, id: string, input: CustomTermInput): Promise<CustomTermsResponse> {
    return this.write(expectedVersion, (entries) => {
      if (!entries.some((entry) => entry.id === id)) {
        throw new CustomTermNotFoundError();
      }
      if (entries.some((entry) => entry.id !== id && isDuplicate(entry, input))) {
        throw new DuplicateCustomTermError(input.source);
      }
      return entries.map((entry) => (entry.id === id ? { id, ...input, origin: 'manual' } : entry));
    });
  }

  remove(expectedVersion: number, id: string): Promise<CustomTermsResponse> {
    return this.write(expectedVersion, (entries) => {
      if (!entries.some((entry) => entry.id === id)) {
        throw new CustomTermNotFoundError();
      }
      return entries.filter((entry) => entry.id !== id);
    });
  }

  async readThenAppend(
    lock: PreAnalysisLock,
    analyze: (entries: readonly CustomTerm[]) => Promise<readonly CustomTermInput[]>,
  ): Promise<readonly CustomTerm[]> {
    this.lockHolders.push(lock);
    try {
      return await this.enqueue(async () => {
        const additions = await analyze(structuredClone((await this.load()).entries));
        return (await this.append(lock.videoTitle, additions)).entries;
      });
    } finally {
      const index = this.lockHolders.findIndex((holder) => holder.jobId === lock.jobId);
      if (index !== -1) this.lockHolders.splice(index, 1);
    }
  }

  private async append(originVideoTitle: string, additions: readonly CustomTermInput[]): Promise<CustomTermsResponse> {
    const current = await this.load();
    const entries = [...current.entries];
    for (const addition of additions) {
      if (!entries.some((entry) => isDuplicate(entry, addition))) {
        entries.push({ id: crypto.randomUUID(), ...addition, origin: 'preAnalysis', originVideoTitle });
      }
    }
    if (entries.length === current.entries.length) {
      return structuredClone(current);
    }
    return this.persist({ version: current.version + 1, entries });
  }

  private write(
    expectedVersion: number,
    change: (entries: CustomTerm[]) => CustomTerm[],
  ): Promise<CustomTermsResponse> {
    const holder = this.lockHolders[0];
    if (holder !== undefined) {
      return Promise.reject(new CustomTermsLockedError(holder.videoTitle));
    }
    return this.enqueue(async () => {
      const current = await this.load();
      if (current.version !== expectedVersion) {
        throw new CustomTermsVersionConflictError();
      }
      return this.persist({ version: current.version + 1, entries: change(current.entries) });
    });
  }

  private async persist(next: CustomTermsResponse): Promise<CustomTermsResponse> {
    await ensurePrivateDir(this.dataDir, this.privateModes);
    await atomicWriteJson(this.filePath, next, { mode: this.privateModes?.file });
    this.table = next;
    return structuredClone(next);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async load(): Promise<CustomTermsResponse> {
    if (this.table) return this.table;
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (err) {
      if (!isErrnoCode(err, 'ENOENT')) throw err;
      this.table = { version: 0, entries: [] };
      return this.table;
    }
    const parsed = readRecord(JSON.parse(raw));
    this.table = {
      version: typeof parsed.version === 'number' ? parsed.version : 0,
      entries: Array.isArray(parsed.entries) ? parsed.entries.filter((entry) => isCustomTerm(entry)) : [],
    };
    return this.table;
  }
}
