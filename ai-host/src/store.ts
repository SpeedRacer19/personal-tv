// Keeps track of the clips on disk: what kind each one is, when it was made,
// and when a promo stops being true (its programme has started). State lives
// in one JSON file beside the clip folders, outside the folders Tunarr scans.

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ClipKind } from './scripts.js';
import { FOLDERS } from './tunarr.js';

export type ClipRecord = {
  /** Path relative to the clips dir, e.g. "commercials/....mp4". */
  file: string;
  kind: ClipKind;
  createdAt: number;
  seconds: number;
  /** Promos only: epoch ms after which the clip must not air. */
  expiresAt?: number;
  brand?: string;
  /** Commercials: the product and what the ad is about, so new ads pick other subjects. */
  product?: string;
  topic?: string;
  area?: string;
  /** Name of the clip style that made it. */
  style?: string;
  /** Promos only: guide key "channelId|start|title" so one airing gets one promo. */
  promoKey?: string;
  /** Holiday station IDs: "holidayId:dayMs"; they expire when the holiday ends. */
  occasion?: string;
};

export class ClipStore {
  private records: ClipRecord[] = [];
  constructor(private dir: string) {}

  get statePath() {
    return path.join(this.dir, 'ai-host-state.json');
  }
  get tmpDir() {
    return path.join(this.dir, '.tmp');
  }

  async load(): Promise<void> {
    for (const folder of Object.values(FOLDERS)) await mkdir(path.join(this.dir, folder), { recursive: true });
    await mkdir(this.tmpDir, { recursive: true });
    let saved: ClipRecord[] = [];
    try {
      saved = JSON.parse(await readFile(this.statePath, 'utf8')).clips ?? [];
    } catch {
      /* first run */
    }
    const known = new Map(saved.filter((r) => existsSync(path.join(this.dir, r.file))).map((r) => [r.file, r]));
    // Adopt clips found on disk with no record (state file lost or hand-copied clips).
    for (const [kind, folder] of Object.entries(FOLDERS) as [ClipKind, string][]) {
      for (const name of await readdir(path.join(this.dir, folder))) {
        if (!name.toLowerCase().endsWith('.mp4')) continue;
        const file = `${folder}/${name}`;
        if (known.has(file)) continue;
        const st = await stat(path.join(this.dir, file));
        known.set(file, { file, kind, createdAt: st.mtimeMs, seconds: 0 });
      }
    }
    this.records = [...known.values()];
    await this.save();
  }

  async save(): Promise<void> {
    const tmp = `${this.statePath}.tmp`;
    await writeFile(tmp, JSON.stringify({ clips: this.records }, null, 2));
    await rename(tmp, this.statePath);
  }

  all(): ClipRecord[] {
    return [...this.records];
  }

  ofKind(kind: ClipKind): ClipRecord[] {
    return this.records.filter((r) => r.kind === kind).sort((a, b) => a.createdAt - b.createdAt);
  }

  recentBrands(limit = 12): string[] {
    return this.ofKind('commercial')
      .slice(-limit)
      .map((r) => r.brand)
      .filter((b): b is string => !!b);
  }

  /** The commercials on disk, oldest first, as the writer needs them to avoid repeats. */
  recentAds(limit = 40): { brand?: string; product?: string; topic?: string; area?: string }[] {
    return this.ofKind('commercial')
      .slice(-limit)
      .map(({ brand, product, topic, area }) => ({ brand, product, topic, area }));
  }

  hasPromo(promoKey: string): boolean {
    return this.records.some((r) => r.promoKey === promoKey);
  }

  /** Moves a finished render into its folder and records it. */
  async add(tmpFile: string, finalName: string, record: Omit<ClipRecord, 'file'>): Promise<ClipRecord> {
    const file = `${FOLDERS[record.kind]}/${finalName}`;
    await rename(tmpFile, path.join(this.dir, file));
    const rec = { ...record, file };
    this.records.push(rec);
    await this.save();
    return rec;
  }

  async remove(rec: ClipRecord): Promise<void> {
    await unlink(path.join(this.dir, rec.file)).catch(() => undefined);
    this.records = this.records.filter((r) => r.file !== rec.file);
  }

  /**
   * Drops promos whose programme starts within `graceMs`, and the oldest clips
   * of any kind above its cap. Returns how many clips were removed.
   */
  async prune(caps: Record<ClipKind, number>, now = Date.now(), graceMs = 10 * 60_000): Promise<number> {
    const doomed = new Set<ClipRecord>();
    for (const r of this.records) if (r.expiresAt !== undefined && r.expiresAt - graceMs <= now) doomed.add(r);
    for (const kind of Object.keys(caps) as ClipKind[]) {
      const live = this.ofKind(kind).filter((r) => !doomed.has(r));
      for (const r of live.slice(0, Math.max(0, live.length - caps[kind]))) doomed.add(r);
    }
    for (const r of doomed) await this.remove(r);
    if (doomed.size) await this.save();
    return doomed.size;
  }
}

export function slug(text: string, max = 40): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, max)
      .trim() || 'clip'
  );
}
