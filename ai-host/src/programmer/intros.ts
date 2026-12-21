// AI host intro segments: a short voiced card that airs right before a feature
// ("Tonight at 8: from 1979, a slow-burn classic..."), with trivia taken from
// the Plex/Jellyfin metadata Tunarr holds: year, director, cast, studio,
// rating, runtime, tagline. The programmer owns the lineup, so it places each
// intro exactly in the break before its feature instead of leaving it to
// Tunarr's random filler.
//
// Rendering reuses the station's clip renderer (render.ts), voice (tts.ts),
// music bed (music.ts) and Tunarr artwork, so intros share the promos' look:
// a drifting backdrop, the poster sliding in, a tag pill and the channel bug.

import crypto from 'node:crypto';
import { mkdir, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Llm } from '../llm.js';
import type { Tts } from '../tts.js';
import type { CardScript } from '../scripts.js';
import { renderClip } from '../render.js';
import { makeBed } from '../music.js';
import type { TunarrClient } from '../tunarr.js';
import { describeAirTime } from '../promos.js';
import type { Film } from './catalog.js';

export const INTROS_FOLDER = 'intros';

export type IntroSubject = {
  film: Film;
  /** Tunarr program id for artwork: the movie, or the block's first episode. */
  programId?: string;
  /** Air time of the feature (epoch ms). */
  start: number;
  /** Shows only: titles of the episodes in this block. */
  episodes?: { season: number; episode: number; title: string }[];
  channelName: string;
  channelNumber: number;
  /** Holiday channels: the holiday, and whether the feature airs on the day itself. */
  holiday?: { name: string; greeting: string; onTheDay: boolean };
  /** Marathon features: which marathon, and which part. */
  marathon?: { name: string; part: number; of: number };
};

const IntroSchema = z.object({
  headline: z.string().min(1).max(80).optional(),
  trivia: z.array(z.string().min(2).max(70)).max(3).default([]),
  voiceover: z.string().min(10).max(400),
});

/** Facts the host may use. Only metadata, so nothing is made up. */
export function factsFor(s: IntroSubject): string[] {
  const f = s.film;
  const facts: string[] = [];
  if (f.year) facts.push(`Year: ${f.year}`);
  if (f.directors.length) facts.push(`Directed by: ${f.directors.slice(0, 2).join(', ')}`);
  if (f.actors.length) facts.push(`Starring: ${f.actors.slice(0, 3).join(', ')}`);
  if (f.studios.length) facts.push(`Studio: ${f.studios[0]}`);
  if (f.genres.length) facts.push(`Genres: ${f.genres.slice(0, 3).join(', ')}`);
  if (f.rating) facts.push(`Rated: ${f.rating}`);
  if (f.kind === 'movie') facts.push(`Runtime: ${Math.round(f.durationMs / 60_000)} minutes`);
  if (s.episodes?.length) {
    facts.push(
      `Episodes tonight: ${s.episodes.map((e) => `S${e.season}E${e.episode}${e.title ? ` "${e.title}"` : ''}`).join('; ')}`,
    );
  }
  if (f.summary) facts.push(`About it: ${f.summary.replace(/\s+/g, ' ').slice(0, 500)}`);
  return facts;
}

/** On-screen trivia lines that need no AI. */
export function templateTrivia(f: Film): string[] {
  const lines: string[] = [];
  const by = f.directors[0] ? `Directed by ${f.directors[0]}` : f.studios[0] ? f.studios[0] : '';
  lines.push([f.year, by].filter(Boolean).join(' \u00b7 '));
  if (f.actors.length) lines.push(`Starring ${f.actors.slice(0, 2).join(' & ')}`);
  const meta = [f.rating, f.kind === 'movie' ? `${Math.round(f.durationMs / 60_000)} min` : '', f.genres.slice(0, 2).join(' / ')];
  lines.push(meta.filter(Boolean).join(' \u00b7 '));
  return lines.filter(Boolean).slice(0, 3);
}

/** "Happy Veterans Day from Personal TV!" on the day itself, else nothing. */
export function holidayGreeting(s: IntroSubject, stationName: string): string {
  const h = s.holiday;
  if (!h?.onTheDay) return '';
  return `${h.greeting || `Happy ${h.name}`} from ${stationName}!`;
}

export function templateVoiceover(s: IntroSubject, when: string, stationName = ''): string {
  const hello = holidayGreeting(s, stationName);
  const m = s.marathon;
  const lead = m ? `${m.part === 1 ? `Our ${m.name} marathon begins.` : `The ${m.name} marathon continues with part ${m.part} of ${m.of}.`} ` : '';
  const body = lead + plainVoiceover(s, when);
  return hello ? `${hello} ${body}` : body;
}

function plainVoiceover(s: IntroSubject, when: string): string {
  const f = s.film;
  if (f.kind === 'show') {
    const n = s.episodes?.length ?? 1;
    const ep = s.episodes?.[0];
    return `${when}, ${n > 1 ? `${n} back-to-back episodes of` : ''} ${f.title}${ep?.title ? `, starting with "${ep.title}"` : ''}. Stay right here.`
      .replace(/\s+/g, ' ')
      .replace(' ,', ',');
  }
  const from = f.year ? `from ${f.year}` : '';
  const by = f.directors[0] ? `${f.directors[0]}'s` : '';
  const star = f.actors[0] ? `, starring ${f.actors.slice(0, 2).join(' and ')}` : '';
  return `${when}: ${from ? `${from}, ` : ''}${by} ${f.title}${star}. Settle in. The feature starts now.`.replace(/\s+/g, ' ');
}

export class IntroMaker {
  constructor(
    private cfg: Config,
    private llm: Llm,
    private tts: Tts,
    private tunarr: TunarrClient | null = null,
  ) {}

  get dir(): string {
    return path.join(this.cfg.clips.dir, INTROS_FOLDER);
  }

  /** Where Tunarr sees the intros folder. */
  get tunarrDir(): string {
    return `${this.cfg.tunarr.clipsPath.replace(/\/+$/, '')}/${INTROS_FOLDER}`;
  }

  async script(s: IntroSubject): Promise<CardScript> {
    const { cfg } = this;
    const when = describeAirTime(s.start, s.start - 60_000, cfg.station.timezone, cfg.station.locale);
    const facts = factsFor(s);
    const reply = await this.llm.write(
      [
        `You are ${cfg.host.name}, the on-air host of "${cfg.station.name}", a personal TV station. ${cfg.host.persona}`,
        `Station tagline: ${cfg.station.tagline}`,
        'You introduce the next feature in a few warm, confident lines, like a classic TV movie host.',
        'Use ONLY the facts given: never invent awards, box office, quotes or behind-the-scenes stories.',
        'No spoilers beyond the summary. Answer with ONE JSON object only, no markdown fences.',
      ].join('\n'),
      [
        `Introduce ${s.film.kind === 'show' ? 'this TV show block' : 'this movie'}: "${s.film.title}". It starts ${when} on channel ${s.channelNumber} (${s.channelName}).`,
        ...facts,
        ...holidayLines(s, cfg.station.name),
        ...(s.marathon
          ? [`It is part ${s.marathon.part} of ${s.marathon.of} in the channel's ${s.marathon.name} marathon, shown in order. Say so${s.marathon.part === 1 ? ' and welcome viewers to the marathon' : ''}.`]
          : []),
        'Return {"headline": "max 7 words", "trivia": ["up to 3 short on-screen fact lines, max 8 words each"], "voiceover": "35 to 50 words, mention the title and one or two of the facts"}.',
      ].join('\n'),
      { purpose: 'intros' },
    );
    const parsed = reply ? IntroSchema.safeParse(extract(reply)) : null;
    const base = {
      kind: 'promo' as const,
      tag: s.marathon
        ? `${s.marathon.name} marathon \u00b7 ${s.marathon.part} of ${s.marathon.of}`.toUpperCase()
        : s.holiday
        ? (s.holiday.onTheDay ? s.holiday.greeting || `Happy ${s.holiday.name}` : `${s.holiday.name} feature`).toUpperCase()
        : s.film.kind === 'show' ? 'UP NEXT' : 'FEATURE PRESENTATION',
      subline: when,
      channelBug: `CH ${s.channelNumber} \u00b7 ${s.channelName.toUpperCase()}`,
      smallPrint: [cfg.station.name, cfg.station.tagline].filter(Boolean).join(' \u00b7 '),
    };
    if (parsed?.success) {
      // Make sure the day-of greeting is said even if the model left it out.
      const hello = holidayGreeting(s, cfg.station.name);
      const said = hello && parsed.data.voiceover.toLowerCase().includes((s.holiday!.greeting || s.holiday!.name).toLowerCase());
      return {
        ...base,
        headline: s.film.title,
        cards: parsed.data.trivia.length ? parsed.data.trivia : templateTrivia(s.film),
        voiceover: hello && !said ? `${hello} ${parsed.data.voiceover}` : parsed.data.voiceover,
      };
    }
    return { ...base, headline: s.film.title, cards: templateTrivia(s.film), voiceover: templateVoiceover(s, when, cfg.station.name) };
  }

  /** Renders one intro into the intros folder; returns its file name there and length. */
  async make(s: IntroSubject, channelId: string): Promise<{ file: string; seconds: number }> {
    await mkdir(path.join(this.dir, '.tmp'), { recursive: true });
    const script = await this.script(s);
    const id = crypto.randomBytes(4).toString('hex');
    const tmp = (ext: string) => path.join(this.dir, '.tmp', `${id}${ext}`);
    const [voiceTmp, videoTmp, bedTmp, backTmp, posterTmp] = ['.wav', '.mp4', '-bed.wav', '-back.img', '-poster.img'].map(tmp) as [string, string, string, string, string];
    try {
      let backdrop: string | null = null;
      let poster: string | null = null;
      if (this.tunarr && this.cfg.clips.artwork && s.programId) {
        [backdrop, poster] = await Promise.all([
          this.tunarr.artwork(s.programId, 'fanart', ['landscape'], backTmp),
          this.tunarr.artwork(s.programId, 'poster', ['thumbnail'], posterTmp),
        ]);
      }
      let voice: string | null = null;
      try {
        voice = await this.tts.speak(script.voiceover, voiceTmp, 'intro');
      } catch (err) {
        console.warn(`[intros] voice failed, rendering without it: ${(err as Error).message}`);
      }
      let bed: string | null = null;
      try {
        await makeBed('promo', 32, bedTmp, this.cfg.clips.musicDir);
        bed = bedTmp;
      } catch (err) {
        console.warn(`[intros] no music bed: ${(err as Error).message.slice(0, 200)}`);
      }
      const { seconds } = await renderClip(this.cfg.clips, {
        script,
        stationName: this.cfg.station.name,
        voicePath: voice,
        bedPath: bed,
        backdropPath: backdrop,
        posterPath: poster,
        outPath: videoTmp,
      });
      const file = `${prefix(channelId)}${slugify(s.film.title)}-${id}.mp4`;
      await rename(videoTmp, path.join(this.dir, file));
      return { file, seconds };
    } finally {
      for (const f of [voiceTmp, videoTmp, bedTmp, backTmp, posterTmp]) await unlink(f).catch(() => undefined);
    }
  }

  /** Deletes this channel's intro files that the current lineup no longer uses. */
  async prune(channelId: string, keep: Set<string>): Promise<number> {
    let removed = 0;
    let names: string[] = [];
    try {
      names = await readdir(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      if (!name.startsWith(prefix(channelId)) || keep.has(name)) continue;
      await unlink(path.join(this.dir, name)).catch(() => undefined);
      removed++;
    }
    return removed;
  }
}

const prefix = (channelId: string) => `intro-${channelId.slice(0, 8)}-`;

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'feature';
}

function extract(text: string): unknown {
  const t = text.replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(t.slice(a, b + 1));
  } catch {
    return null;
  }
}

/** Prompt lines for a holiday channel's intro. */
function holidayLines(s: IntroSubject, stationName: string): string[] {
  const h = s.holiday;
  if (!h) return [];
  return h.onTheDay
    ? [`It airs on ${h.name} itself, as part of the channel's ${h.name} programming. Open with "${h.greeting || `Happy ${h.name}`} from ${stationName}!"`]
    : [`It is part of the channel's ${h.name} programming, in the run-up to ${h.name}. You may mention that, briefly.`];
}
