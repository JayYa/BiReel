import fs from 'node:fs/promises';
import path from 'node:path';
import type { CookieSource } from '../../shared/types.js';
import { atomicWriteJson, atomicWriteText } from '../atomicWrite.js';
import type { Clock } from '../clock.js';

type CookieSourceMode = CookieSource['mode'];

const SNAPSHOT_DIR = 'inspection-snapshots';
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SNAPSHOT_MAX_AGE_MS = 60 * 60 * 1000;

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

function inspectedVideoId(rawJson: string): string | null {
  const parsed = parseJson(rawJson);
  if (typeof parsed !== 'object' || parsed === null || !('id' in parsed)) return null;
  const { id } = parsed;
  return typeof id === 'string' && VIDEO_ID_RE.test(id) ? id : null;
}

function isCookieSourceMode(value: unknown): value is CookieSourceMode {
  return value === 'none' || value === 'extension' || value === 'browser';
}

async function readMeta(filePath: string): Promise<SnapshotMeta | null> {
  const parsed = parseJson(await fs.readFile(filePath, 'utf8').catch(() => ''));
  if (typeof parsed !== 'object' || parsed === null || !('takenAt' in parsed) || !('cookieMode' in parsed)) {
    return null;
  }
  const { takenAt, cookieMode } = parsed;
  return typeof takenAt === 'number' && isCookieSourceMode(cookieMode) ? { takenAt, cookieMode } : null;
}

export interface InspectionSnapshots {
  save(rawJson: string, cookieMode: CookieSourceMode): Promise<void>;
  find(videoId: string, cookieMode: CookieSourceMode): Promise<string | null>;
}

export function createInspectionSnapshots(deps: { dataDir: string; clock: Clock }): InspectionSnapshots {
  const dir = path.join(deps.dataDir, SNAPSHOT_DIR);
  const infoPath = (videoId: string) => path.join(dir, `${videoId}.info.json`);
  const metaPath = (videoId: string) => path.join(dir, `${videoId}.meta.json`);

  return {
    async save(rawJson, cookieMode) {
      const videoId = inspectedVideoId(rawJson);
      if (!videoId) return;
      await atomicWriteText(infoPath(videoId), rawJson, { clock: deps.clock });
      const meta: SnapshotMeta = { takenAt: deps.clock.now(), cookieMode };
      await atomicWriteJson(metaPath(videoId), meta, { clock: deps.clock });
    },

    async find(videoId, cookieMode) {
      if (!VIDEO_ID_RE.test(videoId)) return null;
      const meta = await readMeta(metaPath(videoId));
      if (!meta || meta.cookieMode !== cookieMode) return null;
      const age = deps.clock.now() - meta.takenAt;
      if (age < 0 || age > SNAPSHOT_MAX_AGE_MS) return null;
      try {
        await fs.access(infoPath(videoId));
        return infoPath(videoId);
      } catch {
        return null;
      }
    },
  };
}
