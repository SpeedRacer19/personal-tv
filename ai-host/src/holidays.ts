// The holiday calendar: which holiday a "Holiday" channel is playing now and
// which comes next, plus the day-of greeting for station IDs and intros.
// Which holidays are on follows the countries and religions picked on the page
// (holiday-list.ts tags each one), and any holiday can be switched by hand.
//
// By default a holiday channel never has a gap: as soon as one holiday ends it
// starts playing the next one (Halloween ends, Veterans Day begins, then
// Thanksgiving, Christmas...). A channel can instead use lead-in windows (say
// Christmas from December 1) and its own mood between them.
//
// Dates are worked out in local time (TZ), so "Christmas" means Christmas where
// the station is. Movable holidays use rules: nth weekday (Thanksgiving), Easter
// offsets, moon phases (Loy Krathong, Lunar New Year; approximate to a day), or
// a plain list of dates. The list lives in holidays.json beside the clips and
// is edited from the web page.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const DAY = 86_400_000;
const list = z.array(z.string().trim().min(1)).default([]);

export const RuleSchema = z.discriminatedUnion('type', [
  /** Same date every year. */
  z.object({ type: z.literal('fixed'), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(31) }),
  /** nth weekday of a month (n = -1 for the last), e.g. Thanksgiving = 4th Thursday of November. */
  z.object({
    type: z.literal('nth'),
    month: z.number().int().min(1).max(12),
    weekday: z.number().int().min(0).max(6),
    n: z.number().int().min(-1).max(5).refine((n) => n !== 0),
  }),
  /** A weekday on or before a date, e.g. Victoria Day = the Monday on or before May 24. */
  z.object({
    type: z.literal('onOrBefore'),
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
    weekday: z.number().int().min(0).max(6),
  }),
  /** Days from Easter Sunday (0 = Easter, -2 = Good Friday), Western or Orthodox. */
  z.object({
    type: z.literal('easter'),
    offset: z.number().int().min(-60).max(60).default(0),
    calendar: z.enum(['western', 'orthodox']).default('western'),
  }),
  /**
   * A new or full moon: the first on or after a date (MM-DD), the last on or
   * before it, or the one nearest it. Accurate to about a day.
   */
  z.object({
    type: z.literal('moon'),
    phase: z.enum(['new', 'full']),
    from: z.string().regex(/^\d\d-\d\d$/),
    mode: z.enum(['after', 'before', 'nearest']).default('after'),
  }),
  /** A date in the Hebrew calendar (month 1 = Nisan ... 7 = Tishrei ... 12 = Adar, Adar II in leap years). */
  z.object({ type: z.literal('hebrew'), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(30) }),
  /**
   * A date in the Islamic calendar (month 9 = Ramadan, 10 = Shawwal, 12 = Dhu al-Hijjah),
   * by the arithmetic calendar: within a day or two of the local moon sighting.
   */
  z.object({ type: z.literal('hijri'), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(30) }),
  /** Exact dates (YYYY-MM-DD), for anything else. */
  z.object({ type: z.literal('dates'), dates: z.array(z.string().regex(/^\d{4}-\d\d-\d\d$/)).min(1) }),
]);
export type Rule = z.infer<typeof RuleSchema>;

export const HolidaySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(60),
  /** On or off whatever the country and religion picks; unset = follows them. */
  enabled: z.boolean().optional(),
  rule: RuleSchema,
  /** Countries that keep it (ISO codes, "*" = everywhere). */
  countries: list,
  /** Religions or traditions that keep it. */
  faiths: list,
  /** Days to move the computed date, e.g. +1 when your community observes a day later. */
  shift: z.number().int().min(-30).max(30).default(0),
  /** How many days the holiday itself lasts (Songkran = 3). */
  days: z.number().int().min(1).max(31).default(1),
  /** Lead-in days, used only by channels that rest between holidays. */
  leadDays: z.number().int().min(0).max(60).default(3),
  /** Said by the host on the day itself, e.g. "Happy Veterans Day". */
  greeting: z.string().max(80).default(''),
  /** What the programmer and the AI aim for. */
  mood: z.string().max(400).default(''),
  /** Plex/Jellyfin labels or collections (Kometa) that mark a title for this holiday. */
  labels: list,
  /** Genres that fit (strong signal). */
  genres: list,
  /** Words or phrases looked for in titles (strong) and summaries (weaker). */
  keywords: list,
});
export type Holiday = z.infer<typeof HolidaySchema>;
/** A holiday as the rest of the app sees it: `enabled` worked out from the picks. */
export type ActiveHoliday = Holiday & { enabled: boolean; why: string };

import { COUNTRIES, FAITHS, HOLIDAY_INPUTS } from './holiday-list.js';
export { COUNTRIES, FAITHS };

/** The built-in list (holiday-list.ts), tagged by country and religion. */
export const DEFAULT_HOLIDAYS: Holiday[] = HOLIDAY_INPUTS.map((x) => HolidaySchema.parse(x));

// ---- dates ----

/** Local midnight of y-m-d. */
const local = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();

/** Western Easter Sunday (anonymous Gregorian algorithm). */
export function easter(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const hh = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - hh - k) % 7;
  const m = Math.floor((a + 11 * hh + 22 * l) / 451);
  const month = Math.floor((hh + l - 7 * m + 114) / 31);
  const day = ((hh + l - 7 * m + 114) % 31) + 1;
  return local(year, month, day);
}

/** Orthodox Easter Sunday (Julian computus, as a Gregorian date). */
export function orthodoxEaster(year: number): number {
  const a = year % 4;
  const b = year % 7;
  const c = year % 19;
  const d = (19 * c + 15) % 30;
  const e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31);
  const day = ((d + e + 114) % 31) + 1;
  // Julian to Gregorian: 13 days in 1900-2099.
  const gap = Math.floor(year / 100) - Math.floor(year / 400) - 2;
  return local(year, month, day + gap);
}

// ---- Hebrew calendar (after Reingold & Dershowitz, Calendrical Calculations) ----

/** Days since 1 January of year 1 (proleptic Gregorian) for 1970-01-01. */
const RD_UNIX = 719163;
const HEBREW_EPOCH = -1373427; // R.D. of 1 Tishrei AM 1
const hebrewLeap = (y: number) => (7 * y + 1) % 19 < 7;
function hebrewElapsed(y: number): number {
  const months = Math.floor((235 * y - 234) / 19);
  const parts = 12084 + 13753 * months;
  const day = 29 * months + Math.floor(parts / 25920);
  return (3 * (day + 1)) % 7 < 3 ? day + 1 : day;
}
function hebrewDelay(y: number): number {
  const ny0 = hebrewElapsed(y - 1);
  const ny1 = hebrewElapsed(y);
  const ny2 = hebrewElapsed(y + 1);
  return ny2 - ny1 === 356 ? 2 : ny1 - ny0 === 382 ? 1 : 0;
}
const hebrewNewYear = (y: number) => HEBREW_EPOCH + hebrewElapsed(y) + hebrewDelay(y);
function hebrewMonthDays(m: number, y: number): number {
  const len = hebrewNewYear(y + 1) - hebrewNewYear(y);
  if ([2, 4, 6, 10, 13].includes(m)) return 29;
  if (m === 12 && !hebrewLeap(y)) return 29;
  if (m === 8 && len % 10 !== 5) return 29; // short Cheshvan
  if (m === 9 && len % 10 === 3) return 29; // short Kislev
  return 30;
}
/** R.D. of a Hebrew date; month 1 = Nisan, 7 = Tishrei, 13 = Adar II. */
function rdFromHebrew(y: number, m: number, d: number): number {
  let rd = hebrewNewYear(y) + d - 1;
  const last = hebrewLeap(y) ? 13 : 12;
  if (m < 7) {
    for (let mm = 7; mm <= last; mm++) rd += hebrewMonthDays(mm, y);
    for (let mm = 1; mm < m; mm++) rd += hebrewMonthDays(mm, y);
  } else {
    for (let mm = 7; mm < m; mm++) rd += hebrewMonthDays(mm, y);
  }
  return rd;
}

// ---- Islamic arithmetic calendar ----

const ISLAMIC_EPOCH = 227015; // R.D. of 1 Muharram AH 1 (civil)
const rdFromHijri = (y: number, m: number, d: number) =>
  d + 29 * (m - 1) + Math.floor((6 * m - 1) / 11) + (y - 1) * 354 + Math.floor((3 + 11 * y) / 30) + ISLAMIC_EPOCH - 1;

/** Local midnight of the Gregorian day a R.D. number names. */
function localFromRd(rd: number): number {
  const u = new Date((rd - RD_UNIX) * DAY);
  return local(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate());
}

// Mean new moon 2000-01-06 18:14 UTC and the mean synodic month, corrected by
// the main periodic terms (good to a few hours, so the local date is right
// almost always; fine for a holiday that starts days earlier anyway).
const SYNODIC = 29.530588861;
function moonPhaseTime(k: number, phase: 'new' | 'full'): number {
  const kk = phase === 'full' ? k + 0.5 : k;
  const T = kk / 1236.85;
  let jde = 2451550.09766 + SYNODIC * kk + 0.00015437 * T * T;
  const rad = Math.PI / 180;
  const M = (2.5534 + 29.1053567 * kk) * rad; // sun's mean anomaly
  const Mp = (201.5643 + 385.81693528 * kk) * rad; // moon's mean anomaly
  const F = (160.7108 + 390.67050284 * kk) * rad; // moon's argument of latitude
  if (phase === 'new') {
    jde += -0.4072 * Math.sin(Mp) + 0.17241 * Math.sin(M) + 0.01608 * Math.sin(2 * Mp) + 0.01039 * Math.sin(2 * F) + 0.00739 * Math.sin(Mp - M) - 0.00514 * Math.sin(Mp + M);
  } else {
    jde += -0.40614 * Math.sin(Mp) + 0.17302 * Math.sin(M) + 0.01614 * Math.sin(2 * Mp) + 0.01043 * Math.sin(2 * F) + 0.00734 * Math.sin(Mp - M) - 0.00515 * Math.sin(Mp + M);
  }
  return (jde - 2440587.5) * DAY; // JD to epoch ms (TT≈UTC here)
}

/** Local midnight of the first new/full moon falling on or after local midnight `from`. */
export function moonOnOrAfter(from: number, phase: 'new' | 'full'): number {
  let k = Math.floor((from - Date.UTC(2000, 0, 6, 18, 14)) / (SYNODIC * DAY)) - 1;
  for (;; k++) {
    const t = moonPhaseTime(k, phase);
    const d = new Date(t);
    const day = local(d.getFullYear(), d.getMonth() + 1, d.getDate());
    if (day >= from) return day;
  }
}

/** Local midnight of each (first) day of the holiday in `year`, in order (usually one). */
export function daysIn(rule: Rule, year: number): number[] {
  switch (rule.type) {
    case 'fixed':
      return [local(year, rule.month, rule.day)];
    case 'nth': {
      if (rule.n > 0) {
        const first = new Date(year, rule.month - 1, 1).getDay();
        const day = 1 + ((rule.weekday - first + 7) % 7) + (rule.n - 1) * 7;
        return new Date(year, rule.month - 1, day).getMonth() === rule.month - 1 ? [local(year, rule.month, day)] : [];
      }
      const lastDate = new Date(year, rule.month, 0).getDate();
      const lastDow = new Date(year, rule.month - 1, lastDate).getDay();
      return [local(year, rule.month, lastDate - ((lastDow - rule.weekday + 7) % 7))];
    }
    case 'onOrBefore': {
      const dow = new Date(year, rule.month - 1, rule.day).getDay();
      return [local(year, rule.month, rule.day - ((dow - rule.weekday + 7) % 7))];
    }
    case 'easter': {
      const e = new Date(rule.calendar === 'orthodox' ? orthodoxEaster(year) : easter(year));
      return [local(year, e.getMonth() + 1, e.getDate() + rule.offset)];
    }
    case 'moon': {
      const [m, d] = rule.from.split('-').map(Number) as [number, number];
      const from = local(year, m, d);
      const after = moonOnOrAfter(from, rule.phase);
      if (rule.mode === 'after') return [after];
      // The last one on or before `from`.
      let before = after;
      if (after !== from) {
        before = moonOnOrAfter(from - 31 * DAY, rule.phase);
        const later = moonOnOrAfter(before + DAY, rule.phase);
        if (later < from) before = later;
      }
      if (rule.mode === 'before') return [before];
      return [from - before < after - from ? before : after];
    }
    case 'hebrew': {
      // A Hebrew year runs Tishrei (autumn) to Elul, so try the two that overlap this year.
      const out: number[] = [];
      for (const hy of [year + 3760, year + 3761]) {
        const month = rule.month === 12 && hebrewLeap(hy) ? 13 : rule.month;
        const t = localFromRd(rdFromHebrew(hy, month, Math.min(rule.day, hebrewMonthDays(month, hy))));
        if (new Date(t).getFullYear() === year) out.push(t);
      }
      return out.sort((a, b) => a - b);
    }
    case 'hijri': {
      // A Hijri year is 354/355 days, so a date can fall twice in one Gregorian year.
      const out: number[] = [];
      const guess = Math.floor(((year - 622) * 33) / 32);
      for (let hy = guess - 1; hy <= guess + 2; hy++) {
        const t = localFromRd(rdFromHijri(hy, rule.month, rule.day));
        if (new Date(t).getFullYear() === year) out.push(t);
      }
      return out.sort((a, b) => a - b);
    }
    case 'dates':
      return rule.dates
        .filter((s) => s.startsWith(`${year}-`))
        .map((s) => {
          const [y, m, d] = s.split('-').map(Number) as [number, number, number];
          return local(y, m, d);
        })
        .sort((a, b) => a - b);
  }
}

/** The first day of the holiday in `year`, or null if it has none that year. */
export function dayIn(rule: Rule, year: number): number | null {
  return daysIn(rule, year)[0] ?? null;
}

export type Occurrence = {
  holiday: Holiday;
  /** Local midnight of the first day. */
  day: number;
  /** Local midnight after the last day. */
  end: number;
  /** Local midnight that starts the lead-in. */
  leadStart: number;
};

/** The holiday's occurrences that start in `year` (after its shift). */
function occurrences(holiday: Holiday, year: number): Occurrence[] {
  return daysIn(holiday.rule, year).map((first) => {
    const d = new Date(first);
    const at = (days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + holiday.shift + days).getTime();
    return { holiday, day: at(0), end: at(holiday.days), leadStart: at(-holiday.leadDays) };
  });
}

/** A holiday's next occurrence ending after `now`, switched on or not. */
export function nextOccurrence(hol: Holiday, now: number): Occurrence | null {
  const y = new Date(now).getFullYear();
  return [y - 1, y, y + 1, y + 2].flatMap((year) => occurrences(hol, year)).find((x) => x.end > now) ?? null;
}

/** Occurrences of the enabled holidays ending after `now`, soonest end first. */
export function upcoming(holidays: Holiday[], now: number, count = 6): Occurrence[] {
  const y = new Date(now).getFullYear();
  const out: Occurrence[] = [];
  for (const hol of holidays) {
    if (hol.enabled === false) continue;
    const o = nextOccurrence(hol, now);
    if (o) out.push(o);
  }
  return out.sort((a, b) => a.end - b.end || a.day - b.day).slice(0, count);
}

export type HolidayNow = {
  /** What a holiday channel plays now (null only with gaps on, between lead-ins). */
  current: Occurrence | null;
  /** Since when it has been playing: the end of the holiday before it, or its lead-in. */
  since: number | null;
  /** What comes after the current one. */
  next: Occurrence | null;
  /** Holidays whose actual day(s) are today, for greetings. */
  today: Occurrence[];
};

/**
 * What a holiday channel plays at `now`. Without gaps (the default) it is the
 * next holiday to finish: each runs from the end of the one before it. With
 * gaps, only inside its lead-in window. `skip` drops holidays a channel can't
 * fill (too few matching titles), so it moves on to the one after.
 */
export function holidayAt(holidays: Holiday[], now: number, opts: { gaps?: boolean; skip?: Set<string> } = {}): HolidayNow {
  const all = upcoming(holidays, now, Infinity);
  const usable = all.filter((o) => !opts.skip?.has(o.holiday.id));
  const today = all.filter((o) => o.day <= now && now < o.end);
  let current: Occurrence | null = null;
  let since: number | null = null;
  if (opts.gaps) {
    current = usable.find((o) => o.leadStart <= now && now < o.end) ?? null;
    since = current?.leadStart ?? null;
  } else {
    current = usable[0] ?? null;
    if (current) {
      // When the enabled holiday before it ended.
      const y = new Date(now).getFullYear();
      for (const hol of holidays) {
        if (hol.enabled === false || opts.skip?.has(hol.id)) continue;
        for (const o of [y - 1, y].flatMap((year) => occurrences(hol, year))) {
          if (o.end <= now && (since === null || o.end > since)) since = o.end;
        }
      }
    }
  }
  const next = current ? usable.find((o) => o !== current && o.end > current!.end) ?? null : usable[0] ?? null;
  return { current, since, next, today };
}

// ---- matching titles ----

type Titled = { title: string; summary: string; genres: string[]; tags: string[] };

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019]/g, "'");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phrase = (w: string) => new RegExp(`(^|[^a-z0-9])${escape(norm(w))}($|[^a-z0-9])`);
const labelKey = (s: string) => norm(s).replace(/[^a-z0-9]/g, '');

/** How strongly a title belongs to a holiday: 0 = not at all. */
export function holidayScore(f: Titled, hol: Holiday): number {
  let score = 0;
  const tags = new Set(f.tags.map(labelKey));
  if (hol.labels.some((l) => tags.has(labelKey(l)))) score += 10;
  const genres = new Set(f.genres.map((g) => norm(g)));
  if (hol.genres.some((g) => genres.has(norm(g)))) score += 3;
  const title = norm(f.title);
  const summary = norm(f.summary || '');
  let inTitle = 0;
  let inSummary = 0;
  for (const k of hol.keywords) {
    const re = phrase(k);
    if (re.test(title)) inTitle++;
    else if (re.test(summary)) inSummary++;
  }
  score += Math.min(inTitle, 2) * 6 + Math.min(inSummary, 3) * 2;
  return score;
}

// ---- storage ----

export const PicksSchema = z.object({
  /** Country codes from COUNTRIES. */
  countries: z.array(z.string()).default(['US']),
  /** Religions or traditions from FAITHS. */
  faiths: z.array(z.string()).default(['christian']),
});
export type Picks = z.infer<typeof PicksSchema>;

const FileSchema = z.object({ picks: PicksSchema.optional(), holidays: z.array(z.unknown()).default([]) });

/** Whether a holiday is on for these picks, and why (for the page). */
export function activeFor(hol: Holiday, picks: Picks): { enabled: boolean; why: string } {
  if (hol.enabled !== undefined) return { enabled: hol.enabled, why: hol.enabled ? 'switched on by you' : 'switched off by you' };
  if (hol.countries.includes('*')) return { enabled: true, why: 'everywhere' };
  const c = hol.countries.find((x) => picks.countries.includes(x));
  if (c) return { enabled: true, why: COUNTRIES[c] ?? c };
  const f = hol.faiths.find((x) => picks.faiths.includes(x));
  if (f) return { enabled: true, why: FAITHS[f] ?? f };
  return { enabled: false, why: '' };
}

/**
 * holidays.json beside the clips: the countries and religions picked, and the
 * user's edits. Holidays not in the file come from the built-in list, so new
 * built-ins appear after an upgrade; an edited built-in keeps the user's
 * version. Which holidays are on follows the picks unless a holiday was
 * switched on or off by hand.
 */
export class HolidayStore {
  private savedList: Holiday[] = [];
  picks: Picks = PicksSchema.parse({});
  constructor(readonly file: string) {}

  async load(): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      return; // First run.
    }
    const parsed = FileSchema.safeParse(raw);
    if (!parsed.success) {
      console.warn(`[holidays] ${this.file} is not valid, using the built-in list: ${parsed.error.issues[0]?.message}`);
      return;
    }
    if (parsed.data.picks) this.picks = parsed.data.picks;
    this.savedList = [];
    for (const item of parsed.data.holidays) {
      const base = DEFAULT_HOLIDAYS.find((d) => d.id === (item as { id?: string })?.id);
      // Files from before countries/religions: fill the new fields from the built-in,
      // and drop the old always-written enabled: true so the picks decide.
      const merged = base ? { countries: base.countries, faiths: base.faiths, ...(item as object) } : item;
      if (!parsed.data.picks && (merged as { enabled?: boolean }).enabled === true) delete (merged as { enabled?: boolean }).enabled;
      const h = HolidaySchema.safeParse(merged);
      if (h.success) this.savedList.push(h.data);
      else console.warn(`[holidays] skipping a saved holiday: ${h.error.issues[0]?.message}`);
    }
  }

  /** Every holiday, built-in and custom, with `enabled` worked out from the picks. */
  all(): ActiveHoliday[] {
    const mine = new Map(this.savedList.map((x) => [x.id, x]));
    const builtIn = DEFAULT_HOLIDAYS.map((d) => mine.get(d.id) ?? d);
    const custom = this.savedList.filter((x) => !DEFAULT_HOLIDAYS.some((d) => d.id === x.id));
    return [...builtIn, ...custom].map((hol) => ({ ...hol, ...activeFor(hol, this.picks) }));
  }

  isBuiltIn(id: string): boolean {
    return DEFAULT_HOLIDAYS.some((d) => d.id === id);
  }

  isEdited(id: string): boolean {
    return this.savedList.some((x) => x.id === id);
  }

  /** The user's saved version of a holiday, if any. */
  saved(id: string): Holiday | undefined {
    return this.savedList.find((x) => x.id === id);
  }

  async setPicks(input: unknown): Promise<Picks> {
    const picks = PicksSchema.parse(input);
    this.picks = {
      countries: picks.countries.filter((c) => c in COUNTRIES),
      faiths: picks.faiths.filter((f) => f in FAITHS),
    };
    await this.save();
    return this.picks;
  }

  async put(input: unknown): Promise<Holiday> {
    const hol = HolidaySchema.parse(input);
    this.savedList = [...this.savedList.filter((x) => x.id !== hol.id), hol];
    await this.save();
    return hol;
  }

  /** Deletes a custom holiday, or puts a built-in back to its default. */
  async remove(id: string): Promise<void> {
    this.savedList = this.savedList.filter((x) => x.id !== id);
    await this.save();
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ picks: this.picks, holidays: this.savedList }, null, 2));
    await rename(tmp, this.file);
  }
}
