import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAirTime, promoCandidates } from '../src/promos.js';
import type { GuideChannel } from '../src/tunarr.js';

const TZ = 'Asia/Bangkok';
// 2026-12-20 10:00 Bangkok
const now = Date.parse('2026-12-20T03:00:00Z');
const H = 3_600_000;

test('describeAirTime uses the station time zone', () => {
  assert.equal(describeAirTime(now + 3 * H, now, TZ), 'Today at 1:00 PM');
  assert.equal(describeAirTime(now + 10 * H, now, TZ), 'Tonight at 8:00 PM');
  assert.equal(describeAirTime(now + 24 * H, now, TZ), 'Tomorrow at 10:00 AM');
  assert.equal(describeAirTime(now + 72 * H, now, TZ), 'Wednesday at 10:00 AM');
});

const ep = (title: string, start: number, mins = 30) => ({
  type: 'content', start, stop: start + mins * 60_000,
  program: { type: 'episode', title: 'Ep', show: { title } },
});

test('promoCandidates keeps future episodes/movies in the window, one per title, round-robin', () => {
  const channels: GuideChannel[] = [
    { id: 'a', name: 'Sitcoms', number: 3, programs: [ep('Seinfeld', now + 0.5 * H), ep('Frasier', now + 2 * H), ep('Frasier', now + 2.5 * H), ep('Cheers', now + 3 * H)] },
    { id: 'b', name: 'Movies', number: 5, programs: [
      { type: 'content', start: now + 2 * H, stop: now + 4 * H, program: { type: 'movie', title: 'Heat', summary: 'Cops and robbers.' } },
      { type: 'flex', start: now + 4 * H, stop: now + 4.2 * H, title: 'Flex' },
      { type: 'content', start: now + 4.2 * H, stop: now + 4.3 * H, program: { type: 'other_video', title: 'Station ID' } },
    ] },
  ];
  const c = promoCandidates(channels, { now, minLeadMs: H, maxLeadMs: 6 * H, timeZone: TZ, locale: 'en-US' });
  assert.deepEqual(c.map((x) => x.title), ['Frasier', 'Heat', 'Cheers']);
  assert.equal(c[1]!.summary, 'Cops and robbers.');
  assert.equal(c[0]!.channelNumber, 3);
});

test('promoCandidates can be limited to some channels', () => {
  const channels: GuideChannel[] = [
    { id: 'a', name: 'A', number: 1, programs: [ep('X', now + 2 * H)] },
    { id: 'b', name: 'B', number: 2, programs: [ep('Y', now + 2 * H)] },
  ];
  const c = promoCandidates(channels, { now, minLeadMs: H, maxLeadMs: 6 * H, timeZone: TZ, locale: 'en-US', onlyChannels: [2] });
  assert.deepEqual(c.map((x) => x.title), ['Y']);
});
