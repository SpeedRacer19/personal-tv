// One generation pass: prune stale clips, work out what is short, write,
// voice and render new clips, then hand the folders to Tunarr.

import path from 'node:path';
import { unlink } from 'node:fs/promises';
import crypto from 'node:crypto';
import type { Config } from './config.js';
import type { Llm } from './llm.js';
import type { Tts } from './tts.js';
import { ScriptWriter, type CardScript, type ClipKind } from './scripts.js';
import { renderClip } from './render.js';
import { ClipStore, slug } from './store.js';
import { promoCandidates, type PromoCandidate } from './promos.js';
import { TunarrClient } from './tunarr.js';

export type PassResult = {
  startedAt: string;
  made: { kind: ClipKind; file: string; seconds: number }[];
  pruned: number;
  failures: string[];
  tunarr: { synced: boolean; counts?: Record<ClipKind, number>; error?: string };
};

type Job = { kind: 'station-id' } | { kind: 'commercial' } | { kind: 'promo'; subject: PromoCandidate };

export class Station {
  readonly store: ClipStore;
  readonly writer: ScriptWriter;
  readonly tunarr: TunarrClient;
  lastPass: PassResult | null = null;
  private running: Promise<PassResult> | null = null;

  constructor(
    readonly cfg: Config,
    readonly llm: Llm,
    readonly tts: Tts,
    tunarr?: TunarrClient,
  ) {
    this.store = new ClipStore(cfg.clips.dir);
    this.writer = new ScriptWriter(cfg, llm);
    this.tunarr = tunarr ?? new TunarrClient(cfg.tunarr);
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
    if (promoRoom > 0 && this.cfg.tunarr.sync) {
      try {
        const s = this.cfg.schedule;
        const channels = await this.tunarr.guide(new Date(now), new Date(now + s.promoLookaheadHours * 3_600_000));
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
      } catch (err) {
        result.failures.push(`guide: ${(err as Error).message}`);
      }
    }

    const queues: Job[][] = [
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

  async make(job: Job): Promise<{ kind: ClipKind; file: string; seconds: number }> {
    let script: CardScript;
    if (job.kind === 'station-id') script = await this.writer.stationId();
    else if (job.kind === 'commercial') script = await this.writer.commercial(this.store.recentBrands());
    else script = await this.writer.promo(job.subject);

    const id = crypto.randomBytes(4).toString('hex');
    const voiceTmp = path.join(this.store.tmpDir, `${id}.wav`);
    const videoTmp = path.join(this.store.tmpDir, `${id}.mp4`);
    try {
      let voice: string | null = null;
      try {
        voice = await this.tts.speak(script.voiceover, voiceTmp);
      } catch (err) {
        // A clip with no voice is better than no clip.
        console.warn(`[tts] ${this.tts.label} failed, rendering without voice: ${(err as Error).message}`);
      }
      const { seconds } = await renderClip(this.cfg.clips, {
        script,
        stationName: this.cfg.station.name,
        voicePath: voice,
        outPath: videoTmp,
      });
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const label =
        job.kind === 'station-id' ? 'Station ID' : job.kind === 'commercial' ? `Ad - ${script.headline}` : `Promo - ${job.subject.title}`;
      const name = `${slug(label, 60)} ${stamp}-${id}.mp4`;
      const rec = await this.store.add(videoTmp, name, {
        kind: job.kind,
        createdAt: Date.now(),
        seconds,
        brand: script.brand,
        ...(job.kind === 'promo' ? { expiresAt: job.subject.start, promoKey: job.subject.key } : {}),
      });
      return { kind: job.kind, file: rec.file, seconds };
    } finally {
      await unlink(voiceTmp).catch(() => undefined);
      await unlink(videoTmp).catch(() => undefined);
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
