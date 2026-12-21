// The programmer's web page and JSON API, served on the status port.
//   GET  /                                   the page
//   GET  /api/programmer                     channels, plans, libraries, genres, labels
//   PUT  /api/programmer/channels/:id        save a channel's plan
//   POST /api/programmer/channels/:id/preview  plan a lineup without writing it
//   POST /api/programmer/channels/:id/rebuild  plan and write it into Tunarr now
//   POST /api/programmer/library/refresh     re-read the movie library from Tunarr
//   PUT  /api/programmer/holiday-picks       countries and religions whose holidays are on
//   PUT  /api/programmer/holidays/:id        add or edit a holiday
//   DELETE /api/programmer/holidays/:id      delete a custom holiday, or reset a built-in one
//   POST /api/programmer/marathons/match     the titles a (draft) marathon would air, in order
//   PUT  /api/programmer/marathons/:id       add or edit a marathon
//   DELETE /api/programmer/marathons/:id     delete a marathon

import type http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { facets, ruleBreak, RATING_CHOICES } from './catalog.js';
import { PlanSchema, CONTENTS, ORDERS, PAD_MINUTES, REFRESHES } from './plans.js';
import { defaultHours, type Programmer } from './index.js';
import { fillShell } from '../ui/shell.js';
import type { TunarrChannel } from '../tunarr.js';
import { COUNTRIES, FAITHS, holidayAt, nextOccurrence } from '../holidays.js';
import { franchiseSuggestions, marathonFilms, marathonStarts, MarathonSchema, MARATHON_ORDERS, type Marathon } from './marathons.js';
import type { Film } from './catalog.js';

const PAGE = readFileSync(fileURLToPath(new URL('./page.html', import.meta.url)), 'utf8');

function send(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 256 * 1024) throw new Error('request too large');
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : undefined;
}

/** Handles the request if it is one of ours; returns false otherwise. */
export function programmerRoutes(programmer: Programmer) {
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/programmer')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(fillShell(PAGE, 'Programmer', 'programmer', programmer.cfg.station));
      return true;
    }
    if (!p.startsWith('/api/programmer')) return false;
    try {
      if (req.method === 'GET' && p === '/api/programmer') {
        send(res, 200, await overview(programmer));
        return true;
      }
      if (req.method === 'POST' && p === '/api/programmer/library/refresh') {
        const c = await programmer.getCatalog(true);
        send(res, 200, { films: c.films.length, libraries: c.libraries.length });
        return true;
      }
      if (req.method === 'PUT' && p === '/api/programmer/holiday-picks') {
        send(res, 200, await programmer.holidays.setPicks(await readBody(req)));
        return true;
      }
      if (req.method === 'POST' && p === '/api/programmer/marathons/match') {
        const body = (await readBody(req)) as Record<string, unknown>;
        const m = MarathonSchema.parse({ id: 'draft', name: 'draft', ...body });
        const cat = await programmer.getCatalog();
        send(res, 200, marathonSummary(programmer, m, cat.films, true));
        return true;
      }
      const mm = p.match(/^\/api\/programmer\/marathons\/([a-z0-9-]+)$/);
      if (mm) {
        if (req.method === 'PUT') {
          const body = (await readBody(req)) as Record<string, unknown>;
          send(res, 200, await programmer.plans.setMarathon({ ...body, id: mm[1] }));
          return true;
        }
        if (req.method === 'DELETE') {
          send(res, (await programmer.plans.removeMarathon(mm[1]!)) ? 200 : 404, { ok: true });
          return true;
        }
      }
      const hm = p.match(/^\/api\/programmer\/holidays\/([a-z0-9-]+)$/);
      if (hm) {
        if (req.method === 'PUT') {
          const body = (await readBody(req)) as Record<string, unknown>;
          send(res, 200, await programmer.holidays.put({ ...body, id: hm[1] }));
          return true;
        }
        if (req.method === 'DELETE') {
          await programmer.holidays.remove(hm[1]!);
          send(res, 200, { ok: true });
          return true;
        }
      }
      const m = p.match(/^\/api\/programmer\/channels\/([\w-]+)(?:\/(preview|rebuild))?$/);
      if (m) {
        const id = m[1]!;
        const action = m[2];
        const body = await readBody(req);
        if (req.method === 'PUT' && !action) {
          send(res, 200, await programmer.plans.setPlan(id, body));
          return true;
        }
        if (req.method === 'POST' && action) {
          const plan = body === undefined ? undefined : PlanSchema.parse(body);
          if (action === 'rebuild' && plan) await programmer.plans.setPlan(id, plan);
          const r = await programmer.build(id, { write: action === 'rebuild', plan });
          send(res, 200, r);
          return true;
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (err) {
      send(res, 400, { error: (err as Error).message });
    }
    return true;
  };
}

const knownChannels = new WeakMap<Programmer, TunarrChannel[]>();

/**
 * Tunarr's channel list, but never more than a few seconds' wait: when Tunarr
 * is slow (busy scanning) the last list we saw is used instead.
 */
async function channelList(programmer: Programmer): Promise<TunarrChannel[]> {
  const fresh = programmer.tunarr.channels().then((c) => {
    knownChannels.set(programmer, c);
    return c;
  });
  const fallback = knownChannels.get(programmer);
  if (!fallback) return fresh;
  fresh.catch(() => {});
  return Promise.race([fresh, new Promise<TunarrChannel[]>((r) => setTimeout(() => r(fallback), 4000).unref())]);
}

async function overview(programmer: Programmer) {
  // Never wait on the library read here; the page polls until it is in.
  const { catalog: cat, loading, error } = programmer.peekCatalog();
  const channels = await channelList(programmer);
  return {
    enabled: programmer.cfg.programmer.enabled,
    ai: programmer.usesAi ? programmer.llm.label : null,
    timezone: programmer.cfg.station.timezone,
    catalogLoading: loading,
    catalogLoadedAt: cat?.loadedAt ?? null,
    catalogError: cat ? null : error,
    films: cat?.films.length ?? 0,
    movies: cat?.films.filter((f) => f.kind === 'movie').length ?? 0,
    shows: cat?.films.filter((f) => f.kind === 'show').length ?? 0,
    skippedNoDuration: cat?.skippedNoDuration ?? 0,
    libraries: cat?.libraries ?? [],
    ...(cat ? facets(cat.films) : { genres: [], tags: [] }),
    choices: { ratings: RATING_CHOICES, contents: CONTENTS, orders: ORDERS, refreshes: REFRESHES, padMinutes: PAD_MINUTES, marathonOrders: MARATHON_ORDERS },
    franchises: cat ? franchiseSuggestions(cat.films) : [],
    marathons: programmer.plans.marathons().map((m) => ({ ...m, ...(cat ? marathonSummary(programmer, m, cat.films, false) : {}) })),
    lastTick: programmer.lastTick,
    holidays: holidayOverview(programmer),
    channels: channels.map((c) => {
      const plan = programmer.plans.plan(c.id);
      const st = programmer.plans.state(c.id);
      return {
        holiday: plan.holiday && cat ? programmer.holidayFor(plan, cat.films.filter((f) => !ruleBreak(f, plan)), Date.now()).info : null,
        id: c.id,
        name: c.name,
        number: c.number,
        hasPlan: programmer.plans.hasPlan(c.id),
        plan,
        defaultHours: defaultHours(plan),
        lastRunAt: st.lastRunAt ?? null,
        lastError: st.lastError ?? null,
        lastLineup: st.lastLineup ?? null,
      };
    }),
  };
}

/** The holiday list with each one's next date, and what is on now. */
function holidayOverview(programmer: Programmer) {
  const now = Date.now();
  const store = programmer.holidays;
  const all = store.all();
  const h = holidayAt(all, now);
  return {
    picks: store.picks,
    countries: COUNTRIES,
    faiths: FAITHS,
    current: h.current ? { id: h.current.holiday.id, name: h.current.holiday.name, day: h.current.day, until: h.current.end } : null,
    next: h.next ? { id: h.next.holiday.id, name: h.next.holiday.name, day: h.next.day } : null,
    today: h.today.map((o) => o.holiday.name),
    list: all.map((hol) => ({
      ...hol,
      // What the user set by hand (undefined = follows the picks).
      override: store.isEdited(hol.id) ? store.saved(hol.id)?.enabled ?? null : null,
      builtIn: store.isBuiltIn(hol.id),
      edited: store.isEdited(hol.id),
      nextDay: nextOccurrence(hol, now)?.day ?? null,
    })),
  };
}

/** What a marathon airs: its titles in order, those the rating limit keeps out, total length, and the next airings. */
function marathonSummary(programmer: Programmer, m: Marathon, films: Film[], withTitles: boolean) {
  const plan = programmer.plans.plan(m.channelId);
  const { films: list, blocked } = marathonFilms(m, films, plan);
  const pad = plan.padMinutes * 60_000;
  const minutes = Math.round(list.reduce((s, f) => s + (pad ? Math.ceil(f.durationMs / pad) * pad : f.durationMs), 0) / 60_000);
  const now = Date.now();
  const show = (f: Film) => ({ id: f.id, title: f.title, year: f.year, rating: f.rating, minutes: Math.round(f.durationMs / 60_000) });
  return {
    count: list.length,
    minutes,
    nextStarts: marathonStarts(m, now, now + 35 * 86_400_000, plan.padMinutes).slice(0, 3),
    channelManaged: plan.enabled,
    ...(withTitles ? { titles: list.map(show), blocked: blocked.map(show) } : { blockedCount: blocked.length }),
  };
}
