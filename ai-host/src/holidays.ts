// The holiday calendar: which holiday a "Holiday" channel is playing now and
// which comes next, plus the day-of greeting for station IDs and intros.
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
  /** Days from Western Easter Sunday (0 = Easter, -2 = Good Friday). */
  z.object({ type: z.literal('easter'), offset: z.number().int().min(-60).max(60).default(0) }),
  /** The first new or full moon on or after a date (MM-DD). Accurate to about a day. */
  z.object({ type: z.literal('moon'), phase: z.enum(['new', 'full']), from: z.string().regex(/^\d\d-\d\d$/) }),
  /** Exact dates (YYYY-MM-DD), for anything else. */
  z.object({ type: z.literal('dates'), dates: z.array(z.string().regex(/^\d{4}-\d\d-\d\d$/)).min(1) }),
]);
export type Rule = z.infer<typeof RuleSchema>;

export const HolidaySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(60),
  enabled: z.boolean().default(true),
  rule: RuleSchema,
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

const fixed = (month: number, day: number): Rule => ({ type: 'fixed', month, day });
const nth = (month: number, weekday: number, n: number): Rule => ({ type: 'nth', month, weekday, n });
const h = (o: z.input<typeof HolidaySchema>): Holiday => HolidaySchema.parse(o);

/** The built-in list. US holidays are on; Thai and Lunar New Year ones are listed but off. */
export const DEFAULT_HOLIDAYS: Holiday[] = [
  h({ id: 'new-year', name: "New Year's", rule: fixed(1, 1), leadDays: 5, greeting: 'Happy New Year', mood: "New Year's Eve parties, fresh starts, champagne and countdowns", labels: ["New Year's", 'New Year'], keywords: ["new year's eve", 'new year', 'countdown', 'midnight'] }),
  h({ id: 'mlk-day', name: 'Martin Luther King Jr. Day', rule: nth(1, 1, 3), greeting: 'Honoring Dr. Martin Luther King Jr.', mood: 'civil rights history, justice and courage', labels: ['Civil Rights'], keywords: ['martin luther king', 'civil rights', 'selma', 'segregation'] }),
  h({ id: 'valentines', name: "Valentine's Day", rule: fixed(2, 14), leadDays: 7, greeting: "Happy Valentine's Day", mood: 'romance, love stories and romantic comedies', labels: ["Valentine's Day", 'Valentines'], genres: ['Romance'], keywords: ['valentine', 'love story', 'wedding', 'romance'] }),
  h({ id: 'presidents-day', name: "Presidents' Day", rule: nth(2, 1, 3), greeting: "Happy Presidents' Day", mood: 'presidents, the White House and American history', labels: ["Presidents' Day"], keywords: ['president', 'white house', 'lincoln', 'washington', 'oval office'] }),
  h({ id: 'st-patricks', name: "St. Patrick's Day", rule: fixed(3, 17), greeting: "Happy St. Patrick's Day", mood: 'Irish stories, luck and green', labels: ["St. Patrick's Day", 'St Patricks Day'], keywords: ['irish', 'ireland', 'dublin', 'leprechaun', 'st. patrick'] }),
  h({ id: 'easter', name: 'Easter', rule: { type: 'easter', offset: 0 }, leadDays: 7, greeting: 'Happy Easter', mood: 'Easter, spring, family films and Bible epics', labels: ['Easter'], keywords: ['easter', 'bunny', 'resurrection', 'jesus', 'passion', 'moses', 'spring'] }),
  h({ id: 'mothers-day', name: "Mother's Day", rule: nth(5, 0, 2), greeting: "Happy Mother's Day", mood: 'mothers, family and heartfelt stories', labels: ["Mother's Day"], keywords: ['mother', 'mom', 'mum', 'motherhood'] }),
  h({ id: 'memorial-day', name: 'Memorial Day', rule: nth(5, 1, -1), greeting: 'Remembering the fallen this Memorial Day', mood: 'war films and stories of sacrifice', labels: ['Memorial Day'], genres: ['War'], keywords: ['soldier', 'military', 'veteran', 'world war', 'vietnam', 'platoon'] }),
  h({ id: 'fathers-day', name: "Father's Day", rule: nth(6, 0, 3), greeting: "Happy Father's Day", mood: 'fathers, dads and family adventures', labels: ["Father's Day"], keywords: ['father', 'dad', 'fatherhood'] }),
  h({ id: 'independence-day', name: 'Independence Day', rule: fixed(7, 4), leadDays: 4, greeting: 'Happy Fourth of July', mood: 'American patriotism, fireworks and summer blockbusters', labels: ['Independence Day', '4th of July', 'Fourth of July'], keywords: ['independence', 'fourth of july', 'america', 'american', 'patriot', 'fireworks', 'president'] }),
  h({ id: 'labor-day', name: 'Labor Day', rule: nth(9, 1, 1), greeting: 'Happy Labor Day', mood: 'working people, unions and end-of-summer fun', labels: ['Labor Day'], keywords: ['union', 'workers', 'strike', 'factory', 'working class', 'miners'] }),
  h({ id: 'halloween', name: 'Halloween', rule: fixed(10, 31), leadDays: 30, greeting: 'Happy Halloween', mood: 'horror, monsters, haunted houses and spooky fun', labels: ['Halloween'], genres: ['Horror'], keywords: ['halloween', 'haunted', 'ghost', 'witch', 'vampire', 'zombie', 'monster', 'trick or treat'] }),
  h({ id: 'veterans-day', name: 'Veterans Day', rule: fixed(11, 11), greeting: 'Happy Veterans Day', mood: 'war films and stories honoring veterans', labels: ['Veterans Day'], genres: ['War'], keywords: ['veteran', 'soldier', 'military', 'world war', 'vietnam', 'marine'] }),
  h({ id: 'thanksgiving', name: 'Thanksgiving', rule: nth(11, 4, 4), leadDays: 4, greeting: 'Happy Thanksgiving', mood: 'family gatherings, gratitude, road trips home and comfort films', labels: ['Thanksgiving'], keywords: ['thanksgiving', 'turkey', 'pilgrim', 'family reunion', 'going home'] }),
  h({ id: 'christmas', name: 'Christmas', rule: fixed(12, 25), leadDays: 24, greeting: 'Merry Christmas', mood: 'Christmas films, festive, cozy, snow, Santa and holiday cheer', labels: ['Christmas', 'Holiday', 'Xmas'], keywords: ['christmas', 'xmas', 'santa', 'north pole', 'reindeer', 'elf', 'mistletoe', 'scrooge', 'grinch'] }),
  h({ id: 'songkran', name: 'Songkran', enabled: false, rule: fixed(4, 13), days: 3, greeting: 'Happy Songkran', mood: 'Thai films, water, summer fun and new beginnings', labels: ['Songkran', 'Thai'], keywords: ['thailand', 'thai', 'bangkok', 'water festival'] }),
  h({ id: 'loy-krathong', name: 'Loy Krathong', enabled: false, rule: { type: 'moon', phase: 'full', from: '10-31' }, greeting: 'Happy Loy Krathong', mood: 'Thai films, lanterns, rivers and romance', labels: ['Loy Krathong', 'Thai'], keywords: ['thailand', 'thai', 'lantern', 'river'] }),
  h({ id: 'lunar-new-year', name: 'Lunar New Year', enabled: false, rule: { type: 'moon', phase: 'new', from: '01-21' }, days: 3, greeting: 'Happy Lunar New Year', mood: 'Chinese and Hong Kong films, martial arts, family and good fortune', labels: ['Lunar New Year', 'Chinese New Year'], genres: ['Martial Arts'], keywords: ['china', 'chinese', 'hong kong', 'kung fu', 'dragon', 'lunar new year'] }),
];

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

/** Local midnight of the holiday's (first) day in `year`, or null if it has none that year. */
export function dayIn(rule: Rule, year: number): number | null {
  switch (rule.type) {
    case 'fixed':
      return local(year, rule.month, rule.day);
    case 'nth': {
      if (rule.n > 0) {
        const first = new Date(year, rule.month - 1, 1).getDay();
        const day = 1 + ((rule.weekday - first + 7) % 7) + (rule.n - 1) * 7;
        return new Date(year, rule.month - 1, day).getMonth() === rule.month - 1 ? local(year, rule.month, day) : null;
      }
      const lastDate = new Date(year, rule.month, 0).getDate();
      const lastDow = new Date(year, rule.month - 1, lastDate).getDay();
      return local(year, rule.month, lastDate - ((lastDow - rule.weekday + 7) % 7));
    }
    case 'easter': {
      const e = new Date(easter(year));
      return local(year, e.getMonth() + 1, e.getDate() + rule.offset);
    }
    case 'moon': {
      const [m, d] = rule.from.split('-').map(Number) as [number, number];
      return moonOnOrAfter(local(year, m, d), rule.phase);
    }
    case 'dates': {
      const hit = rule.dates.find((s) => s.startsWith(`${year}-`));
      if (!hit) return null;
      const [y, m, d] = hit.split('-').map(Number) as [number, number, number];
      return local(y, m, d);
    }
  }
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

function occurrence(holiday: Holiday, year: number): Occurrence | null {
  const day = dayIn(holiday.rule, year);
  if (day === null) return null;
  const d = new Date(day);
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + holiday.days).getTime();
  const leadStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() - holiday.leadDays).getTime();
  return { holiday, day, end, leadStart };
}

/** Occurrences of the enabled holidays ending after `now`, soonest end first. */
export function upcoming(holidays: Holiday[], now: number, count = 6): Occurrence[] {
  const y = new Date(now).getFullYear();
  const out: Occurrence[] = [];
  for (const hol of holidays) {
    if (!hol.enabled) continue;
    for (const year of [y - 1, y, y + 1, y + 2]) {
      const o = occurrence(hol, year);
      if (o && o.end > now) {
        out.push(o);
        break;
      }
    }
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
  const all = upcoming(holidays, now, 50);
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
        if (!hol.enabled || opts.skip?.has(hol.id)) continue;
        for (const year of [y - 1, y]) {
          const o = occurrence(hol, year);
          if (o && o.end <= now && (since === null || o.end > since)) since = o.end;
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

const FileSchema = z.object({ holidays: z.array(HolidaySchema) });

/**
 * holidays.json beside the clips. Holidays not in the file come from the
 * built-in list, so new built-ins appear after an upgrade; an edited built-in
 * keeps the user's version.
 */
export class HolidayStore {
  private saved: Holiday[] = [];
  constructor(readonly file: string) {}

  async load(): Promise<void> {
    try {
      const parsed = FileSchema.safeParse(JSON.parse(await readFile(this.file, 'utf8')));
      if (parsed.success) this.saved = parsed.data.holidays;
      else console.warn(`[holidays] ${this.file} is not valid, using the built-in list: ${parsed.error.issues[0]?.message}`);
    } catch {
      // First run.
    }
  }

  all(): Holiday[] {
    const mine = new Map(this.saved.map((x) => [x.id, x]));
    const builtIn = DEFAULT_HOLIDAYS.map((d) => mine.get(d.id) ?? d);
    const custom = this.saved.filter((x) => !DEFAULT_HOLIDAYS.some((d) => d.id === x.id));
    return [...builtIn, ...custom];
  }

  isBuiltIn(id: string): boolean {
    return DEFAULT_HOLIDAYS.some((d) => d.id === id);
  }

  async put(input: unknown): Promise<Holiday> {
    const hol = HolidaySchema.parse(input);
    this.saved = [...this.saved.filter((x) => x.id !== hol.id), hol];
    await this.save();
    return hol;
  }

  /** Deletes a custom holiday, or puts a built-in back to its default. */
  async remove(id: string): Promise<void> {
    this.saved = this.saved.filter((x) => x.id !== id);
    await this.save();
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ holidays: this.saved }, null, 2));
    await rename(tmp, this.file);
  }
}
