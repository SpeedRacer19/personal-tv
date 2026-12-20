// The holiday calendar, title matching, holiday channels and greetings.
process.env.TZ = 'Asia/Bangkok';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_HOLIDAYS, HolidayStore, dayIn, easter, holidayAt, holidayScore, type Holiday } from '../src/holidays.js';
import { templateVoiceover } from '../src/programmer/intros.js';
import { templates } from '../src/scripts.js';
import { loadConfig } from '../src/config.js';
import { Station } from '../src/station.js';
import type { TunarrClient } from '../src/tunarr.js';

const ymd = (t: number | null) => (t === null ? null : new Date(t).toLocaleDateString('en-CA'));
const by = (id: string) => DEFAULT_HOLIDAYS.find((h) => h.id === id)!;
const at = (s: string) => new Date(s).getTime();

test('movable holidays land on the right dates', () => {
  assert.equal(ymd(dayIn(by('thanksgiving').rule, 2026)), '2026-11-26');
  assert.equal(ymd(dayIn(by('thanksgiving').rule, 2027)), '2027-11-25');
  assert.equal(ymd(dayIn(by('memorial-day').rule, 2027)), '2027-05-31');
  assert.equal(ymd(dayIn(by('labor-day').rule, 2027)), '2027-09-06');
  assert.equal(ymd(dayIn(by('mlk-day').rule, 2027)), '2027-01-18');
  assert.equal(ymd(easter(2027)), '2027-03-28');
  assert.equal(ymd(easter(2028)), '2028-04-16');
  assert.equal(ymd(dayIn({ type: 'easter', offset: -2 }, 2027)), '2027-03-26');
  // Moon rules: Loy Krathong and Lunar New Year (published dates).
  assert.equal(ymd(dayIn(by('loy-krathong').rule, 2025)), '2025-11-05');
  assert.equal(ymd(dayIn(by('loy-krathong').rule, 2026)), '2026-11-24');
  assert.equal(ymd(dayIn(by('lunar-new-year').rule, 2027)), '2027-02-06');
  assert.equal(ymd(dayIn(by('lunar-new-year').rule, 2028)), '2028-01-26');
  assert.equal(ymd(dayIn({ type: 'dates', dates: ['2027-12-05'] }, 2027)), '2027-12-05');
  assert.equal(dayIn({ type: 'dates', dates: ['2027-12-05'] }, 2028), null);
});

test('without gaps each holiday runs until the next begins; with gaps only in lead-ins', () => {
  const r = holidayAt(DEFAULT_HOLIDAYS, at('2026-12-26T10:00'));
  assert.equal(r.current?.holiday.id, 'new-year');
  assert.equal(ymd(r.since), '2026-12-26');
  assert.equal(r.next?.holiday.id, 'mlk-day');
  assert.equal(holidayAt(DEFAULT_HOLIDAYS, at('2026-11-01T00:30')).current?.holiday.id, 'veterans-day');
  assert.equal(holidayAt(DEFAULT_HOLIDAYS, at('2026-11-01T00:30'), { gaps: true }).current, null);
  assert.equal(holidayAt(DEFAULT_HOLIDAYS, at('2026-12-01T09:00'), { gaps: true }).current?.holiday.id, 'christmas');
  const day = holidayAt(DEFAULT_HOLIDAYS, at('2026-12-25T20:00'));
  assert.deepEqual(day.today.map((o) => o.holiday.id), ['christmas']);
  // Skipping moves on to the one after.
  assert.equal(holidayAt(DEFAULT_HOLIDAYS, at('2026-12-20'), { skip: new Set(['christmas']) }).current?.holiday.id, 'new-year');
  // Switched-off holidays never play.
  const off = DEFAULT_HOLIDAYS.map((h) => (h.id === 'christmas' ? { ...h, enabled: false } : h));
  assert.equal(holidayAt(off, at('2026-12-20')).current?.holiday.id, 'new-year');
});

test('titles match holidays by labels, genres and words, not by accident', () => {
  const xmas = by('christmas');
  const t = (o: Partial<{ title: string; summary: string; genres: string[]; tags: string[] }>) => ({ title: '', summary: '', genres: [], tags: [], ...o });
  assert.ok(holidayScore(t({ title: 'Die Hard', tags: ['christmas'] }), xmas) >= 10);
  assert.ok(holidayScore(t({ title: 'A Christmas Story' }), xmas) > 0);
  assert.ok(holidayScore(t({ summary: 'Santa loses his sleigh.' }), xmas) > 0);
  assert.equal(holidayScore(t({ title: 'Roman Holiday', summary: 'A princess in Rome.' }), xmas), 0);
  assert.equal(holidayScore(t({ title: 'Elfquest' }), xmas), 0, 'whole words only');
  assert.ok(holidayScore(t({ title: 'Saving Private Ryan', genres: ['War'] }), by('veterans-day')) > 0);
});

test('holiday list: edits stick, built-ins can be reset, custom ones added', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hol-'));
  const store = new HolidayStore(path.join(dir, 'holidays.json'));
  await store.load();
  assert.equal(store.all().length, DEFAULT_HOLIDAYS.length);
  await store.put({ ...by('songkran'), enabled: true });
  await store.put({ id: 'thai-fathers-day', name: "Father's Day (Thailand)", rule: { type: 'fixed', month: 12, day: 5 } });
  const again = new HolidayStore(path.join(dir, 'holidays.json'));
  await again.load();
  assert.equal(again.all().find((h) => h.id === 'songkran')!.enabled, true);
  assert.ok(again.all().some((h) => h.id === 'thai-fathers-day'));
  await again.remove('songkran');
  assert.equal(again.all().find((h) => h.id === 'songkran')!.enabled, false);
  await assert.rejects(again.put({ id: 'bad', name: 'x', rule: { type: 'nth', month: 13, weekday: 1, n: 1 } }));
});

test('the host greets viewers on the day itself, not in the run-up', () => {
  const film = { kind: 'movie', id: 'm', title: 'Snow Day', year: 1999, rating: 'G', durationMs: 85 * 60_000, genres: [], tags: [], summary: '', libraryId: 'l', directors: [], actors: [], studios: [] } as any;
  const base = { film, start: 0, channelName: 'Holidays', channelNumber: 7 };
  const on = templateVoiceover({ ...base, holiday: { name: 'Christmas', greeting: 'Merry Christmas', onTheDay: true } }, 'Tonight at 8', 'Jaeger Picture Show');
  assert.ok(on.startsWith('Merry Christmas from Jaeger Picture Show!'), on);
  const before = templateVoiceover({ ...base, holiday: { name: 'Christmas', greeting: 'Merry Christmas', onTheDay: false } }, 'Tonight at 8', 'Jaeger Picture Show');
  assert.ok(!before.includes('Merry Christmas'));
  const cfg = loadConfig();
  const id = templates.stationId(cfg, [], Math.random, 'Happy Veterans Day');
  assert.equal(id.tag, 'HAPPY VETERANS DAY');
  assert.ok(id.voiceover.startsWith('Happy Veterans Day'));
});

test('on a holiday the station makes a few greeting IDs that expire when it ends', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hol-st-'));
  const cfg = loadConfig();
  cfg.clips.dir = dir;
  cfg.tunarr.sync = false;
  const station = new Station(cfg, { label: 'x', write: async () => null }, { label: 'none', speak: async () => null }, {} as TunarrClient);
  await station.store.load();
  const store = new HolidayStore(path.join(dir, 'holidays.json'));
  station.holidays = store;
  const result = { made: [], failures: [] } as any;
  const xmas = await station.plan(at('2026-12-25T09:00'), result);
  const greet = xmas.filter((j: any) => j.kind === 'station-id' && j.holiday);
  assert.equal(greet.length, cfg.clips.holidayStationIds);
  assert.equal(ymd((greet[0] as any).holiday.end), '2026-12-26');
  const plain = await station.plan(at('2026-12-20T09:00'), result);
  assert.equal(plain.filter((j: any) => j.holiday).length, 0);
});
