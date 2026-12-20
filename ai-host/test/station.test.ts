import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Station } from '../src/station.js';
import type { TunarrClient } from '../src/tunarr.js';

test('sync fails loudly when Tunarr sees none of the clips on disk', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'station-test-'));
  try {
    const cfg = loadConfig();
    cfg.clips.dir = dir;
    cfg.tunarr.clipsPath = '/clips';
    const fakeTunarr = {
      ensureSource: async () => ({ id: 's', libraries: [] }),
      scanAndWait: async () => undefined,
      syncFillerLists: async () => ({ 'station-id': 0, commercial: 0, promo: 0 }),
    } as unknown as TunarrClient;
    const station = new Station(cfg, { label: 'x', write: async () => null }, { label: 'none', speak: async () => null }, fakeTunarr);
    await station.store.load();
    await mkdir(path.join(dir, 'station-ids'), { recursive: true });
    await writeFile(path.join(dir, 'station-ids', 'a.mp4'), 'x');
    await station.store.load();
    await assert.rejects(station.syncTunarr(), /holds none of our 1 clips/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
