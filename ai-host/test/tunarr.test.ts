// Drives TunarrClient against a small in-memory fake of the Tunarr endpoints it uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TunarrClient, FILLER_NAMES } from '../src/tunarr.js';
import { loadConfig } from '../src/config.js';

function fakeTunarr() {
  const state = {
    sources: [] as any[],
    fillers: [] as { id: string; name: string; programs: any[] }[],
    scans: 0,
    programsByLib: {} as Record<string, any[]>,
  };
  const json = (body: unknown, status = 200) =>
    new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/api/, '');
    const m = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (m === 'GET' && p === '/media-sources') return json(state.sources);
    if (m === 'POST' && p === '/media-sources') {
      const id = `src${state.sources.length + 1}`;
      state.sources.push({ ...body, id, libraries: body.paths.map((path: string, i: number) => ({ id: `${id}-lib${i}`, externalKey: path, name: path })) });
      return json({ id }, 201);
    }
    let r = p.match(/^\/media-sources\/(\w+)\/scan$/);
    if (m === 'POST' && r) {
      state.scans++;
      return json(undefined, 202);
    }
    if (m === 'GET' && /\/all\/status$/.test(p)) return json({ state: 'not_scanning' });
    r = p.match(/^\/media-libraries\/([\w-]+)\/programs$/);
    if (m === 'GET' && r) {
      const all = state.programsByLib[r[1]!] ?? [];
      const off = Number(u.searchParams.get('offset') ?? 0);
      return json({ result: all.slice(off, off + 100), total: all.length });
    }
    if (m === 'GET' && p === '/filler-lists') return json(state.fillers.map(({ id, name }) => ({ id, name })));
    if (m === 'POST' && p === '/filler-lists') {
      const id = `f${state.fillers.length + 1}`;
      state.fillers.push({ id, ...body });
      return json({ id }, 201);
    }
    r = p.match(/^\/filler-lists\/(\w+)$/);
    if (m === 'PUT' && r) {
      const f = state.fillers.find((x) => x.id === r![1]);
      Object.assign(f!, body);
      return json({ id: f!.id });
    }
    return json({ message: `unhandled ${m} ${p}` }, 404);
  }) as unknown as typeof fetch;
  return { state, fetchImpl };
}

const cfg = loadConfig().tunarr;
cfg.clipsPath = '/clips';
const prog = (path: string) => ({ type: 'content', id: path, duration: 10000, program: { externalId: path, title: path } });

test('creates the clips source once and mirrors present clips into filler lists', async () => {
  const { state, fetchImpl } = fakeTunarr();
  const client = new TunarrClient(cfg, fetchImpl);
  const source = await client.ensureSource();
  assert.equal(state.sources.length, 1);
  assert.deepEqual(source.paths, ['/clips/station-ids', '/clips/commercials', '/clips/promos']);
  await client.ensureSource();
  assert.equal(state.sources.length, 1, 'second call reuses the source');

  await client.scanAndWait(source.id, 5000, 1);
  assert.equal(state.scans, 1);

  state.programsByLib['src1-lib0'] = [prog('/clips/station-ids/a.mp4')];
  state.programsByLib['src1-lib1'] = [prog('/clips/commercials/x.mp4'), prog('/clips/commercials/gone.mp4')];
  const present = new Set(['/clips/station-ids/a.mp4', '/clips/commercials/x.mp4']);
  const counts = await client.syncFillerLists(source, present);
  assert.deepEqual(counts, { 'station-id': 1, commercial: 1, promo: 0 });
  assert.deepEqual(state.fillers.map((f) => f.name), [FILLER_NAMES['station-id'], FILLER_NAMES.commercial]);
  assert.deepEqual(state.fillers[1]!.programs.map((p) => p.id), ['/clips/commercials/x.mp4'], 'deleted clips are dropped');

  // Second sync updates in place instead of creating duplicates.
  present.add('/clips/commercials/gone.mp4');
  await client.syncFillerLists(source, present);
  assert.equal(state.fillers.length, 2);
  assert.equal(state.fillers[1]!.programs.length, 2);
});
