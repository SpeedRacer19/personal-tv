// One generation pass: prune stale clips, work out what is short, write,
// voice and render new clips, then hand the folders to Tunarr.

import { holidayAt, type HolidayStore, type Occurrence } from './holidays.js';
import path from 'node:path';
import { unlink } from 'node:fs/promises';
import crypto from 'node:crypto';
import type { Config } from './config.js';
import type { Llm } from './llm.js';
import type { Tts } from './tts.js';
import { ScriptWriter, type CardScript, type ClipKind } from './scripts.js';
import { renderClip } from './render.js';
import { renderAd } from './adrender.js';
import { LOOK_ART } from './adart.js';
import { ClipStyleStore, type ClipStyle } from './clipstyles.js';
import { makeBed } from './music.js';
import { ClipStore, slug } from './store.js';
import { describeAirTime, promoCandidates, type PromoCandidate } from './promos.js';
import { TunarrClient, type GuideChannel } from './tunarr.js';

/** An upcoming programme, for station-ID tickers and backdrops. */
type Upcoming = { title: string; start: number; channelNumber: number; programId?: string };

export type PassResult = {
  startedAt: string;
  made: MadeClip[];
  pruned: number;
  failures: string[];
  tunarr: { synced: boolean; counts?: Record<ClipKind, number>; error?: string };
};

type Job = ({ kind: 'station-id'; holiday?: Occurrence } | { kind: 'commercial' } | { kind: 'promo'; subject: PromoCandidate }) & {
  /** A set style (test clips); otherwise one is picked from the enabled styles. */
  style?: ClipStyle;
};

export type MadeClip = { kind: ClipKind; file: string; seconds: number; style?: string };

export class Station {
  readonly store: ClipStore;
  readonly writer: ScriptWriter;
  readonly tunarr: TunarrClient;
  /** Clip styles (clip-styles.json, edited on the /styles page). */
  readonly styles: ClipStyleStore;
  lastPass: PassResult | null = null;
  private upcoming: Upcoming[] = [];
  private running: Promise<PassResult> | null = null;
  /** The holiday list, for day-of greeting IDs (set by index.ts). */
  holidays: HolidayStore | null = null;

  constructor(
    readonly cfg: Config,
    readonly llm: Llm,
    readonly tts: Tts,
    tunarr?: TunarrClient,
  ) {
    this.store = new ClipStore(cfg.clips.dir);
    this.writer = new ScriptWriter(cfg, llm);
    this.tunarr = tunarr ?? new TunarrClient(cfg.tunarr);
    this.styles = new ClipStyleStore(path.join(path.dirname(cfg.programmer.file), 'clip-styles.json'));
  }

  caps(): Record<ClipKind, number> {
    const c = this.cfg.clips;
    return { 'station-id': c.keepStationIds, commercial: c.keepCommercials, promo: c.keepPromos };
  }

  isRunning(): boolean {
    return this.running !== null;
  }

  /** Runs a pass, or joins the one already running. */
  pass(now = Date.now()): Promise<PassResult> {
    if (!this.running) {
      this.running = this.doPass(now).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async doPass(now: number): Promise<PassResult> {
    const result: PassResult = { startedAt: new Date(now).toISOString(), made: [], pruned: 0, failures: [], tunarr: { synced: false } };
    result.pruned = await this.store.prune(this.caps(), now);

    const jobs = await this.plan(now, result);
    for (const job of jobs) {
      try {
        const made = await this.make(job);
        result.made.push(made);
        console.log(`[station] made ${made.kind}: ${made.file} (${made.seconds}s)`);
      } catch (err) {
        const msg = `${job.kind}: ${(err as Error).message}`;
        result.failures.push(msg);
        console.warn(`[station] failed ${msg}`);
      }
    }
    // Making new clips can push a kind past its cap.
    result.pruned += await this.store.prune(this.caps(), now);

    if (this.cfg.tunarr.sync && (result.made.length || result.pruned || !this.lastPass?.tunarr.synced)) {
      try {
        result.tunarr.counts = await this.syncTunarr();
        result.tunarr.synced = true;
      } catch (err) {
        result.tunarr.error = (err as Error).message;
        console.warn(`[tunarr] sync failed: ${result.tunarr.error}`);
      }
    } else {
      result.tunarr.synced = this.lastPass?.tunarr.synced ?? false;
    }
    this.lastPass = result;
    return result;
  }

  /** What to make this pass, emptiest kinds first, capped per pass. */
  async plan(now: number, result: PassResult): Promise<Job[]> {
    const caps = this.caps();
    const want = {
      'station-id': Math.max(0, caps['station-id'] - this.store.ofKind('station-id').length),
      commercial: Math.max(0, caps.commercial - this.store.ofKind('commercial').length),
    };

    let subjects: PromoCandidate[] = [];
    const promoRoom = Math.max(0, caps.promo - this.store.ofKind('promo').length);
    this.upcoming = [];
    if (this.cfg.tunarr.sync && (promoRoom > 0 || want['station-id'] > 0)) {
      try {
        const s = this.cfg.schedule;
        const channels = await this.tunarr.guide(new Date(now), new Date(now + s.promoLookaheadHours * 3_600_000));
        this.upcoming = upcomingTitles(channels, now);
        if (promoRoom > 0) {
          subjects = promoCandidates(channels, {
            now,
            // A promo is generated now and may air any time until its show starts,
            // so only programmes at least one generation interval away qualify.
            minLeadMs: Math.max(60, s.intervalMinutes) * 60_000,
            maxLeadMs: s.promoLookaheadHours * 3_600_000,
            timeZone: this.cfg.station.timezone,
            locale: this.cfg.station.locale,
            onlyChannels: this.cfg.tunarr.promoChannels,
          })
            .filter((c) => !this.store.hasPromo(c.key))
            .slice(0, promoRoom);
        }
      } catch (err) {
        result.failures.push(`guide: ${(err as Error).message}`);
      }
    }

    // On a holiday's day(s), a few extra IDs carry its greeting; they expire when it ends.
    const greetings: Job[] = [];
    const per = this.cfg.clips.holidayStationIds;
    if (this.holidays && per > 0) {
      for (const occ of holidayAt(this.holidays.all(), now).today) {
        if (!occ.holiday.greeting) continue;
        const have = this.store.all().filter((r) => r.occasion === occasionKey(occ)).length;
        for (let i = have; i < per; i++) greetings.push({ kind: 'station-id', holiday: occ });
      }
    }

    const queues: Job[][] = [
      greetings,
      Array.from({ length: want['station-id'] }, () => ({ kind: 'station-id' as const })),
      Array.from({ length: want.commercial }, () => ({ kind: 'commercial' as const })),
      subjects.map((subject) => ({ kind: 'promo' as const, subject })),
    ];
    const jobs: Job[] = [];
    for (let i = 0; jobs.length < this.cfg.schedule.maxNewPerPass && queues.some((q) => i < q.length); i++) {
      for (const q of queues) if (q[i] && jobs.length < this.cfg.schedule.maxNewPerPass) jobs.push(q[i]!);
    }
    return jobs;
  }

  /** Ticker lines for a station ID: the next few titles, not ones already playing. */
  private upNext(now = Date.now()): { lines: string[]; pick?: Upcoming } {
    // Station IDs can air any time in the next hour or so, so tease what starts
    // later than that, and say when, so the line stays true.
    const later = this.upcoming.filter((u) => u.start - now >= 60 * 60_000).slice(0, 4);
    const lines = later.map(
      (u) => `${u.title} · ${describeAirTime(u.start, now, this.cfg.station.timezone, this.cfg.station.locale)} · CH ${u.channelNumber}`,
    );
    const withArt = this.upcoming.filter((u) => u.programId);
    const pick = withArt.length ? withArt[Math.floor(Math.random() * withArt.length)] : undefined;
    return { lines, pick };
  }

  /**
   * Makes one clip in a given style now (the "Make a test clip" button), then
   * trims to the caps and syncs Tunarr in the background.
   */
  async makeTest(styleId: string): Promise<MadeClip> {
    const style = this.styles.get(styleId);
    if (!style) throw new Error(`No clip style "${styleId}"`);
    if (style.kind === 'promo') throw new Error('Promos need an upcoming programme; they are made in the normal clip passes.');
    const made = await this.make({ kind: style.kind, style } as Job);
    void (async () => {
      await this.store.prune(this.caps());
      if (this.cfg.tunarr.sync) await this.syncTunarr();
    })().catch((e) => console.warn(`[tunarr] ${(e as Error).message}`));
    return made;
  }

  /** Writes (but doesn't voice or render) a script in a style, for the page's preview. */
  async sampleScript(styleId: string): Promise<CardScript> {
    const style = this.styles.get(styleId);
    if (!style) throw new Error(`No clip style "${styleId}"`);
    if (style.kind === 'commercial') return this.writer.commercial(this.store.recentAds(), style, this.styles.settings());
    if (style.kind === 'station-id') return this.writer.stationId(this.upNext().lines.map((l) => l.split(' · ')[0]!), '', style);
    return this.writer.promo({ title: 'Your Favourite Film', when: 'Tonight at 8:00 PM', channelName: 'Movies', channelNumber: 1, summary: 'A stand-in title for this preview.' }, style);
  }

  /** Deletes every clip of `kind` and starts a pass to make new ones. Returns how many went. */
  async replaceAll(kind: ClipKind): Promise<number> {
    const doomed = this.store.ofKind(kind);
    for (const r of doomed) await this.store.remove(r);
    await this.store.save();
    void this.pass().catch((e) => console.warn(`[station] pass after replace failed: ${(e as Error).message}`));
    return doomed.length;
  }

  async make(job: Job): Promise<MadeClip> {
    const id = crypto.randomBytes(4).toString('hex');
    const voiceTmp = path.join(this.store.tmpDir, `${id}.wav`);
    const videoTmp = path.join(this.store.tmpDir, `${id}.mp4`);
    const bedTmp = path.join(this.store.tmpDir, `${id}-bed.wav`);
    const backTmp = path.join(this.store.tmpDir, `${id}-back.img`);
    const posterTmp = path.join(this.store.tmpDir, `${id}-poster.img`);
    const art = this.cfg.clips.artwork && this.cfg.tunarr.sync;

    let script: CardScript;
    let backdrop: string | null = null;
    let poster: string | null = null;
    if (job.kind === 'station-id') {
      const { lines, pick } = this.upNext();
      const style = job.style ?? this.styles.pick('station-id');
      script = await this.writer.stationId(lines.map((l) => l.split(' · ')[0]!), job.holiday?.holiday.greeting, style);
      if (lines.length) script.ticker = lines;
      if (art && pick?.programId) {
        backdrop = await this.tunarr.artwork(pick.programId, 'fanart', ['landscape', 'thumbnail'], backTmp);
      }
    } else if (job.kind === 'commercial') {
      script = await this.writer.commercial(this.store.recentAds(), job.style ?? this.styles.pick('commercial'), this.styles.settings());
    } else {
      script = await this.writer.promo(job.subject, job.style ?? this.styles.pick('promo'));
      if (art && job.subject.programId) {
        [backdrop, poster] = await Promise.all([
          this.tunarr.artwork(job.subject.programId, 'fanart', ['landscape'], backTmp),
          this.tunarr.artwork(job.subject.programId, 'poster', ['thumbnail'], posterTmp),
        ]);
      }
    }

    try {
      let voice: string | null = null;
      try {
        // Voice per clip type: announcer for idents, trailer voice for promos, one per ad style.
        const role = script.voice || (script.kind === 'commercial' ? script.format ?? 'commercial' : script.kind);
        voice = await this.tts.speak(script.voiceover, voiceTmp, role);
      } catch (err) {
        // A clip with no voice is better than no clip.
        console.warn(`[tts] ${this.tts.label} failed, rendering without voice: ${(err as Error).message}`);
      }
      // The bed runs the whole clip; render.ts trims it to the final length.
      let bed: string | null = null;
      try {
        const mood = script.kind === 'commercial' && script.look ? LOOK_ART[script.look].music : undefined;
        await makeBed(script.kind, Math.max(32, this.cfg.clips.maxCommercialSeconds + 2), bedTmp, this.cfg.clips.musicDir, Math.random, mood);
        bed = bedTmp;
      } catch (err) {
        console.warn(`[music] no bed for this clip: ${(err as Error).message.slice(0, 200)}`);
      }
      const input = {
        script,
        stationName: this.cfg.station.name,
        voicePath: voice,
        bedPath: bed,
        backdropPath: backdrop,
        posterPath: poster,
        outPath: videoTmp,
      };
      let seconds: number;
      if (script.kind === 'commercial' && script.look) {
        try {
          ({ seconds } = await renderAd(this.cfg.clips, input));
        } catch (err) {
          // The designed looks need the bundled fonts and resvg; the plain look always works.
          console.warn(`[render] ${script.look} look failed, using the plain look: ${(err as Error).message.slice(0, 300)}`);
          ({ seconds } = await renderClip(this.cfg.clips, input));
        }
      } else {
        ({ seconds } = await renderClip(this.cfg.clips, input));
      }
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const label =
        job.kind === 'station-id' ? (job.holiday ? `Station ID - ${job.holiday.holiday.name}` : 'Station ID') : job.kind === 'commercial' ? `Ad - ${script.headline}` : `Promo - ${job.subject.title}`;
      const name = `${slug(label, 60)} ${stamp}-${id}.mp4`;
      const rec = await this.store.add(videoTmp, name, {
        kind: job.kind,
        createdAt: Date.now(),
        seconds,
        brand: script.brand,
        ...(script.kind === 'commercial' ? { product: script.product, topic: script.topic, area: script.area } : {}),
        style: script.styleName,
        ...(job.kind === 'promo' ? { expiresAt: job.subject.start, promoKey: job.subject.key } : {}),
        ...(job.kind === 'station-id' && job.holiday ? { expiresAt: job.holiday.end, occasion: occasionKey(job.holiday) } : {}),
      });
      return { kind: job.kind, file: rec.file, seconds, style: script.styleName };
    } finally {
      for (const f of [voiceTmp, videoTmp, bedTmp, backTmp, posterTmp]) await unlink(f).catch(() => undefined);
    }
  }

  async syncTunarr(): Promise<Record<ClipKind, number>> {
    console.log(`[tunarr] syncing clips with ${this.cfg.tunarr.url}`);
    const source = await this.tunarr.ensureSource();
    console.log('[tunarr] scanning the clips folder (can take a minute while other libraries scan)');
    await this.tunarr.scanAndWait(source.id);
    const base = this.cfg.tunarr.clipsPath.replace(/\/+$/, '');
    const present = new Set(this.store.all().map((r) => `${base}/${r.file}`));
    const counts = await this.tunarr.syncFillerLists(source, present);
    const found = Object.values(counts).reduce((a, b) => a + b, 0);
    if (present.size > 0 && found === 0) {
      // Tunarr answered but sees none of our files: almost always the clips
      // folder is not mounted into Tunarr at TUNARR_CLIPS_PATH, or the scan
      // has not finished. Fail so the next pass tries again.
      throw new Error(
        `Tunarr's "AI Host Clips" source holds none of our ${present.size} clips. ` +
          `Check that Tunarr mounts the same host folder at ${base} (try: docker exec <tunarr> ls ${base}), ` +
          'or wait for its library scan to finish.',
      );
    }
    console.log(`[tunarr] filler lists synced: ${JSON.stringify(counts)}`);
    return counts;
  }
}

/** Distinct upcoming content titles across channels, soonest first. */
export function upcomingTitles(channels: GuideChannel[], now: number): Upcoming[] {
  const out: Upcoming[] = [];
  const seen = new Set<string>();
  for (const ch of channels) {
    for (const p of ch.programs) {
      if (p.type !== 'content' || p.stop <= now) continue;
      const kind = p.program?.type;
      if (kind !== 'movie' && kind !== 'episode') continue;
      const title = (kind === 'episode' ? p.program?.show?.title : undefined) || p.program?.title || p.title;
      if (!title || seen.has(title)) continue;
      seen.add(title);
      out.push({ title, start: p.start, channelNumber: ch.number, programId: p.id });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function occasionKey(o: Occurrence): string {
  return `${o.holiday.id}:${o.day}`;
}
