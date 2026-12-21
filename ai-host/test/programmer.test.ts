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
  { title: 'Mall Rats Return', year: 1984, rating: 'PG', genres: ['Comedy'], min: 97 },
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
  // A sitcom listed out of order, with a special, and a TV-MA drama.
  const show = (uuid: string, title: string, rating: string, genres: string[], tags: string[] = []) => ({ uuid, title, year: 1990, rating, genres: genres.map((name) => ({ name })), tags, summary: `${title} summary` });
  const sitcom = show('sh-1', 'Corner Diner', 'TV-PG', ['Comedy'], ['Sitcoms']);
  const drama = show('sh-2', 'Night Ward', 'TV-MA', ['Drama', 'Crime']);
  const ep = (id: string, sh: any, season: number, n: number, min: number) => ({
    type: 'content', id, duration: min * MIN,
    program: { type: 'episode', title: `Ep ${season}x${n}`, episodeNumber: n, season: { index: season }, show: sh, showId: sh.uuid, tags: [], state: 'ok' },
  });
  const episodes = [
    ep('e1-3', sitcom, 1, 3, 22), ep('e1-1', sitcom, 1, 1, 22), ep('e0-1', sitcom, 0, 1, 22), ep('e1-2', sitcom, 1, 2, 22),
    ep('e2-1', sitcom, 2, 1, 22), ep('e1-4', sitcom, 1, 4, 22), ep('d1', drama, 1, 1, 44), ep('d2', drama, 1, 2, 44),
  ];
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
    if (m === 'GET' && p === '/media-libraries/lib-tv/programs') return json({ result: episodes, total: episodes.length });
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

const film = (o: Partial<Film>): Film => ({ kind: 'movie', actors: [], studios: [], id: 'x', title: 't', year: 2000, rating: 'PG', durationMs: 90 * MIN, genres: [], tags: [], summary: '', libraryId: 'l', directors: [], ...o });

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
  await assert.rejects(programmer.build('ch-1', { write: false, plan: PlanSchema.parse({ requireTags: ['nope'] }) }), /No movies or shows pass/);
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

test('TV shows air in episode order as blocks, obey show ratings, and resume after what aired', async () => {
  const { programmer } = await setup();
  const plan = PlanSchema.parse({ enabled: true, content: 'shows', maxRating: 'PG-13', padMinutes: 30, blockMinutes: 60, lineupHours: 2, refresh: 'manual' });
  await programmer.plans.setPlan('ch-1', plan);
  const now = Date.parse('2026-12-20T12:00:00Z'); // 19:00 Bangkok
  const r = await programmer.build('ch-1', { write: true, now });
  // TV-MA drama is out (show rating); movies are out (content = shows); the special is skipped.
  assert.ok(r.items.every((i) => i.kind === 'episode' && i.title.startsWith('Corner Diner')));
  assert.deepEqual(r.items.map((i) => i.programId).slice(0, 4), ['e1-1', 'e1-2', 'e1-3', 'e1-4']);
  // Two 22-minute episodes per hour block, each on its own half hour.
  assert.deepEqual(r.items.slice(0, 2).map((i) => new Date(i.start).getMinutes()), [0, 30]);

  // 50 minutes later two episodes have aired (19:00, 19:30); the next build resumes at S1E3.
  const r2 = await programmer.build('ch-1', { write: true, now: now + 50 * MIN });
  assert.equal(r2.items[0]!.programId, 'e1-3');
  // And wraps past the end of the show back to the start.
  // Episodes: e1-1..e1-4 then e2-1. After S1E3..S2E1 air, it wraps to S1E1.
  assert.deepEqual(r2.items.map((i) => i.programId).slice(0, 3), ['e1-3', 'e1-4', 'e2-1']);
  // r2 starts 20:00; by 21:20 S1E3, S1E4 and S2E1 have aired.
  const r3 = await programmer.build('ch-1', { write: true, now: now + 140 * MIN });
  assert.equal(r3.items[0]!.programId, 'e1-1');
});

test('movies and shows mix on one channel; a show returns without repeating episodes', async () => {
  const { programmer } = await setup();
  const plan = PlanSchema.parse({ content: 'both', padMinutes: 30, lineupHours: 48, mood: 'comedy' });
  const r = await programmer.build('ch-1', { write: false, plan });
  const kinds = new Set(r.items.map((i) => i.kind));
  assert.ok(kinds.has('movie') && kinds.has('episode'));
  const dinerBlocks = r.items.filter((i, k) => i.showId === 'show:sh-1' && r.items[k - 1]?.showId !== 'show:sh-1').length;
  assert.ok(dinerBlocks >= 1 && dinerBlocks <= 3, `blocks: ${dinerBlocks}`);
  // No episode repeats within one build while the show has unaired ones.
  const eps = r.items.filter((i) => i.showId === 'show:sh-1').map((i) => i.programId);
  assert.equal(new Set(eps).size, eps.length);
});

test('host intros sit at the end of the break before each feature, so features still start on the mark', async () => {
  const { programmer, fake } = await setup();
  const cfg = programmer.cfg;
  const { IntroMaker } = await import('../src/programmer/intros.js');
  let n = 0;
  const subjects: any[] = [];
  class FakeMaker extends IntroMaker {
    override async make(s: any) {
      subjects.push(s);
      return { file: `intro-${n++}.mp4`, seconds: 20 };
    }
    override async prune() {
      return 0;
    }
  }
  const maker = new FakeMaker(cfg, programmer.llm, { label: 'none', speak: async () => null });
  (programmer as any).intros = maker;
  programmer.scanPollMs = 1;
  // Tunarr's view of our clips source, with the intros library already scanned.
  const base = cfg.tunarr.clipsPath;
  const paths = ['station-ids', 'commercials', 'promos', 'intros'].map((f) => `${base}/${f}`);
  const origFetch = (fake as any).fetchImpl;
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const p = new URL(url).pathname.replace(/^\/api/, '');
    const m = init.method ?? 'GET';
    if (m === 'GET' && p === '/media-sources') {
      const res = await origFetch(url, init);
      const list = (await res.json()).filter((s: any) => s.id !== 's2');
      list.push({ id: 'clips-src', type: 'local', name: 'AI Host Clips', paths, libraries: paths.map((k, i) => ({ id: `cl${i}`, name: k, mediaType: 'other_videos', externalKey: k })) });
      return new Response(JSON.stringify(list));
    }
    if (p === '/media-sources/clips-src/scan') return new Response('');
    if (p === '/media-sources/clips-src/all/status') return new Response(JSON.stringify({ state: 'not_scanning' }));
    if (p === '/media-libraries/cl3/programs') {
      const result = Array.from({ length: 20 }, (_, i) => ({ type: 'content', id: `intro-prog-${i}`, duration: 20_000, program: { externalId: `${base}/intros/intro-${i}.mp4` } }));
      return new Response(JSON.stringify({ result, total: result.length }));
    }
    return origFetch(url, init);
  }) as typeof fetch;
  (programmer.tunarr as any).fetchImpl = fetchImpl;

  const plan = PlanSchema.parse({ enabled: true, mood: 'late night dread', maxRating: 'R', lineupHours: 6, padMinutes: 30 });
  await programmer.plans.setPlan('ch-1', plan);
  const now = Date.parse('2026-12-20T15:07:30Z');
  const r = await programmer.build('ch-1', { write: true, now });
  const intros = r.items.filter((i) => i.kind === 'intro');
  const features = r.items.filter((i) => i.kind === 'movie');
  assert.equal(intros.length, features.length, 'one intro per feature: ' + r.notes.join(' / '));
  for (const f of features) {
    assert.equal(new Date(f.start).getMinutes() % 30, 0, 'feature still on the mark');
    const intro = r.items[r.items.indexOf(f) - 1]!;
    assert.equal(intro.kind, 'intro');
    assert.equal(intro.start + 20_000, f.start, 'intro ends exactly when the feature starts');
  }
  // The lineup written to Tunarr holds the intro programs, and durations still add up.
  const lineup = fake.state.lineups['ch-1']!;
  assert.ok(lineup.some((x: any) => x.id === 'intro-prog-0'));
  assert.equal(lineup[0].duration, 23 * MIN - 20_000);
  // The intro knows the feature's air time and metadata.
  assert.equal(subjects[0].start, features[0]!.start);
  assert.equal(subjects[0].film.title, features[0]!.title);
  assert.equal(subjects[0].programId, features[0]!.programId, 'artwork comes from the feature itself');
  // Preview does not render.
  const before = n;
  const pv = await programmer.build('ch-1', { write: false, now });
  assert.equal(n, before);
  assert.ok(pv.notes.some((x) => x.includes('introduce')));
});

test('intro scripts fall back to metadata-only templates', async () => {
  const { IntroMaker, templateTrivia, templateVoiceover } = await import('../src/programmer/intros.js');
  const f = film({ title: 'Alien', year: 1979, rating: 'R', directors: ['Ridley Scott'], actors: ['Sigourney Weaver', 'Tom Skerritt'], genres: ['Horror', 'Science Fiction'], durationMs: 117 * MIN });
  assert.deepEqual(templateTrivia(f), ['1979 \u00b7 Directed by Ridley Scott', 'Starring Sigourney Weaver & Tom Skerritt', 'R \u00b7 117 min \u00b7 Horror / Science Fiction']);
  assert.match(templateVoiceover({ film: f, start: 0, channelName: 'x', channelNumber: 1 }, 'Tonight at 8:00 PM'), /^Tonight at 8:00 PM: from 1979, Ridley Scott's Alien, starring Sigourney Weaver and Tom Skerritt\./);
  const cfg = loadConfig();
  const maker = new IntroMaker(cfg, { label: 'x', write: async () => 'no json here' }, { label: 'none', speak: async () => null });
  const s = await maker.script({ film: f, start: Date.parse('2026-12-20T13:00:00Z'), channelName: 'Late Night', channelNumber: 5 });
  assert.equal(s.headline, 'Alien');
  assert.equal(s.tag, 'FEATURE PRESENTATION');
  assert.equal(s.channelBug, 'CH 5 \u00b7 LATE NIGHT');
  assert.match(s.subline, /Tonight at 8:00/);
  // A model answer is used, but trivia comes back to metadata if it gives none.
  const llmMaker = new IntroMaker(cfg, { label: 'x', write: async () => '{"voiceover":"Tonight, a 1979 landmark from Ridley Scott. In space, no one can hear you scream."}' }, { label: 'none', speak: async () => null });
  const s2 = await llmMaker.script({ film: f, start: 0, channelName: 'Late Night', channelNumber: 5 });
  assert.match(s2.voiceover, /Ridley Scott/);
  assert.equal(s2.cards.length, 3);
});

test('"80\'s comedy films." makes 1980s and Comedy rules; nothing off-mood fills the gap', async () => {
  const p = readMood("80's comedy films.");
  assert.deepEqual(p.years, [[1980, 1989]]);
  assert.deepEqual(p.namedGenres, ['comedy']);
  const { programmer } = await setup();
  const r = await programmer.build('ch-1', { write: false, plan: PlanSchema.parse({ mood: "80's comedy films.", lineupHours: 6, padMinutes: 30 }) });
  assert.deepEqual(r.moodRules, ['1980\u20131989', 'Comedy']);
  assert.deepEqual(r.items.map((i) => i.title), ['Mall Rats Return']);
  assert.ok(r.notes.some((n) => n.includes('Nothing off-mood was added')));
  assert.ok((r.excluded['mood era'] ?? 0) > 0);
  // Switched off, the mood only steers.
  const loose = await programmer.build('ch-1', { write: false, plan: PlanSchema.parse({ mood: "80's comedy films.", lineupHours: 6, moodRules: false }) });
  assert.ok(loose.items.length > 1);
  assert.deepEqual(loose.moodRules, []);
  // A plan's own year range wins over the mood's decade.
  const planYears = await programmer.build('ch-1', { write: false, plan: PlanSchema.parse({ mood: '80s comedy', yearFrom: 1995, yearTo: 2010, lineupHours: 6 }) });
  assert.deepEqual(planYears.moodRules, ['Comedy']);
  assert.ok(planYears.items.every((i) => i.year! >= 1995 && i.year! <= 2010));
});

test('decade spellings and genre words', () => {
  assert.deepEqual(readMood("1980's horror").years, [[1980, 1989]]);
  assert.deepEqual(readMood("'90s").years, [[1990, 1999]]);
  assert.deepEqual(readMood('eighties action').years, [[1980, 1989]]);
  assert.deepEqual(readMood('2010s').years, [[2010, 2019]]);
  assert.deepEqual(readMood('no comedy, westerns').negatedGenres, ['comedy']);
  assert.deepEqual(readMood('cozy Sunday').namedGenres, []);
});

test('intros cover every feature that airs before the next rebuild, and say why the rest have none', async () => {
  const { programmer } = await setup();
  const { IntroMaker } = await import('../src/programmer/intros.js');
  (programmer as any).intros = new IntroMaker(programmer.cfg, programmer.llm, { label: 'none', speak: async () => null });
  // Built 16:00 Bangkok; next rebuild 04:00, so intros cover features up to 07:00.
  const now = Date.parse('2026-12-20T09:00:00Z');
  const plan = PlanSchema.parse({ enabled: true, refresh: 'daily', refreshHour: 4, padMinutes: 30, lineupHours: 48, cooldownDays: 0 });
  const r = await programmer.build('ch-1', { write: false, plan, now });
  assert.equal(r.nextRebuildAt, Date.parse('2026-12-20T21:00:00Z'));
  const note = r.notes.find((n) => n.startsWith('The host will introduce'));
  assert.ok(note, r.notes.join(' / '));
  // A channel not switched on has no scheduled rebuild, so every feature gets one.
  const manual = await programmer.build('ch-1', { write: false, plan: { ...plan, enabled: false }, now });
  assert.equal(manual.nextRebuildAt, null);
  const m = manual.notes.join(' / ');
  assert.match(m, /The host will introduce \d+ of \d+ features/);
  assert.doesNotMatch(m, /after the next rebuild/);
  // The scheduled channel explains which features are left without one.
  assert.match(r.notes.join(' / '), /come after the next rebuild/);
});

test('library reads page in parallel and keep every program in order', async () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ type: 'content', id: `p${i}`, duration: 90 * MIN }));
  const seen: number[] = [];
  const fetchImpl = (async (url: string) => {
    const off = Number(new URL(url).searchParams.get('offset'));
    seen.push(off);
    return new Response(JSON.stringify({ result: many.slice(off, off + 100), total: many.length }));
  }) as typeof fetch;
  const t = new TunarrClient({ url: 'http://t', user: '', password: '' } as any, fetchImpl);
  const got = await t.libraryPrograms('lib');
  assert.deepEqual(got.map((p) => p.id), many.map((p) => p.id));
  assert.deepEqual([...seen].sort((a, b) => a - b), [0, 100, 200]);
});

test('the page never waits on a library read; stale copies refresh in the background', async () => {
  const { programmer, fake, dir } = await setup();
  const { programmerRoutes } = await import('../src/programmer/web.js');
  const routes = programmerRoutes(programmer);
  // Make library reads slow, as on a big library while Tunarr scans.
  let release!: () => void;
  let gate = new Promise<void>((r) => (release = r));
  const realFetch = fake.fetchImpl;
  (programmer.tunarr as any).fetchImpl = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/media-libraries/')) await gate;
    return realFetch(url, init);
  }) as typeof fetch;
  const get = async () => {
    let body = '';
    const res: any = { writeHead() {}, setHeader() {}, end(b: string) { body = b; } };
    await routes({ method: 'GET', url: '/api/programmer', headers: { host: 'x' } } as any, res);
    return JSON.parse(body);
  };
  const first = await get();
  assert.equal(first.catalogLoading, true);
  assert.equal(first.films, 0);
  assert.equal(first.channels.length, 1);
  release();
  await programmer.getCatalog();
  await new Promise((r) => setTimeout(r, 50));
  const second = await get();
  assert.equal(second.catalogLoading, false);
  assert.ok(second.movies > 0);
  // A stale copy is served at once while a fresh read runs.
  gate = new Promise<void>((r) => (release = r));
  (programmer as any).catalog.loadedAt = 0;
  const third = await get();
  assert.equal(third.movies, second.movies);
  assert.equal(third.catalogLoading, true);
  release();
  // A new programmer (a restart) starts from the saved copy without Tunarr.
  const { readdir } = await import('node:fs/promises');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok((await readdir(dir)).includes('programmer-library.json'));
  const again = new Programmer(programmer.cfg, programmer.llm, new TunarrClient(programmer.cfg.tunarr, (async () => { throw new Error('down'); }) as any), new PlanStore(path.join(dir, 'p.json')));
  assert.equal((await again.getCatalog()).films.length, second.films);
});

test('holiday channel plays the current holiday, skips thin ones, and rebuilds when it changes', async () => {
  const { programmer } = await setup();
  const plan = PlanSchema.parse({ enabled: true, holiday: true, holidayMinTitles: 1, lineupHours: 6, padMinutes: 30, refresh: 'manual' });
  await programmer.plans.setPlan('ch-1', plan);
  const dec20 = Date.parse('2026-12-20T03:00:00Z');
  const r = await programmer.build('ch-1', { write: true, now: dec20 });
  assert.equal(r.holiday?.name, 'Christmas');
  assert.deepEqual([...new Set(r.items.map((i) => i.title))], ['Snow Day'], 'only Christmas titles');
  assert.ok(r.excluded['not Christmas']! > 0);
  assert.equal(r.holiday?.next?.name, 'Halloween', 'holidays with no matching titles are skipped');
  assert.equal(programmer.plans.state('ch-1').holiday, 'christmas');
  // Too few Christmas titles for the minimum: on to the next holiday that has enough.
  const strict = PlanSchema.parse({ ...plan, holidayMinTitles: 2 });
  const r2 = await programmer.build('ch-1', { write: false, plan: strict, now: dec20 });
  assert.equal(r2.holiday?.name, 'Halloween');
  assert.ok(r2.holiday!.skipped.some((s) => s.startsWith('Christmas')));
  assert.ok(r2.items.every((i) => ['Hollow Pines', 'The Long Night', 'Basement', 'Unrated Thing'].includes(i.title)), r2.items.map((i) => i.title).join());
  // The day after Christmas the holiday has changed, so the next check rebuilds it.
  const dec26 = Date.parse('2026-12-26T00:10:00+07:00');
  await programmer.tick(dec26);
  assert.deepEqual(programmer.lastTick!.ran, ['Late Night'], JSON.stringify(programmer.lastTick));
  assert.equal(programmer.plans.state('ch-1').lastRunAt, dec26);
  assert.equal(programmer.plans.state('ch-1').holiday, 'halloween');
  // Nothing changed since: no rebuild on the next check.
  await programmer.tick(dec26 + 5 * MIN);
  assert.deepEqual(programmer.lastTick!.ran, []);
});

test('holiday channel resting between holidays uses its mood', async () => {
  const { programmer } = await setup();
  const plan = PlanSchema.parse({ enabled: true, holiday: true, holidayGaps: true, holidayMinTitles: 1, mood: 'comedy', lineupHours: 4 });
  const r = await programmer.build('ch-1', { write: false, plan, now: Date.parse('2026-11-15T03:00:00Z') });
  assert.equal(r.holiday?.name, null);
  assert.ok(r.notes.some((n) => n.includes('No holiday right now')));
  assert.ok(r.items.length > 0);
});

// ---- marathons and up-next lower-thirds -------------------------------------

import { marathonFilms, marathonStarts, layoutAround, MarathonSchema } from '../src/programmer/marathons.js';
import { upNextScript } from '../src/programmer/upnext.js';

test('marathon titles: by collection or title words, in release, title or my order; rating limit applies', () => {
  const films = [
    film({ id: 'a', title: 'Return of the Jedi', year: 1983, tags: ['Star Wars Collection'], rating: 'PG' }),
    film({ id: 'b', title: 'Star Wars', year: 1977, tags: ['Star Wars Collection'], rating: 'PG' }),
    film({ id: 'c', title: 'The Empire Strikes Back', year: 1980, tags: ['star wars collection'], rating: 'PG' }),
    film({ id: 'd', title: 'Rogue One', year: 2016, tags: [], rating: 'PG-13' }),
    film({ id: 'e', title: 'Spaceballs', year: 1987, tags: ['Comedy'], rating: 'PG' }),
  ];
  const m = MarathonSchema.parse({ id: 'sw', name: 'Star Wars', channelId: 'ch-1', collection: 'Star Wars Collection' });
  assert.deepEqual(marathonFilms(m, films).films.map((f) => f.id), ['b', 'c', 'a']);
  assert.deepEqual(marathonFilms({ ...m, order: 'custom', customOrder: ['a', 'b'] }, films).films.map((f) => f.id), ['a', 'b', 'c']);
  assert.deepEqual(marathonFilms({ ...m, skip: ['c'] }, films).films.map((f) => f.id), ['b', 'a']);
  const byWords = { ...m, pick: 'title' as const, titleWords: 'star wars, rogue, jedi' };
  assert.deepEqual(marathonFilms(byWords, films).films.map((f) => f.id), ['b', 'a', 'd']);
  const kids = PlanSchema.parse({ maxRating: 'PG' });
  const r = marathonFilms(byWords, films, kids);
  assert.deepEqual(r.films.map((f) => f.id), ['b', 'a']);
  assert.deepEqual(r.blocked.map((f) => f.id), ['d']);
});

test('marathon start times: weekdays or a one-off date, moved to the next start mark', () => {
  const m = MarathonSchema.parse({ id: 'x', name: 'X', channelId: 'c', days: [0, 6], startTime: '12:10' });
  const from = new Date(2026, 11, 14).getTime(); // Monday
  const starts = marathonStarts(m, from, from + 7 * 86_400_000, 30).map((t) => new Date(t));
  assert.deepEqual(starts.map((d) => [d.getDay(), d.getHours(), d.getMinutes()]), [[6, 12, 30], [0, 12, 30]]);
  assert.deepEqual(marathonStarts(m, from, from + 7 * 86_400_000, 0).map((t) => new Date(t).getMinutes()), [10, 10]);
  const once = { ...m, date: '2026-12-31', startTime: '20:00' };
  assert.deepEqual(marathonStarts(once, from, from + 30 * 86_400_000), [new Date(2026, 11, 31, 20).getTime()]);
  assert.deepEqual(marathonStarts({ ...m, enabled: false }, from, from + 7 * 86_400_000), []);
});

test('regular picks fill around a marathon; only titles that finish in time go before it', () => {
  const H = 3_600_000;
  const slot = (f: Film) => f.durationMs;
  const a = film({ id: 'a', durationMs: 2 * H });
  const b = film({ id: 'b', durationMs: 2 * H });
  const short = film({ id: 's', durationMs: 1 * H });
  const m1 = film({ id: 'm1', durationMs: 2 * H });
  const m2 = film({ id: 'm2', durationMs: 2 * H });
  const mar = { id: 'x', name: 'X', part: 1, of: 2 };
  const placed = layoutAround([a, b], [short], [{ film: m1, start: 3 * H, marathon: mar }, { film: m2, start: 5 * H, marathon: { ...mar, part: 2 } }], 0, 10 * H, slot);
  // a (0-2h), then b doesn't fit before 3h, the spare 1h title does; then the marathon; then b,
  // and the picks go round again to fill the hours.
  assert.deepEqual(placed.map((p) => p.film.id), ['a', 's', 'm1', 'm2', 'b', 'a']);
  assert.equal(placed[2]!.fixedStart, 3 * H);
  // Nothing fits: the gap stays a break.
  const gap = layoutAround([b], [], [{ film: m1, start: 1 * H, marathon: mar }], 0, 4 * H, slot);
  assert.deepEqual(gap.map((p) => [p.film.id, p.fixedStart]), [['m1', 1 * H], ['b', undefined]]);
});

test('a marathon airs in order at its time inside the lineup, and scheduled rebuilds wait for it to end', async () => {
  const { programmer, fake } = await setup();
  const plan = PlanSchema.parse({ enabled: true, mood: 'anything', maxRating: 'R', lineupHours: 24, padMinutes: 30, intros: false, upNext: false });
  await programmer.plans.setPlan('ch-1', plan);
  await programmer.plans.setMarathon({ id: 'night', name: 'Fright Night', channelId: 'ch-1', pick: 'title', titleWords: 'Hollow Pines, The Long Night, Fist Of Fury', days: [6], startTime: '12:00' });
  const now = new Date(2026, 11, 19, 8, 7).getTime(); // Saturday 08:07
  const r = await programmer.build('ch-1', { write: true, now });
  const mar = r.items.filter((i) => i.marathon);
  assert.deepEqual(mar.map((i) => i.title), ['The Long Night', 'Hollow Pines', 'Fist Of Fury Road'], 'release order');
  assert.equal(mar[0]!.start, new Date(2026, 11, 19, 12, 0).getTime(), 'starts at noon');
  assert.equal(mar[1]!.start, mar[0]!.start + 2 * 3_600_000, 'next part on the next mark (101 min -> 2h)');
  assert.deepEqual(mar.map((i) => i.marathon!.part), [1, 2, 3]);
  // Marathon titles don't air twice in the same lineup.
  for (const t of mar) assert.equal(r.items.filter((i) => i.programId === t.programId).length, 1);
  // Everything still starts on a mark, and nothing overlaps.
  const content = r.items.filter((i) => i.kind !== 'intro');
  for (let i = 1; i < content.length; i++) assert.ok(content[i]!.start >= content[i - 1]!.start + content[i - 1]!.minutes * MIN - 1000);
  // The written lineup adds up to the item times.
  const lineup = fake.state.lineups['ch-1']!;
  let t = r.startTime;
  for (const x of lineup) {
    if (x.type === 'content') {
      const it = r.items.find((i) => i.programId === x.id && i.start === t);
      assert.ok(it, `content ${x.id} at ${new Date(t).toISOString()}`);
    }
    t += x.duration;
  }
  // Holds: a rebuild that falls due during the marathon waits until it ends.
  const hold = programmer.plans.state('ch-1').holds!;
  assert.equal(hold[0]![0], mar[0]!.start);
  const during = hold[0]![0] + 3_600_000;
  programmer.plans.state('ch-1').lastRunAt = during - 30 * 3_600_000; // overdue
  await programmer.tick(during);
  assert.deepEqual(programmer.lastTick!.ran, [], 'held during the marathon');
  await programmer.tick(hold[0]![1] + 60_000);
  assert.deepEqual(programmer.lastTick!.ran, ['Late Night'], 'rebuilt once it ended');
});

test('"Up next" lower-thirds sit at the start of each break, intros at the end, features on the mark', async () => {
  const { programmer, fake } = await setup();
  const cfg = programmer.cfg;
  const { IntroMaker } = await import('../src/programmer/intros.js');
  const { UpNextMaker } = await import('../src/programmer/upnext.js');
  let n = 0;
  const ups: any[] = [];
  class FakeIntro extends IntroMaker {
    override async make() {
      return { file: `intro-${n++}.mp4`, seconds: 20 };
    }
    override async prune() {
      return 0;
    }
  }
  class FakeUp extends UpNextMaker {
    override async make(s: any) {
      ups.push(s);
      return { file: `upnext-${n++}.mp4`, seconds: 8 };
    }
    override async prune() {
      return 0;
    }
  }
  const tts = { label: 'none', speak: async () => null };
  (programmer as any).intros = new FakeIntro(cfg, programmer.llm, tts);
  (programmer as any).upNext = new FakeUp(cfg, tts);
  programmer.scanPollMs = 1;
  const base = cfg.tunarr.clipsPath;
  const paths = ['station-ids', 'commercials', 'promos', 'intros'].map((f) => `${base}/${f}`);
  const origFetch = (fake as any).fetchImpl;
  (programmer.tunarr as any).fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const p = new URL(url).pathname.replace(/^\/api/, '');
    if ((init.method ?? 'GET') === 'GET' && p === '/media-sources') {
      const list = (await (await origFetch(url, init)).json()).filter((s: any) => s.id !== 's2');
      list.push({ id: 'clips-src', type: 'local', name: 'AI Host Clips', paths, libraries: paths.map((k, i) => ({ id: `cl${i}`, name: k, mediaType: 'other_videos', externalKey: k })) });
      return new Response(JSON.stringify(list));
    }
    if (p === '/media-sources/clips-src/scan') return new Response('');
    if (p === '/media-sources/clips-src/all/status') return new Response(JSON.stringify({ state: 'not_scanning' }));
    if (p === '/media-libraries/cl3/programs') {
      const result = Array.from({ length: 40 }, (_, i) => [
        { type: 'content', id: `intro-prog-${i}`, duration: 20_000, program: { externalId: `${base}/intros/intro-${i}.mp4` } },
        { type: 'content', id: `up-prog-${i}`, duration: 8_000, program: { externalId: `${base}/intros/upnext-${i}.mp4` } },
      ]).flat();
      return new Response(JSON.stringify({ result, total: result.length }));
    }
    return origFetch(url, init);
  }) as typeof fetch;

  await programmer.plans.setPlan('ch-1', PlanSchema.parse({ enabled: true, mood: 'late night dread', maxRating: 'R', lineupHours: 6, padMinutes: 30 }));
  const now = Date.parse('2026-12-20T15:07:30Z');
  const r = await programmer.build('ch-1', { write: true, now });
  const features = r.items.filter((i) => i.kind === 'movie');
  const upItems = r.items.filter((i) => i.kind === 'upnext');
  assert.equal(upItems.length, features.length - 1, 'every feature but the first: ' + r.notes.join(' / '));
  for (let k = 1; k < features.length; k++) {
    const f = features[k]!;
    const prev = features[k - 1]!;
    assert.equal(new Date(f.start).getMinutes() % 30, 0, 'feature still on the mark');
    const up = upItems[k - 1]!;
    assert.equal(up.start, prev.start + prev.minutes * MIN, 'airs the moment the last feature ends');
    assert.ok(up.title.includes(f.title));
    assert.equal(r.items[r.items.indexOf(f) - 1]!.kind, 'intro', 'the intro still leads straight into the feature');
  }
  // The clip knows what's next, when, what follows, and what just ended.
  assert.equal(ups[0].next.title, features[1]!.title);
  assert.equal(ups[0].start, features[1]!.start);
  assert.equal(ups[0].prevProgramId, features[0]!.programId);
  assert.equal(ups[0].later?.title, features[2]?.title);
  const lineup = fake.state.lineups['ch-1']!;
  const i = lineup.findIndex((x: any) => x.id === 'up-prog-1' || String(x.id).startsWith('up-prog'));
  assert.equal(lineup[i - 1].type, 'content', 'right after the feature');
  assert.equal(lineup[i + 1].type, 'flex', 'then the break');
});

test('up-next wording: marathon parts and the plain kind', () => {
  const station = { ...loadConfig().station, timezone: 'Asia/Bangkok', locale: 'en-US' };
  const now = Date.parse('2026-12-19T05:00:00Z');
  const next = film({ title: 'The Empire Strikes Back', year: 1980, rating: 'PG', durationMs: 124 * MIN, genres: ['Science Fiction'] });
  const s = upNextScript({ next, start: Date.parse('2026-12-19T07:00:00Z'), marathon: { name: 'Star Wars', part: 2, of: 9 }, channelName: 'Saga', channelNumber: 7, later: { title: 'Return of the Jedi', start: Date.parse('2026-12-19T09:30:00Z') } }, station, now);
  assert.equal(s.time, '2:00 PM');
  assert.equal(s.kicker, 'STAR WARS MARATHON \u00b7 PART 2 OF 9');
  assert.match(s.voiceover, /Star Wars marathon rolls on\. Part 2 of 9/);
  assert.match(s.meta, /1980.*PG.*2h 4m/);
  assert.equal(s.later, 'LATER  Return of the Jedi \u00b7 4:30 PM');
  const plain = upNextScript({ next, start: Date.parse('2026-12-19T13:00:00Z'), channelName: 'Saga', channelNumber: 7 }, station, now, () => 0);
  assert.equal(plain.voiceover, 'Up next on Saga: The Empire Strikes Back. Tonight at 8:00 PM.');
  assert.equal(plain.kicker, '');
});
