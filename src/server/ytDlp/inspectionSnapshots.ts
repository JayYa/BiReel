import fs from 'node:fs/promises';
import path from 'node:path';
import type { CookieSource } from '../../shared/types.js';
import { atomicWriteJson, atomicWriteText } from '../atomicWrite.js';
import type { Clock } from '../clock.js';
import { isRecord } from '../../shared/guards.js';

type CookieSourceMode = CookieSource['mode'];

const SNAPSHOT_DIR = 'inspection-snapshots';
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SNAPSHOT_MAX_AGE_MS = 60 * 60 * 1000;
const SNAPSHOT_SUFFIX = '.info.json';
const META_SUFFIX = '.meta.json';

interface SnapshotMeta {
  takenAt: number;
  cookieMode: CookieSourceMode;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseVideoId(value: unknown): string | null {
  return typeof value === 'string' && VIDEO_ID_RE.test(value) ? value : null;
}

function isCookieSourceMode(value: unknown): value is CookieSourceMode {
  return value === 'none' || value === 'extension' || value === 'browser';
}

async function readMeta(filePath: string): Promise<SnapshotMeta | null> {
  const meta = parseJson(await fs.readFile(filePath, 'utf8').catch(() => ''));
  if (!isRecord(meta)) return null;
  const { takenAt, cookieMode } = meta;
  return typeof takenAt === 'number' && isCookieSourceMode(cookieMode) ? { takenAt, cookieMode } : null;
}

export interface InspectionSnapshots {
  save(videoId: string, rawJson: string, cookieMode: CookieSourceMode): Promise<void>;
  find(videoId: string, cookieMode: CookieSourceMode): Promise<string | null>;
  pruneExpired(): Promise<void>;
}

export function createInspectionSnapshots(deps: { dataDir: string; clock: Clock }): InspectionSnapshots {
  const dir = path.join(deps.dataDir, SNAPSHOT_DIR);
  const snapshotPath = (videoId: string) => path.join(dir, `${videoId}${SNAPSHOT_SUFFIX}`);
  const metaPath = (videoId: string) => path.join(dir, `${videoId}${META_SUFFIX}`);
  const isExpired = (time: number) => deps.clock.now() - time > SNAPSHOT_MAX_AGE_MS;

  async function pruneExpired(): Promise<void> {
    const names = await fs.readdir(dir).catch((): string[] => []);
    const liveSnapshots = new Set<string>();
    const leftovers: string[] = [];
    for (const name of names) {
      const videoId = name.endsWith(META_SUFFIX) ? parseVideoId(name.slice(0, -META_SUFFIX.length)) : null;
      const meta = videoId ? await readMeta(metaPath(videoId)) : null;
      if (!videoId || !meta) {
        leftovers.push(name);
      } else if (!isExpired(meta.takenAt)) {
        liveSnapshots.add(`${videoId}${SNAPSHOT_SUFFIX}`);
      } else {
        await fs
          .rm(snapshotPath(videoId), { force: true })
          .then(() => fs.rm(metaPath(videoId), { force: true }))
          .catch(() => {});
      }
    }
    for (const name of leftovers.filter((leftover) => !liveSnapshots.has(leftover))) {
      const filePath = path.join(dir, name);
      await fs
        .stat(filePath)
        .then((stats) => (isExpired(stats.mtimeMs) ? fs.rm(filePath, { force: true }) : undefined))
        .catch(() => {});
    }
  }

  return {
    async save(rawVideoId, rawJson, cookieMode) {
      const videoId = parseVideoId(rawVideoId);
      if (!videoId) return;
      await fs.rm(metaPath(videoId), { force: true });
      await atomicWriteText(snapshotPath(videoId), rawJson);
      const meta: SnapshotMeta = { takenAt: deps.clock.now(), cookieMode };
      await atomicWriteJson(metaPath(videoId), meta);
      await pruneExpired();
    },

    async find(videoId, cookieMode) {
      const id = parseVideoId(videoId);
      if (!id) return null;
      const meta = await readMeta(metaPath(id));
      if (!meta || meta.cookieMode !== cookieMode) return null;
      const age = deps.clock.now() - meta.takenAt;
      if (age < 0 || isExpired(meta.takenAt)) return null;
      try {
        await fs.access(snapshotPath(id));
        return snapshotPath(id);
      } catch {
        return null;
      }
    },

    pruneExpired,
  };
}
