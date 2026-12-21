// The AI programmer: for each Tunarr channel that has a plan switched on, it
// picks films that fit the channel's mood and rules, orders them so they
// flow, and writes them into the channel as its lineup. Movies start on clock
// boundaries (padMinutes); the gaps are flex time that Tunarr fills from the
// channel's filler lists, which is where the AI host's IDs and ads air.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config.js';
import type { Llm } from '../llm.js';
import type { ManualLineupItem, TunarrChannel, TunarrClient } from '../tunarr.js';
import { aiPick } from './ai.js';
import { loadCatalog, ruleBreak, type Catalog, type Film } from './catalog.js';
import { describeMoodRules, flowOrder, moodBreak, moodRules, moodScore, readMood } from './mood.js';
import { PlanStore, type Plan, type PlannedItem } from './plans.js';
import { IntroMaker, type IntroSubject } from './intros.js';
import { UpNextMaker, type UpNextSubject } from './upnext.js';
import { layoutAround, marathonBookings, type Placed } from './marathons.js';
import { HolidayStore, holidayAt, holidayScore, type Occurrence } from '../holidays.js';

const CATALOG_TTL_MS = 10 * 60_000;
const HISTORY_KEEP_MS = 90 * 86_400_000;

export type BuildResult = {
  channel: { id: string; name: string; number: number };
  written: boolean;
  method: string;
  theme?: string;
  eligible: number;
  excluded: Record<string, number>;
  hours: number;
  items: PlannedItem[];
  lineup: ManualLineupItem[];
  startTime: number;
  notes: string[];
  /** Mood words applied as rules, e.g. ["1980\u20131989", "Comedy"]. */
  moodRules: string[];
  /** When the next scheduled rebuild replaces this lineup (null = manual). */
  nextRebuildAt: number | null;
  /** Holiday channels: what this lineup plays and what comes next. */
  holiday: HolidayInfo | null;
};

export type HolidayInfo = {
  /** null = no holiday now (gaps on), the channel's mood plays. */
  name: string | null;
  id: string | null;
  since: number | null;
  /** When the holiday's last day ends. */
  until: number | null;
  /** Its actual day. */
  day: number | null;
  matches: number;
  next: { name: string; day: number; startsAt: number } | null;
  skipped: string[];
};

export class Programmer {
  readonly plans: PlanStore;
  private catalog: Catalog | null = null;
  private catalogLoad: Promise<Catalog> | null = null;
  private catalogError: string | null = null;
  private catalogFileTried = false;
  /** The holiday list (holidays.json beside programmer.json). */
  holidays: HolidayStore;
  private busy = new Map<string, Promise<BuildResult>>();
  lastTick: { at: number; ran: string[]; errors: string[] } | null = null;
  /** How often to poll Tunarr's scan status after rendering intros. */
  scanPollMs = 2000;

  constructor(
    readonly cfg: Config,
    readonly llm: Llm,
    readonly tunarr: TunarrClient,
    plans?: PlanStore,
    private rand: () => number = Math.random,
    readonly intros: IntroMaker | null = null,
    readonly upNext: UpNextMaker | null = null,
  ) {
    this.plans = plans ?? new PlanStore(cfg.programmer.file);
    this.holidays = new HolidayStore(path.join(path.dirname(cfg.programmer.file), 'holidays.json'));
  }

  /**
   * Which holiday a holiday channel plays at `now`, skipping holidays with too
   * few matching titles among `films` (those that pass the channel's rules).
   */
  holidayFor(plan: Plan, films: Film[], now: number): { occ: Occurrence | null; info: HolidayInfo; score: Map<string, number> } {
    const skip = new Set<string>();
    const skipped: string[] = [];
    const all = this.holidays.all();
    for (let guard = 0; guard < 200; guard++) {
      const h = holidayAt(all, now, { gaps: plan.holidayGaps, skip });
      const occ = h.current;
      if (!occ) {
        const nx = h.next;
        return {
          occ: null,
          score: new Map(),
          info: { name: null, id: null, since: null, until: null, day: null, matches: 0, skipped, next: nx ? { name: nx.holiday.name, day: nx.day, startsAt: plan.holidayGaps ? nx.leadStart : nx.day } : null },
        };
      }
      const score = new Map<string, number>();
      for (const f of films) {
        const v = holidayScore(f, occ.holiday);
        if (v > 0) score.set(f.id, v);
      }
      if (score.size >= plan.holidayMinTitles) {
        // What follows it, also skipping holidays this channel can't fill.
        let nx = h.next;
        const seen = new Set(skip);
        while (nx && films.filter((f) => holidayScore(f, nx!.holiday) > 0).length < plan.holidayMinTitles) {
          seen.add(nx.holiday.id);
          nx = holidayAt(all, occ.end, { gaps: plan.holidayGaps, skip: seen }).current;
          if (seen.size > 200) nx = null;
        }
        return {
          occ,
          score,
          info: {
            name: occ.holiday.name,
            id: occ.holiday.id,
            since: h.since,
            until: occ.end,
            day: occ.day,
            matches: score.size,
            skipped,
            next: nx ? { name: nx.holiday.name, day: nx.day, startsAt: plan.holidayGaps ? nx.leadStart : occ.end } : null,
          },
        };
      }
      skip.add(occ.holiday.id);
      skipped.push(`${occ.holiday.name} (${score.size} matching title${score.size === 1 ? '' : 's'})`);
    }
    return { occ: null, score: new Map(), info: { name: null, id: null, since: null, until: null, day: null, matches: 0, skipped, next: null } };
  }

  get usesAi(): boolean {
    return this.cfg.llm.provider !== 'none' && this.cfg.programmer.useLlm;
  }

  /**
   * The library as last read from Tunarr. Reading a big library takes a while
   * (and longer while Tunarr is scanning), so nothing waits on a refresh: a
   * stale copy is returned at once and refreshed in the background. Only the
   * very first read, with nothing cached in memory or on disk, is waited for.
   */
  async getCatalog(force = false): Promise<Catalog> {
    if (force) return this.refreshCatalog();
    if (!this.catalog) await this.loadCatalogFile();
    if (!this.catalog) return this.refreshCatalog();
    if (Date.now() - this.catalog.loadedAt > CATALOG_TTL_MS) void this.refreshCatalog().catch(() => {});
    return this.catalog;
  }

  /** What the page can show right now, without waiting on Tunarr. */
  peekCatalog(): { catalog: Catalog | null; loading: boolean; error: string | null } {
    if (!this.catalog || Date.now() - this.catalog.loadedAt > CATALOG_TTL_MS) {
      void this.getCatalog().catch(() => {});
    }
    // With nothing in yet, a read is under way (from disk or Tunarr) unless the last one failed.
    const loading = this.catalogLoad !== null || (!this.catalog && !this.catalogError);
    return { catalog: this.catalog, loading, error: this.catalogError };
  }

  /** Reads the library from Tunarr; concurrent callers share one read. */
  refreshCatalog(): Promise<Catalog> {
    if (!this.catalogLoad) {
      const started = Date.now();
      this.catalogLoad = loadCatalog(this.tunarr)
        .then((c) => {
          this.catalog = c;
          this.catalogError = null;
          console.log(`[programmer] library read: ${c.films.length} titles in ${Math.round((Date.now() - started) / 1000)}s`);
          void this.saveCatalogFile(c);
          return c;
        })
        .catch((err: Error) => {
          this.catalogError = err.message;
          throw err;
        })
        .finally(() => {
          this.catalogLoad = null;
        });
    }
    return this.catalogLoad;
  }

  private get catalogFile(): string {
    return path.join(path.dirname(this.cfg.programmer.file), 'programmer-library.json');
  }

  private async loadCatalogFile(): Promise<void> {
    if (this.catalogFileTried) return;
    this.catalogFileTried = true;
    try {
      const c = JSON.parse(await fs.readFile(this.catalogFile, 'utf8')) as Catalog;
      if (!this.catalog && Array.isArray(c?.films)) this.catalog = c;
    } catch {
      // No saved copy yet.
    }
  }

  private async saveCatalogFile(c: Catalog): Promise<void> {
    try {
      const tmp = `${this.catalogFile}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(c));
      await fs.rename(tmp, this.catalogFile);
    } catch (err) {
      console.warn(`[programmer] could not save the library copy: ${(err as Error).message}`);
    }
  }

  /** Builds a lineup for one channel; writes it to Tunarr when `write`. */
  build(channelId: string, opts: { write: boolean; plan?: Plan; now?: number } = { write: false }): Promise<BuildResult> {
    const key = `${channelId}:${opts.write}`;
    const running = this.busy.get(key);
    if (running && !opts.plan) return running;
    const p = this.doBuild(channelId, opts).finally(() => this.busy.delete(key));
    this.busy.set(key, p);
    return p;
  }

  private async doBuild(channelId: string, opts: { write: boolean; plan?: Plan; now?: number }): Promise<BuildResult> {
    const now = opts.now ?? Date.now();
    const plan = opts.plan ?? this.plans.plan(channelId);
    const channel = (await this.tunarr.channels()).find((c) => c.id === channelId);
    if (!channel) throw new Error(`Tunarr has no channel with id ${channelId}`);
    const catalog = await this.getCatalog();
    const state = this.plans.state(channelId);
    const notes: string[] = [];

    // Forget bookings that never aired (later than now) or are long past.
    for (const [id, at] of Object.entries(state.history)) {
      if (at > now || now - at > HISTORY_KEEP_MS) delete state.history[id];
    }

    // Holiday channels play the current holiday's titles; the channel's own
    // mood is used only between holidays, and only with gaps switched on.
    let holiday: ReturnType<Programmer['holidayFor']> | null = null;
    if (plan.holiday) {
      holiday = this.holidayFor(plan, catalog.films.filter((f) => !ruleBreak(f, plan)), now);
      if (holiday.info.skipped.length) notes.push(`Skipped for too few matching titles: ${holiday.info.skipped.join(', ')}.`);
      if (!holiday.occ) {
        if (!plan.holidayGaps) {
          throw new Error(
            `No enabled holiday has at least ${plan.holidayMinTitles} matching titles that pass this channel\u2019s rules. Add Kometa labels or collections (e.g. "Christmas"), add keywords to the holidays, or lower the minimum.`,
          );
        }
        notes.push(`No holiday right now, so the channel\u2019s mood plays${holiday.info.next ? ` until ${holiday.info.next.name} starts ${describeTime(holiday.info.next.startsAt)}` : ''}.`);
      }
    }
    const occ = holiday?.occ ?? null;
    const moodText = occ ? `${occ.holiday.name}: ${occ.holiday.mood || occ.holiday.name}. Choose only titles that truly fit ${occ.holiday.name}.` : plan.mood;

    // Decades and genres the mood names are rules too (unless switched off), so
    // "80s comedy" never drifts into a 1958 musical.
    const mood = readMood(occ ? occ.holiday.mood : plan.mood);
    const mRules = plan.moodRules && !occ
      ? moodRules(mood, { yearsSetByPlan: plan.yearFrom !== null || plan.yearTo !== null })
      : { years: [], genres: [], notGenres: [] };
    const moodRuleText = describeMoodRules(mRules);

    const excluded: Record<string, number> = {};
    const eligible: Film[] = [];
    for (const f of catalog.films) {
      const why = ruleBreak(f, plan) ?? moodBreak(f, mRules);
      if (why) excluded[why] = (excluded[why] ?? 0) + 1;
      else eligible.push(f);
    }
    if (catalog.skippedNoDuration) {
      notes.push(`${catalog.skippedNoDuration} movie(s) skipped because Tunarr has no length for them (run Analyze in Plex, then rescan in Tunarr).`);
    }
    if (!eligible.length) {
      throw new Error(
        catalog.films.length
          ? `No movies or shows pass this channel\u2019s rules${moodRuleText.length ? ` and the mood (${moodRuleText.join(', ')})` : ''}. Loosen the limits${moodRuleText.length ? ', reword the mood, or switch off "Mood words are rules"' : ''}.`
          : 'Tunarr returned no movies or shows. Check that a Plex/Jellyfin library is added and scanned in Tunarr.',
      );
    }

    const hours = plan.lineupHours ?? defaultHours(plan);
    const targetMs = hours * 3_600_000;
    const padMs = plan.padMinutes * 60_000;
    const slotOne = (ms: number) => (padMs ? Math.ceil(ms / padMs) * padMs : ms);
    // A show airs a block of consecutive episodes, about blockMinutes long.
    const blockSize = (f: Film) =>
      Math.max(1, Math.min(f.episodes?.length ?? 1, Math.round((plan.blockMinutes * 60_000) / slotOne(f.durationMs))));
    const slot = (f: Film) => (f.kind === 'show' ? blockSize(f) : 1) * slotOne(f.durationMs);
    // A movie airs once per build; a show can return until its episodes run out
    // (each return ranks lower, so in a mixed channel shows come back about daily).
    const maxCopies = (f: Film) => (f.kind === 'show' ? Math.max(1, Math.ceil((f.episodes?.length ?? 1) / blockSize(f))) : 1);

    // On a holiday, only titles that match it count, ranked by how well.
    const score = new Map(
      eligible.map((f) => {
        if (!occ) return [f.id, moodScore(f, mood)];
        const h = holiday!.score.get(f.id) ?? 0;
        return [f.id, h > 0 ? h + Math.max(0, moodScore(f, mood)) * 0.5 : 0];
      }),
    );
    const sc = (f: Film) => score.get(f.id) ?? 0;
    // Only titles that fit the mood fill the lineup. If the mood gives any signal,
    // titles scoring zero or below stay out, even if that leaves the lineup short.
    const fits = eligible.filter((f) => sc(f) > 0);
    const onMood = fits.length ? fits : eligible;
    if (fits.length && fits.length < eligible.length) excluded[occ ? `not ${occ.holiday.name}` : 'off mood'] = eligible.length - fits.length;

    // Rank: mood fit plus jitter; movies still in cooldown go to the back; a
    // show's later blocks rank a little lower each time.
    const cooldownMs = plan.cooldownDays * 86_400_000;
    const cooling = (f: Film) =>
      f.kind === 'movie' && state.history[f.id] !== undefined && now - state.history[f.id]! < cooldownMs;
    const ranked = onMood
      .flatMap((f) => Array.from({ length: maxCopies(f) }, (_, c) => ({ f, k: sc(f) + this.rand() * 2.5 - c * (hours >= 24 ? 72 / hours : 3) })))
      .sort((a, b) => Number(cooling(a.f)) - Number(cooling(b.f)) || b.k - a.k)
      .map((x) => x.f);
    const unique = [...new Map(ranked.map((f) => [f.id, f])).values()];

    const fill = (from: Film[], already: Film[] = []) => {
      const out = [...already];
      const count = new Map<string, number>();
      for (const f of out) count.set(f.id, (count.get(f.id) ?? 0) + 1);
      let total = out.reduce((s, f) => s + slot(f), 0);
      for (const f of from) {
        if (total >= targetMs) break;
        const n = count.get(f.id) ?? 0;
        if (n >= maxCopies(f)) continue;
        out.push(f);
        count.set(f.id, n + 1);
        total += slot(f);
      }
      return out;
    };

    let method = 'heuristic';
    let theme: string | undefined;
    const why = new Map<string, string>();
    let picks: Film[] | null = null;

    if (this.usesAi) {
      const avg = unique.reduce((s, f) => s + slot(f), 0) / unique.length;
      const targetCount = Math.max(1, Math.ceil(targetMs / avg));
      const pool = unique.slice(0, Math.min(this.cfg.programmer.maxPool, Math.max(40, Math.ceil(targetCount * 2.5))));
      const ai = await aiPick(this.llm, channel.name, moodText, pool, targetCount, {
        timeoutMs: this.cfg.programmer.llmTimeoutMs,
        maxCopies,
        blockSize,
      });
      if (ai) {
        method = `ai (${this.llm.label})`;
        theme = ai.theme;
        for (const p of ai.picks) if (p.why && !why.has(p.film.id)) why.set(p.film.id, p.why);
        picks = ai.picks.map((p) => p.film);
        const aiTotal = picks.reduce((s, f) => s + slot(f), 0);
        if (aiTotal < targetMs) {
          const extra = fill(ranked, picks).slice(picks.length);
          if (extra.length) notes.push(`The AI picked ${picks.length}; ${extra.length} more were added by the heuristic to fill ${hours} hours.`);
          picks = [...picks, ...orderFilms(extra, plan, sc, this.rand)];
        } else {
          // Keep the model's order, trimmed to the target length.
          picks = trimTo(picks, targetMs, slot);
        }
        if (plan.order !== 'flow') picks = orderFilms(picks, plan, sc, this.rand);
      } else {
        notes.push('The AI did not answer usefully, so the built-in programmer chose this lineup.');
      }
    }
    if (!picks) picks = orderFilms(fill(ranked), plan, sc, this.rand);

    const totalMs = picks.reduce((s, f) => s + slot(f), 0);
    if (totalMs < targetMs) {
      notes.push(
        `Only ${Math.round(totalMs / 3_600_000)}h of programmes fit the mood and rules, so the lineup is shorter than ${hours}h and Tunarr will repeat it from the top. Nothing off-mood was added.`,
      );
    }

    // Marathons on this channel are booked at their own times; the picks fill around them.
    const startTime = Math.floor(now / 60_000) * 60_000;
    const firstMark = startTime + leadMs(startTime, plan.padMinutes);
    const mar = marathonBookings(this.plans.marathons(), channel.id, catalog.films, plan, firstMark, startTime + targetMs, slot);
    notes.push(...mar.notes);
    let placed: Placed[] = picks.map((film) => ({ film }));
    let hoursOut = hours;
    if (mar.bookings.length) {
      const booked = new Set(mar.bookings.map((b) => b.film.id));
      const regular = picks.filter((f) => !booked.has(f.id));
      const inPicks = new Set(picks.map((f) => f.id));
      const spare = unique.filter((f) => !inPicks.has(f.id) && !booked.has(f.id));
      // A few hours past the last marathon, so the held rebuild has room to run.
      const end = Math.max(startTime + targetMs, ...mar.windows.map((w) => w[1] + 3 * 3_600_000));
      placed = layoutAround(regular, spare, mar.bookings, firstMark, end, slot);
      hoursOut = Math.max(hours, Math.round((end - startTime) / 3_600_000));
      const names = [...new Set(mar.bookings.map((b) => b.marathon.name))];
      notes.push(`Marathon${names.length > 1 ? 's' : ''} in this lineup: ${names.join(', ')}. Scheduled rebuilds wait until ${names.length > 1 ? 'they end' : 'it ends'}.`);
    }

    // Shows pick up where they left off: after the last episode that aired.
    const shows = state.shows ?? {};
    const resumeAfter = (f: Film): string | undefined => {
      const st = shows[f.id];
      const aired = (st?.booked ?? []).filter((b) => b.at <= now);
      return aired.length ? aired[aired.length - 1]!.e : st?.resumeAfter;
    };
    const nextEp = new Map<string, number>();
    const usedEps = new Map<string, number>();
    const entries: Entry[] = [];
    placed.forEach(({ film: f, fixedStart, marathon }, block) => {
      if (f.kind === 'movie') {
        const mwhy = marathon ? `${marathon.name} marathon, part ${marathon.part} of ${marathon.of}` : undefined;
        entries.push({ block, film: f, id: f.id, durationMs: f.durationMs, fixedStart, marathon, item: { programId: f.id, kind: 'movie', title: f.title, year: f.year, rating: f.rating, minutes: Math.round(f.durationMs / 60_000), why: mwhy ?? why.get(f.id), marathon } });
        return;
      }
      const eps = f.episodes!;
      let i = nextEp.get(f.id);
      if (i === undefined) {
        const after = resumeAfter(f);
        const at = after ? eps.findIndex((e) => e.id === after) : -1;
        i = at < 0 ? 0 : (at + 1) % eps.length;
      }
      // Never repeat an episode within one build.
      const used = usedEps.get(f.id) ?? 0;
      const n = Math.min(blockSize(f), eps.length - used);
      usedEps.set(f.id, used + n);
      for (let k = 0; k < n; k++) {
        const e = eps[(i + k) % eps.length]!;
        entries.push({
          block,
          film: f,
          id: e.id,
          durationMs: e.durationMs,
          fixedStart: k === 0 ? fixedStart : undefined,
          item: {
            programId: e.id,
            kind: 'episode',
            showId: f.id,
            title: `${f.title} \u00b7 S${e.season}E${e.episode}${e.title ? ` ${e.title}` : ''}`,
            year: f.year,
            rating: f.rating,
            minutes: Math.round(e.durationMs / 60_000),
            why: k === 0 ? why.get(f.id) : undefined,
          },
        });
      }
      nextEp.set(f.id, (i + n) % eps.length);
    });

    let { lineup, items } = assemble(entries, startTime, plan.padMinutes);

    // Host intros are rendered only when writing; a preview just says where they'd go.
    let introFiles: Set<string> | null = null;
    // Only a channel switched on (with scheduled rebuilds on) gets rebuilt automatically.
    // A rebuild due during a marathon waits until it ends.
    const nextRebuildAt = plan.enabled && this.cfg.programmer.enabled ? pastHolds(nextDueMoment(plan, now), mar.windows) : null;
    const setting = this.cfg.programmer.introsPerBuild;
    let upNextFiles: Set<string> | null = null;
    const blockStart = (b: number) => items[entries.findIndex((e) => e.block === b)]!.start;
    // Features after the next rebuild never air (that rebuild replaces them),
    // so by default only those before it, plus a margin, get an intro.
    const beforeRebuild = (b: number) => nextRebuildAt === null || blockStart(b) < nextRebuildAt + 3 * 3_600_000;
    const features = new Set(entries.map((e) => e.block)).size;
    let introBlocks: number[] = [];
    let upNextBlocks: number[] = [];
    if (plan.intros && this.intros && setting !== 0) {
      const all = introSlots(entries, lineup, plan.padMinutes);
      introBlocks = setting === 'auto' ? all.filter(beforeRebuild) : all.slice(0, setting);
      const why =
        setting === 'auto'
          ? nextRebuildAt !== null && introBlocks.length < features
            ? ` The other ${features - introBlocks.length} come after the next rebuild (${describeTime(nextRebuildAt)}), which replaces them before they air.`
            : ''
          : introBlocks.length < features
            ? ` Capped at ${setting} by PROGRAMMER_INTROS_PER_BUILD.`
            : '';
      if (all.length < features && padMs) notes.push(`${features - all.length} feature(s) have no break long enough before them for an intro.`);
      if (!opts.write) {
        if (introBlocks.length) notes.push(`The host will introduce ${introBlocks.length} of ${features} features when this is written to Tunarr.${why}`);
      } else if (introBlocks.length && why) notes.push(`Host intros for ${introBlocks.length} of ${features} features.${why}`);
    }
    if (plan.upNext && this.upNext && setting !== 0) {
      // Every feature but the first: the lower-third airs as the one before it ends.
      const first = entries[0]?.block;
      const all = introSlots(entries, lineup, plan.padMinutes, 45_000).filter((b) => b !== first);
      upNextBlocks = setting === 'auto' ? all.filter(beforeRebuild) : all.slice(0, setting);
      if (!opts.write && upNextBlocks.length) notes.push(`An "Up next" lower-third will air as each feature ends (${upNextBlocks.length}) when this is written to Tunarr.`);
    }
    if (opts.write && (introBlocks.length || upNextBlocks.length)) {
      try {
        const made = await this.makeClips(channel, entries, items, introBlocks, upNextBlocks, notes, occ, now);
        introFiles = new Set([...made.intros.values()].map((m) => m.file));
        upNextFiles = new Set([...made.upNext.values()].map((m) => m.file));
        if (made.intros.size || made.upNext.size) ({ lineup, items } = assemble(entries, startTime, plan.padMinutes, made.intros, made.upNext));
      } catch (err) {
        notes.push(`Intros and up-next clips skipped: ${(err as Error).message}`);
      }
    }

    let written = false;
    if (opts.write) {
      await this.tunarr.setManualLineup(channel.id, lineup);
      written = true;
      if (padMs) {
        try {
          await this.tunarr.setChannelStartTime(channel.id, startTime);
        } catch (err) {
          notes.push(`Lineup saved, but the channel start time could not be moved, so programmes may not start on the ${plan.padMinutes}-minute marks (${(err as Error).message}).`);
        }
      }
      for (const it of items) if (it.kind === 'movie') state.history[it.programId] = it.start;
      if (this.intros && introFiles) await this.intros.prune(channel.id, introFiles).catch(() => 0);
      if (this.upNext && (upNextFiles || !plan.upNext)) await this.upNext.prune(channel.id, upNextFiles ?? new Set()).catch(() => 0);
      state.holds = mar.windows.length ? mar.windows : undefined;
      // Remember each show's place: what aired before now, and what this build booked.
      const nextShows: NonNullable<typeof state.shows> = {};
      for (const id of new Set([...Object.keys(shows), ...entries.filter((e) => e.film.kind === 'show').map((e) => e.film.id)])) {
        const after = resumeAfter({ id } as Film);
        nextShows[id] = { resumeAfter: after, booked: items.filter((it) => it.showId === id).map((it) => ({ e: it.programId, at: it.start })) };
      }
      state.shows = nextShows;
      state.lastRunAt = now;
      state.lastError = undefined;
      state.holiday = plan.holiday ? occ?.holiday.id ?? '' : undefined;
      state.lastLineup = { builtAt: now, method, theme, items, note: notes.join(' ') || undefined };
      await this.plans.save();
      console.log(`[programmer] ${channel.number} ${channel.name}: wrote ${items.length} programmes (${method})`);
    }

    return {
      channel: { id: channel.id, name: channel.name, number: channel.number },
      written,
      method,
      theme,
      eligible: eligible.length,
      excluded,
      hours: hoursOut,
      items,
      lineup,
      startTime,
      notes,
      moodRules: moodRuleText,
      nextRebuildAt,
      holiday: holiday?.info ?? null,
    };
  }

  /**
   * Renders host intros and up-next lower-thirds for the given blocks, then
   * finds them in Tunarr. Returns block -> clip for each kind.
   */
  private async makeClips(
    channel: TunarrChannel,
    entries: Entry[],
    items: PlannedItem[],
    introBlocks: number[],
    upNextBlocks: number[],
    notes: string[],
    occ: Occurrence | null,
    now: number,
  ): Promise<{ intros: Map<number, Intro>; upNext: Map<number, Intro> }> {
    const firstOf = (block: number) => entries.findIndex((e) => e.block === block);
    const introFiles = new Map<number, string>();
    const upFiles = new Map<number, string>();
    let failed = 0;
    for (const block of introBlocks) {
      const first = firstOf(block);
      const film = entries[first]!.film;
      const subject: IntroSubject = {
        film,
        programId: entries[first]!.id,
        start: items[first]!.start,
        channelName: channel.name,
        channelNumber: channel.number,
        marathon: entries[first]!.marathon,
        holiday: occ
          ? { name: occ.holiday.name, greeting: occ.holiday.greeting, onTheDay: items[first]!.start >= occ.day && items[first]!.start < occ.end }
          : undefined,
        episodes:
          film.kind === 'show'
            ? entries
                .filter((e) => e.block === block)
                .map((e) => film.episodes!.find((x) => x.id === e.id)!)
                .map((x) => ({ season: x.season, episode: x.episode, title: x.title }))
            : undefined,
      };
      try {
        introFiles.set(block, (await this.intros!.make(subject, channel.id)).file);
      } catch (err) {
        failed++;
        console.warn(`[intros] ${film.title}: ${(err as Error).message}`);
      }
    }
    if (failed) notes.push(`${failed} intro(s) could not be rendered and were left out.`);
    let upFailed = 0;
    for (const block of upNextBlocks) {
      const first = firstOf(block);
      const e = entries[first]!;
      const prev = entries[first - 1];
      const laterIdx = entries.findIndex((x) => x.block > block);
      const subject: UpNextSubject = {
        next: e.film,
        start: items[first]!.start,
        nextProgramId: e.id,
        prevProgramId: prev?.id,
        later: laterIdx >= 0 ? { title: entries[laterIdx]!.film.title, start: items[laterIdx]!.start } : undefined,
        marathon: e.marathon,
        channelName: channel.name,
        channelNumber: channel.number,
        episodes: e.film.kind === 'show' ? entries.filter((x) => x.block === block).length : undefined,
      };
      try {
        upFiles.set(block, (await this.upNext!.make(subject, channel.id, now)).file);
      } catch (err) {
        upFailed++;
        console.warn(`[up next] ${e.film.title}: ${(err as Error).message}`);
      }
    }
    if (upFailed) notes.push(`${upFailed} up-next clip(s) could not be rendered and were left out.`);
    if (!introFiles.size && !upFiles.size) return { intros: new Map(), upNext: new Map() };

    // Tunarr must scan the new files before a lineup can point at them. Both kinds live in the intros folder.
    const dir = (this.intros ?? this.upNext)!.tunarrDir;
    const source = await this.tunarr.ensureSource([dir]);
    await this.tunarr.scanAndWait(source.id, 120_000, this.scanPollMs);
    const fresh = (await this.tunarr.mediaSources()).find((s) => s.id === source.id) ?? source;
    const lib = fresh.libraries.find((l) => (l.externalKey ?? '').replace(/\/+$/, '') === dir);
    if (!lib) throw new Error(`Tunarr has no library for ${dir} yet`);
    const programs = await this.tunarr.libraryPrograms(lib.id);
    const byPath = new Map(programs.map((p) => [p.program?.externalId ?? '', p]));
    const find = (files: Map<number, string>, what: string) => {
      const out = new Map<number, Intro>();
      for (const [block, file] of files) {
        const p = byPath.get(`${dir}/${file}`);
        if (p && p.duration > 0) out.set(block, { id: p.id, durationMs: p.duration, file, title: entries.find((e) => e.block === block)!.film.title });
      }
      if (out.size < files.size) notes.push(`${files.size - out.size} ${what} were not found in Tunarr after the scan and were left out.`);
      return out;
    };
    return { intros: find(introFiles, 'intro(s)'), upNext: find(upFiles, 'up-next clip(s)') };
  }

  /** Whether the holiday a channel should play now differs from the one its last build played. */
  private holidayChanged(channelId: string, plan: Plan, now: number): boolean {
    const was = this.plans.state(channelId).holiday;
    if (was === undefined || !this.catalog) return false;
    const films = this.catalog.films.filter((f) => !ruleBreak(f, plan));
    return (this.holidayFor(plan, films, now).occ?.holiday.id ?? '') !== was;
  }

  /** Rebuilds every switched-on channel whose refresh time has passed. */
  async tick(now = Date.now()): Promise<void> {
    const ran: string[] = [];
    const errors: string[] = [];
    let channels: TunarrChannel[] = [];
    try {
      channels = await this.tunarr.channels();
    } catch (err) {
      this.lastTick = { at: now, ran, errors: [(err as Error).message] };
      return;
    }
    for (const ch of channels) {
      if (!this.plans.hasPlan(ch.id)) continue;
      const plan = this.plans.plan(ch.id);
      const state = this.plans.state(ch.id);
      // Holiday channels also rebuild the moment their holiday changes.
      const holidayChanged =
        plan.enabled && plan.holiday && this.cfg.programmer.enabled && state.lastRunAt !== undefined && this.holidayChanged(ch.id, plan, now);
      if (!isDue(plan, state.lastRunAt, now) && !holidayChanged) continue;
      // Never cut into a marathon that is on the air; rebuild once it ends.
      if (state.holds?.some(([a, b]) => now >= a && now < b)) continue;
      try {
        await this.build(ch.id, { write: true, now });
        ran.push(ch.name);
      } catch (err) {
        const msg = (err as Error).message;
        // Record the attempt so a broken channel is retried next period, not every tick.
        state.lastRunAt = now;
        state.lastError = msg;
        await this.plans.save().catch(() => {});
        errors.push(`${ch.name}: ${msg}`);
        console.warn(`[programmer] ${ch.name}: ${msg}`);
      }
    }
    this.lastTick = { at: now, ran, errors };
  }
}

type Entry = {
  block: number;
  film: Film;
  id: string;
  durationMs: number;
  item: Omit<PlannedItem, 'start'>;
  /** Marathon features: the time it is booked for (a break fills any gap before it). */
  fixedStart?: number;
  marathon?: PlannedItem['marathon'];
};

/**
 * Lays entries out as a Tunarr lineup starting at `startTime`. With padding,
 * a break runs until the first clock mark, and each programme is followed by
 * flex up to the next mark; Tunarr fills flex from the channel's filler.
 */
type Intro = { id: string; durationMs: number; file: string; title: string };

/**
 * Blocks (by index) that can take an intro: with padding, the break before
 * the block must be long enough for one; without padding any block can.
 */
export function introSlots(entries: Entry[], lineup: ManualLineupItem[], padMinutes: number, minMs = 30_000): number[] {
  const out: number[] = [];
  let entry = 0;
  for (let i = 0; i < lineup.length; i++) {
    const item = lineup[i]!;
    if (item.type !== 'content') continue;
    const e = entries[entry++]!;
    const firstOfBlock = entry === 1 || entries[entry - 2]!.block !== e.block;
    if (!firstOfBlock) continue;
    const prev = lineup[i - 1];
    if (padMinutes === 0 || (prev?.type === 'flex' && prev.duration >= minMs)) out.push(e.block);
  }
  return out;
}

export function assemble(entries: Entry[], startTime: number, padMinutes: number, intros?: Map<number, Intro>, upNext?: Map<number, Intro>) {
  const padMs = padMinutes * 60_000;
  const lineup: ManualLineupItem[] = [];
  const items: PlannedItem[] = [];
  let cursor = startTime;
  // Back-to-back breaks are one break, so clips can sit at its start and end.
  const pushFlex = (ms: number) => {
    const last = lineup[lineup.length - 1];
    if (last?.type === 'flex') last.duration += ms;
    else lineup.push({ type: 'flex', duration: ms });
  };
  const lead = leadMs(startTime, padMinutes);
  if (lead > 0) {
    pushFlex(lead);
    cursor += lead;
  }
  entries.forEach((e, k) => {
    const firstOfBlock = k === 0 || entries[k - 1]!.block !== e.block;
    if (firstOfBlock && e.fixedStart !== undefined && e.fixedStart - cursor >= 1000) {
      pushFlex(e.fixedStart - cursor);
      cursor = e.fixedStart;
    }
    const intro = firstOfBlock ? intros?.get(e.block) : undefined;
    const up = firstOfBlock && k > 0 ? upNext?.get(e.block) : undefined;
    const clipItem = (c: Intro, kind: 'intro' | 'upnext', start: number): PlannedItem => ({
      programId: c.id,
      kind,
      title: `${kind === 'intro' ? 'Host intro' : 'Up next'}: ${c.title}`,
      year: null,
      rating: null,
      minutes: Math.round(c.durationMs / 6000) / 10,
      start,
    });
    if (up) {
      const prev = lineup[lineup.length - 1];
      const need = up.durationMs + (intro && padMs ? intro.durationMs : 0) + 1000;
      if (prev?.type === 'flex' && prev.duration >= need) {
        // At the very start of the break, right as the last feature ends.
        const breakStart = cursor - prev.duration;
        lineup.pop();
        lineup.push({ type: 'content', id: up.id, duration: up.durationMs });
        lineup.push({ type: 'flex', duration: prev.duration - up.durationMs });
        items.push(clipItem(up, 'upnext', breakStart));
      } else if (!padMs) {
        lineup.push({ type: 'content', id: up.id, duration: up.durationMs });
        items.push(clipItem(up, 'upnext', cursor));
        cursor += up.durationMs;
      }
    }
    if (intro) {
      const prev = lineup[lineup.length - 1];
      if (!padMs && !(prev?.type === 'flex' && prev.duration >= intro.durationMs + 1000)) {
        lineup.push({ type: 'content', id: intro.id, duration: intro.durationMs });
        items.push(clipItem(intro, 'intro', cursor));
        cursor += intro.durationMs;
      } else if (prev?.type === 'flex' && prev.duration >= intro.durationMs + 1000) {
        // Sit at the end of the break, so the feature still starts on its mark.
        prev.duration -= intro.durationMs;
        lineup.push({ type: 'content', id: intro.id, duration: intro.durationMs });
        items.push(clipItem(intro, 'intro', cursor - intro.durationMs));
      }
    }
    lineup.push({ type: 'content', id: e.id, duration: e.durationMs });
    items.push({ ...e.item, start: cursor });
    const span = padMs ? Math.ceil(e.durationMs / padMs) * padMs : e.durationMs;
    if (span - e.durationMs >= 1000) pushFlex(span - e.durationMs);
    cursor += span;
  });
  return { lineup, items };
}

/** The break before the first start mark at or after `startTime`. */
export function leadMs(startTime: number, padMinutes: number): number {
  if (!padMinutes) return 0;
  const d = new Date(startTime);
  const minuteOfDay = d.getHours() * 60 + d.getMinutes();
  return ((padMinutes - (minuteOfDay % padMinutes)) % padMinutes) * 60_000;
}

/** `at`, moved to the end of any hold window it falls in. */
export function pastHolds(at: number | null, holds: [number, number][]): number | null {
  if (at === null) return null;
  let t = at;
  for (const [a, b] of [...holds].sort((x, y) => x[0] - y[0])) if (t >= a && t < b) t = b;
  return t;
}

export function defaultHours(plan: Plan): number {
  return plan.refresh === 'weekly' ? 8 * 24 : plan.refresh === 'daily' ? 48 : 72;
}

/** The latest scheduled rebuild moment at or before `now`, or null for manual. */
export function lastDueMoment(plan: Plan, now: number): number | null {
  if (plan.refresh === 'manual') return null;
  const d = new Date(now);
  d.setHours(plan.refreshHour, 0, 0, 0);
  if (plan.refresh === 'daily') {
    if (d.getTime() > now) d.setDate(d.getDate() - 1);
  } else {
    d.setDate(d.getDate() - ((d.getDay() - plan.refreshDay + 7) % 7));
    if (d.getTime() > now) d.setDate(d.getDate() - 7);
  }
  return d.getTime();
}

/** The next scheduled rebuild after `now`, or null for manual. */
export function nextDueMoment(plan: Plan, now: number): number | null {
  const last = lastDueMoment(plan, now);
  if (last === null) return null;
  const d = new Date(last);
  d.setDate(d.getDate() + (plan.refresh === 'weekly' ? 7 : 1));
  return d.getTime();
}

function describeTime(ms: number): string {
  return new Date(ms).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

export function isDue(plan: Plan, lastRunAt: number | undefined, now: number): boolean {
  if (!plan.enabled) return false;
  const moment = lastDueMoment(plan, now);
  return moment !== null && (lastRunAt ?? 0) < moment;
}

function orderFilms(films: Film[], plan: Plan, score: (f: Film) => number, rand: () => number): Film[] {
  const byTitle = (a: Film, b: Film) => a.title.localeCompare(b.title, undefined, { numeric: true });
  switch (plan.order) {
    case 'release':
      return [...films].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || byTitle(a, b));
    case 'title':
      return [...films].sort(byTitle);
    case 'random': {
      const out = [...films];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    }
    default:
      return flowOrder(films, score, rand);
  }
}

function trimTo(films: Film[], targetMs: number, slot: (f: Film) => number): Film[] {
  const out: Film[] = [];
  let total = 0;
  for (const f of films) {
    if (total >= targetMs) break;
    out.push(f);
    total += slot(f);
  }
  return out;
}
