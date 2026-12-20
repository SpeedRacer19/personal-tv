// The programmer against a fake Tunarr: rules, mood fit, padding, scheduling, AI.
process.env.TZ = 'Asia/Bangkok';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { TunarrClient } from '../src/tunarr.js';
import type { Llm } from '../src/llm.js';
import { Programmer, isDue, lastDueMoment } from '../src/programmer/index.js';
import { PlanSchema, PlanStore } from '../src/programmer/plans.js';
import { ratingLevel, ruleBreak, type Film } from '../src/programmer/catalog.js';
import { readMood, moodScore, flowOrder } from '../src/programmer/mood.js';
import { parseReply } from '../src/programmer/ai.js';

const MIN = 60_000;

type M = { title: string; year: number; rating: string | null; genres: string[]; tags?: string[]; min: number; summary?: string };
const MOVIES: M[] = [
  { title: 'Hollow Pines', year: 1982, rating: 'R', genres: ['Horror'], tags: ['Halloween'], min: 95, summary: 'A haunted cabin.' },
  { title: 'The Long Night', year: 1979, rating: 'R', genres: ['Horror', 'Thriller'], min: 101 },
  { title: 'Basement', year: 2019, rating: 'NC-17', genres: ['Horror'], min: 88 },
  { title: 'Grandma Bakes', year: 2004, rating: 'PG', genres: ['Comedy', 'Family'], min: 92, summary: 'A heartwarming small town comedy.' },
  { title: 'Snow Day', year: 1999, rating: 'G', genres: ['Family', 'Comedy'], tags: ['Christmas'], min: 85, summary: 'Christmas in a small town.' },
  { title: 'Puppy Pals', year: 2010, rating: 'G', genres: ['Animation', 'Family'], min: 80 },
  { title: 'Fist Of Fury Road', year: 1988, rating: 'R', genres: ['Action'], min: 110 },
  { title: 'Space Docks', year: 1986, rating: 'PG-13', genres: ['Science Fiction', 'Adventure'], tags: ['Star Wars'], min: 124 },
  { title: 'Unrated Thing', year: 1975, rating: null, genres: ['Horror'], min: 90 },
  { title: 'No Length Yet', year: 2001, rating: 'PG', genres: ['Comedy'], min: 0 },
];

function fakeTunarr() {
  const state = {
    channels: [{ id: 'ch-1', name: 'Late Night', number: 5, startTime: 0, duration: 0, groupTitle: 'tunarr', programCount: 3 }],
    lineups: {} as Record<string, any[]>,
    puts: [] as any[],
  };
  const programs = MOVIES.map((m, i) => ({
    type: 'content',
    id: `m${i}`,
    duration: m.min * MIN,
    program: { type: 'movie', title: m.title, year: m.year, rating: m.rating, genres: m.genres.map((name) => ({ name })), tags: m.tags ?? [], summary: m.summary ?? null, state: 'ok' },
  }));
  const json = (body: unknown, status = 200) => new Response(body === undefined ? '' : JSON.stringify(body), { status });
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/api/, '');
    const m = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (m === 'GET' && p === '/channels') return json(state.channels);
    if (m === 'GET' && p === '/media-sources')
      return json([
        { id: 's1', type: 'plex', name: 'Plex', libraries: [{ id: 'lib-movies', name: 'Movies', mediaType: 'movies', enabled: true }, { id: 'lib-tv', name: 'TV', mediaType: 'shows', enabled: true }] },
        { id: 's2', type: 'local', name: 'AI Host Clips', libraries: [{ id: 'clips', name: 'c', mediaType: 'movies' }] },
      ]);
    if (m === 'GET' && p === '/media-libraries/lib-movies/programs') {
      const off = Number(u.searchParams.get('offset') ?? 0);
      return json({ result: programs.slice(off, off + 100), total: programs.length });
    }
    let r = p.match(/^\/channels\/([\w-]+)\/programming$/);
    if (m === 'POST' && r) {
      state.lineups[r[1]!] = body.lineup;
      assert.equal(body.type, 'manual');
      return json({});
    }
    r = p.match(/^\/channels\/([\w-]+)$/);
    if (r && m === 'GET') return json(state.channels.find((c) => c.id === r![1]));
    if (r && m === 'PUT') {
      state.puts.push(body);
      return json(body);
    }
    return json({ error: `unhandled ${m} ${p}` }, 404);
  }) as typeof fetch;
  return { state, fetchImpl };
}

async function setup(llm?: Llm) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'prog-'));
  process.env.CLIPS_DIR = dir;
  process.env.LLM_PROVIDER = llm ? 'ollama' : 'none';
  const cfg = loadConfig();
  const fake = fakeTunarr();
  const tunarr = new TunarrClient(cfg.tunarr, fake.fetchImpl);
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const programmer = new Programmer(cfg, llm ?? { label: 'templates only', write: async () => null }, tunarr, new PlanStore(path.join(dir, 'p.json')), rand);
  return { programmer, fake, dir };
}

const film = (o: Partial<Film>): Film => ({ id: 'x', title: 't', year: 2000, rating: 'PG', durationMs: 90 * MIN, genres: [], tags: [], summary: '', libraryId: 'l', directors: [], ...o });

test('ratings sit on one ladder, with country prefixes and unrated handled', () => {
  assert.equal(ratingLevel('PG-13'), ratingLevel('TV-14'));
  assert.equal(ratingLevel('gb/15'), ratingLevel('R'));
  assert.equal(ratingLevel('NR'), null);
  const plan = PlanSchema.parse({ maxRating: 'PG-13' });
  assert.equal(ruleBreak(film({ rating: 'R' }), plan), 'rating');
  assert.equal(ruleBreak(film({ rating: 'PG' }), plan), null);
  assert.equal(ruleBreak(film({ rating: null }), plan), 'unrated');
  assert.equal(ruleBreak(film({ rating: null }), { ...plan, allowUnrated: true }), null);
});

test('labels and genres are hard filters, case-insensitive', () => {
  const plan = PlanSchema.parse({ requireTags: ['star wars'], excludeGenres: ['horror'] });
  assert.equal(ruleBreak(film({ tags: ['Star Wars'] }), plan), null);
  assert.equal(ruleBreak(film({ tags: [] }), plan), 'label');
  assert.equal(ruleBreak(film({ tags: ['Star Wars'], genres: ['Horror'] }), plan), 'excluded genre');
});

test('mood reading: vocabulary, decades and "no ..." phrases', () => {
  const dread = readMood('late night dread, 80s, no comedy');
  assert.ok(dread.want.get('horror')! > 0);
  assert.deepEqual(dread.years, [[1980, 1989]]);
  assert.ok(dread.avoid.has('comedy'));
  const horror80s = film({ genres: ['Horror'], year: 1982 });
  const comedy = film({ genres: ['Comedy'], year: 1985 });
  assert.ok(moodScore(horror80s, dread) > moodScore(comedy, dread));
  const xmas = readMood('cozy christmas');
  assert.ok(moodScore(film({ genres: ['Family'], summary: 'Christmas eve' }), xmas) > moodScore(film({ genres: ['Action'] }), xmas));
});

test('flow order keeps neighbours alike', () => {
  const films = [
    film({ id: 'a', genres: ['Horror'], year: 1980 }),
    film({ id: 'b', genres: ['Comedy'], year: 2010 }),
    film({ id: 'c', genres: ['Horror', 'Thriller'], year: 1982 }),
    film({ id: 'd', genres: ['Comedy', 'Family'], year: 2012 }),
  ];
  const out = flowOrder(films, () => 0, () => 0);
  const pos = Object.fromEntries(out.map((f, i) => [f.id, i]));
  assert.equal(Math.abs(pos.a! - pos.c!), 1);
  assert.equal(Math.abs(pos.b! - pos.d!), 1);
});

test('builds a padded lineup that never breaks the rules, and writes it', async () => {
  const { programmer, fake } = await setup();
  const plan = PlanSchema.parse({ enabled: true, mood: 'late night dread', maxRating: 'R', lineupHours: 6, padMinutes: 30 });
  await programmer.plans.setPlan('ch-1', plan);
  // 2026-12-20 22:07 in Bangkok.
  const now = Date.parse('2026-12-20T15:07:30Z');
  const r = await programmer.build('ch-1', { write: true, now });
  assert.ok(r.written);
  const titles = r.items.map((i) => i.title);
  assert.ok(!titles.includes('Basement'), 'NC-17 must not air under an R limit');
  assert.ok(!titles.includes('Unrated Thing'), 'unrated is out unless allowed');
  assert.ok(!titles.includes('No Length Yet'), 'items without a length are skipped');
  assert.ok(r.notes.some((n) => n.includes('no length')));
  // Horror leads the night.
  assert.ok(['Hollow Pines', 'The Long Night'].includes(titles[0]!), `first was ${titles[0]}`);
  // Lead-in break to 22:30, then every movie starts on a half hour.
  const lineup = fake.state.lineups['ch-1']!;
  assert.deepEqual(lineup[0], { type: 'flex', duration: 23 * MIN });
  for (const it of r.items) assert.equal(new Date(it.start).getMinutes() % 30, 0);
  assert.equal(lineup.filter((x) => x.type === 'content').length, r.items.length);
  assert.ok(lineup.every((x) => x.duration > 0));
  // Start time moved to the build minute, read-only fields left out.
  assert.equal(fake.state.puts.length, 1);
  assert.equal(fake.state.puts[0].startTime, Date.parse('2026-12-20T15:07:00Z'));
  assert.equal(fake.state.puts[0].programCount, undefined);
  // History remembers bookings for the cooldown.
  assert.equal(Object.keys(programmer.plans.state('ch-1').history).length, r.items.length);
});

test('preview writes nothing; empty rule set gives a clear error', async () => {
  const { programmer, fake } = await setup();
  const r = await programmer.build('ch-1', { write: false, plan: PlanSchema.parse({ mood: 'cozy', padMinutes: 0, lineupHours: 3 }) });
  assert.equal(r.written, false);
  assert.equal(fake.state.lineups['ch-1'], undefined);
  assert.ok(r.lineup.every((x) => x.type === 'content'));
  await assert.rejects(programmer.build('ch-1', { write: false, plan: PlanSchema.parse({ requireTags: ['nope'] }) }), /No movies pass/);
});

test('AI picks are limited to the eligible pool and keep their order', async () => {
  let prompt = '';
  const llm: Llm = {
    label: 'ollama:test',
    write: async (_s, p) => {
      prompt = p;
      // Pick items 2 then 1, plus a bogus number and a duplicate.
      return '```json\n{"theme":"Midnight dread","picks":[{"n":2,"why":"slow burn"},{"n":1},{"n":99},{"n":2}]}\n```';
    },
  };
  const { programmer } = await setup(llm);
  const plan = PlanSchema.parse({ mood: 'late night dread', includeGenres: ['Horror'], maxRating: 'R', lineupHours: 3, padMinutes: 0 });
  const r = await programmer.build('ch-1', { write: false, plan });
  assert.match(r.method, /^ai/);
  assert.equal(r.theme, 'Midnight dread');
  assert.ok(!prompt.includes('Basement') && !prompt.includes('Grandma'), 'pool holds only eligible films');
  assert.equal(r.items[0]!.why, 'slow burn');
  assert.equal(new Set(r.items.map((i) => i.programId)).size, r.items.length);
});

test('a useless AI answer falls back to the heuristic', async () => {
  const { programmer } = await setup({ label: 'ollama:test', write: async () => 'sorry, I cannot' });
  const r = await programmer.build('ch-1', { write: false, plan: PlanSchema.parse({ mood: 'cozy', lineupHours: 2 }) });
  assert.equal(r.method, 'heuristic');
  assert.ok(r.items.length > 0);
});

test('parseReply ignores junk', () => {
  assert.equal(parseReply('nope', []), null);
  assert.equal(parseReply('{"picks":[{"n":5}]}', [film({})]), null);
});

test('refresh schedule: daily at the set hour, weekly on the set day, manual never', () => {
  const plan = PlanSchema.parse({ enabled: true, refresh: 'daily', refreshHour: 4 });
  const at = (s: string) => Date.parse(s);
  // 03:00 Bangkok on the 20th = 20:00Z on the 19th; last due moment is 04:00 on the 19th.
  assert.equal(lastDueMoment(plan, at('2026-12-19T20:00:00Z')), at('2026-12-18T21:00:00Z'));
  assert.ok(isDue(plan, undefined, at('2026-12-19T20:00:00Z')));
  assert.ok(!isDue(plan, at('2026-12-18T21:05:00Z'), at('2026-12-19T20:00:00Z')));
  assert.ok(isDue(plan, at('2026-12-18T21:05:00Z'), at('2026-12-19T21:01:00Z')));
  const weekly = { ...plan, refresh: 'weekly' as const, refreshDay: 0 };
  // 2026-12-20 is a Sunday.
  assert.equal(lastDueMoment(weekly, at('2026-12-23T00:00:00Z')), at('2026-12-19T21:00:00Z'));
  assert.equal(lastDueMoment({ ...plan, refresh: 'manual' }, Date.now()), null);
  assert.ok(!isDue({ ...plan, enabled: false }, undefined, Date.now()));
});

test('tick rebuilds due channels only', async () => {
  const { programmer, fake } = await setup();
  await programmer.plans.setPlan('ch-1', { enabled: true, lineupHours: 3 });
  await programmer.tick(Date.parse('2026-12-20T15:00:00Z'));
  assert.deepEqual(programmer.lastTick?.ran, ['Late Night']);
  fake.state.lineups = {};
  await programmer.tick(Date.parse('2026-12-20T15:10:00Z'));
  assert.deepEqual(programmer.lastTick?.ran, []);
  assert.equal(fake.state.lineups['ch-1'], undefined);
});
