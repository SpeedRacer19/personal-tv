// Marathons: a run of movies that airs in order at a set time, such as "all
// the Star Wars films, Saturday from noon". The titles come from a Plex or
// Jellyfin collection or label (Kometa's franchise collections fit well), or
// from words in the title. The programmer books them at fixed times inside a
// channel's lineup and fills the hours around them as usual.

import { z } from 'zod';
import type { Film } from './catalog.js';
import { ratingLevel } from './catalog.js';
import type { Plan } from './plans.js';

export const MARATHON_ORDERS = ['release', 'title', 'custom'] as const;

export const MarathonSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean().default(true),
  /** The Tunarr channel it airs on. */
  channelId: z.string().min(1),
  /** How titles are found: a collection or label, or words in the title. */
  pick: z.enum(['collection', 'title']).default('collection'),
  collection: z.string().trim().default(''),
  /** Comma list; a title matching any of them is in. */
  titleWords: z.string().trim().default(''),
  order: z.enum(MARATHON_ORDERS).default('release'),
  /** Film ids in the order to air, for order = custom. Titles not listed go last, by release. */
  customOrder: z.array(z.string()).default([]),
  /** Film ids to leave out even though they match. */
  skip: z.array(z.string()).default([]),
  /** Weekdays it airs on, 0 = Sunday. Ignored when `date` is set. */
  days: z.array(z.number().int().min(0).max(6)).default([6]),
  /** A one-off date, YYYY-MM-DD. Empty = every week on `days`. */
  date: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).default(''),
  /** Local start time, HH:MM. */
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('12:00'),
});

export type Marathon = z.infer<typeof MarathonSchema>;

const norm = (s: string) => s.trim().toLowerCase();

/** The movies a marathon airs, in order, and the ones its channel's rating limit keeps out. */
export function marathonFilms(m: Marathon, films: Film[], plan?: Plan): { films: Film[]; blocked: Film[] } {
  const words = m.titleWords.split(',').map(norm).filter(Boolean);
  const coll = norm(m.collection);
  const skip = new Set(m.skip);
  const matched = films.filter((f) => {
    if (f.kind !== 'movie' || skip.has(f.id)) return false;
    if (m.pick === 'collection') return !!coll && f.tags.some((t) => norm(t) === coll);
    return words.some((w) => norm(f.title).includes(w));
  });
  // Only the rating limit applies: a kids channel never gets an R marathon,
  // but the channel's genre or year rules don't drop part of a franchise.
  const max = plan?.maxRating ? ratingLevel(plan.maxRating) : null;
  const ok = (f: Film) => {
    if (max === null) return true;
    const lvl = ratingLevel(f.rating);
    return lvl === null ? !!plan?.allowUnrated : lvl <= max;
  };
  const byRelease = (a: Film, b: Film) => (a.year ?? 9999) - (b.year ?? 9999) || a.title.localeCompare(b.title, undefined, { numeric: true });
  let sorted: Film[];
  if (m.order === 'title') sorted = [...matched].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  else if (m.order === 'custom') {
    const pos = new Map(m.customOrder.map((id, i) => [id, i]));
    sorted = [...matched].sort((a, b) => (pos.get(a.id) ?? 1e6) - (pos.get(b.id) ?? 1e6) || byRelease(a, b));
  } else sorted = [...matched].sort(byRelease);
  return { films: sorted.filter(ok), blocked: sorted.filter((f) => !ok(f)) };
}

/** Collections and labels that look like franchises: two or more movies, "... Collection" first. */
export function franchiseSuggestions(films: Film[], limit = 60): { name: string; n: number }[] {
  const count = new Map<string, number>();
  for (const f of films) if (f.kind === 'movie') for (const t of new Set(f.tags)) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count.entries()]
    .filter(([name, n]) => n >= 2 && / collection$/i.test(name))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, n]) => ({ name, n }));
}

/**
 * Start times (epoch ms, local time of the process) of a marathon's airings
 * that begin in [from, to). Each start is moved up to the channel's next
 * start mark so the films still start on the marks.
 */
export function marathonStarts(m: Marathon, from: number, to: number, padMinutes = 0): number[] {
  if (!m.enabled) return [];
  const [hh, mm] = m.startTime.split(':').map(Number) as [number, number];
  const out: number[] = [];
  const snap = (t: number) => {
    if (!padMinutes) return t;
    const d = new Date(t);
    const minuteOfDay = d.getHours() * 60 + d.getMinutes();
    const extra = (padMinutes - (minuteOfDay % padMinutes)) % padMinutes;
    return t + extra * 60_000;
  };
  if (m.date) {
    const [y, mo, d] = m.date.split('-').map(Number) as [number, number, number];
    const t = snap(new Date(y, mo - 1, d, hh, mm, 0, 0).getTime());
    if (t >= from && t < to) out.push(t);
    return out;
  }
  const day = new Date(from);
  day.setHours(0, 0, 0, 0);
  for (let i = 0; i < 400; i++) {
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate() + i, hh, mm, 0, 0);
    const t = snap(d.getTime());
    if (t >= to) break;
    if (t >= from && m.days.includes(d.getDay())) out.push(t);
  }
  return out;
}

export type Booking = {
  film: Film;
  start: number;
  marathon: { id: string; name: string; part: number; of: number };
};

/**
 * Fixed bookings for one channel: every film of every airing that overlaps
 * [from, to), each at its own start (one after another from the marathon's
 * start, `slot` long). Films that would start before `from` are left out
 * (they have aired, or are airing); the rest of that airing still runs.
 * Overlapping airings: the later one waits for the earlier to finish.
 */
export function marathonBookings(
  marathons: Marathon[],
  channelId: string,
  films: Film[],
  plan: Plan,
  from: number,
  to: number,
  slot: (f: Film) => number,
): { bookings: Booking[]; windows: [number, number][]; notes: string[] } {
  const airings: { m: Marathon; list: Film[]; start: number }[] = [];
  const notes: string[] = [];
  for (const m of marathons) {
    if (!m.enabled || m.channelId !== channelId) continue;
    const { films: list, blocked } = marathonFilms(m, films, plan);
    if (blocked.length) notes.push(`${m.name} marathon: ${blocked.length} title(s) left out by the channel's rating limit.`);
    if (!list.length) {
      notes.push(`${m.name} marathon: no movies match, so it is skipped.`);
      continue;
    }
    const total = list.reduce((s, f) => s + slot(f), 0);
    // Airings that started up to `total` ago may still be running.
    for (const start of marathonStarts(m, from - total, to, plan.padMinutes)) airings.push({ m, list, start });
  }
  airings.sort((a, b) => a.start - b.start);
  const bookings: Booking[] = [];
  const windows: [number, number][] = [];
  let busyUntil = -Infinity;
  for (const a of airings) {
    let t = Math.max(a.start, busyUntil);
    if (t > a.start) notes.push(`${a.m.name} marathon starts late (${new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}) because another marathon runs until then.`);
    const startedAt = t;
    a.list.forEach((film, i) => {
      if (t >= from) bookings.push({ film, start: t, marathon: { id: a.m.id, name: a.m.name, part: i + 1, of: a.list.length } });
      t += slot(film);
    });
    if (t > from) windows.push([startedAt, t]);
    busyUntil = t;
  }
  return { bookings, windows, notes };
}

export type Placed = { film: Film; fixedStart?: number; marathon?: Booking['marathon'] };

/**
 * Lays the regular picks around the fixed bookings, from `t0` until `end`.
 * Before a booking, only picks that finish in time are used (the first that
 * fits, then any spare title that fits); if nothing fits, the rest of the gap
 * is a break that Tunarr fills with filler. When the picks run out they are
 * used again from the top, as Tunarr loops a short lineup.
 */
export function layoutAround(picks: Film[], spare: Film[], bookings: Booking[], t0: number, end: number, slot: (f: Film) => number): Placed[] {
  const out: Placed[] = [];
  const queue = [...picks];
  const spares = [...spare];
  const booked = [...bookings].sort((a, b) => a.start - b.start);
  let t = t0;
  let b = 0;
  for (let guard = 0; guard < 10_000; guard++) {
    const next = booked[b];
    if (next && t >= next.start) {
      out.push({ film: next.film, fixedStart: next.start, marathon: next.marathon });
      t = Math.max(t, next.start) + slot(next.film);
      b++;
      continue;
    }
    if (t >= end && !next) break;
    const room = next ? next.start - t : Infinity;
    const take = (from: Film[]) => {
      const i = from.findIndex((f) => slot(f) <= room);
      return i < 0 ? null : from.splice(i, 1)[0]!;
    };
    let f = take(queue) ?? take(spares);
    if (!f && !queue.length && picks.length) {
      // Out of picks: go round them again, as Tunarr would loop a short lineup.
      queue.push(...picks);
      f = take(queue);
    }
    if (f) {
      out.push({ film: f });
      t += slot(f);
    } else if (next) {
      t = next.start; // a break up to the marathon
    } else break;
  }
  return out;
}
