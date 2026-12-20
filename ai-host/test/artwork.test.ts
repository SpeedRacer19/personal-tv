import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { TunarrClient } from '../src/tunarr.js';
import { upcomingTitles } from '../src/station.js';

test('artwork saves images and ignores non-images', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'art-test-'));
  try {
    const cfg = loadConfig().tunarr;
    cfg.url = 'http://tunarr:8000';
    const urls: string[] = [];
    const img = Buffer.alloc(4096, 7);
    const fake = (async (url: string) => {
      urls.push(url);
      if (url.includes('/p1/')) return new Response(img, { headers: { 'content-type': 'image/jpeg' } });
      return new Response('{"error":"nope"}', { status: 404, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const t = new TunarrClient(cfg, fake);
    const out = path.join(dir, 'a.img');
    assert.equal(await t.artwork('p1', 'poster', ['thumbnail'], out), out);
    assert.deepEqual(await readFile(out), img);
    assert.equal(urls[0], 'http://tunarr:8000/api/programs/p1/artwork/poster?fallbackArtworkTypes=thumbnail');
    assert.equal(await t.artwork('p2', 'fanart', [], path.join(dir, 'b.img')), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('upcomingTitles lists distinct content soonest first, skipping finished and filler', () => {
  const now = 1_000_000;
  const list = upcomingTitles(
    [
      { id: 'a', name: 'A', number: 5, programs: [
        { type: 'content', id: 'x', start: now - 5000, stop: now - 1, program: { type: 'movie', title: 'Done' } },
        { type: 'content', id: 'y', start: now + 9000, stop: now + 99999, program: { type: 'movie', title: 'Heat' } },
        { type: 'flex', start: now + 99999, stop: now + 199999 },
      ] },
      { id: 'b', name: 'B', number: 3, programs: [
        { type: 'content', id: 'z', start: now + 100, stop: now + 9999, program: { type: 'episode', title: 'Pilot', show: { title: 'Twin Peaks' } } },
        { type: 'content', id: 'w', start: now + 20000, stop: now + 99999, program: { type: 'movie', title: 'Heat' } },
      ] },
    ],
    now,
  );
  assert.deepEqual(list.map((u) => [u.title, u.channelNumber, u.programId]), [['Twin Peaks', 3, 'z'], ['Heat', 5, 'y']]);
});
