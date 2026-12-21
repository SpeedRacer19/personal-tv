// "Up next" lower-thirds: a short clip that airs the moment a feature ends,
// at the start of the break, with a lower-third naming what comes next and
// when ("UP NEXT · 9:00 PM · Aliens"), plus what follows it. It sits over the
// finished film's own backdrop, dimmed like end credits, so it reads as the
// station talking over the tail of the last movie.
//
// Tunarr can't lay a different graphic over each movie (its watermark is one
// fixed image per channel), so the lower-third airs as its own few seconds at
// the top of the break. The voice line is written from templates, not the
// LLM: it is short, costs nothing and never repeats a fact wrongly.

import crypto from 'node:crypto';
import { mkdir, mkdtemp, readdir, rename, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '../config.js';
import type { Tts } from '../tts.js';
import type { TunarrClient } from '../tunarr.js';
import { audioChains, probeDuration, run } from '../render.js';
import { makeBed } from '../music.js';
import { describeAirTime } from '../promos.js';
import { esc, fit, rasterize, text } from '../adart.js';
import { INTROS_FOLDER } from './intros.js';
import type { Film } from './catalog.js';

export type UpNextSubject = {
  /** What airs next, and when (epoch ms). */
  next: Film;
  start: number;
  /** Tunarr program id of the next feature (poster), and of the one just ended (backdrop). */
  nextProgramId?: string;
  prevProgramId?: string;
  /** The feature after it, for the "Later" line. */
  later?: { title: string; start: number };
  /** Set when the next feature is part of a marathon. */
  marathon?: { name: string; part: number; of: number };
  channelName: string;
  channelNumber: number;
  /** Shows only: how many episodes the block has. */
  episodes?: number;
};

export type UpNextScript = {
  tag: string;
  time: string;
  title: string;
  kicker: string;
  meta: string;
  later: string;
  bug: string;
  voiceover: string;
};

const ACCENT = '#e5a00d';
const MIN_SECONDS = 6;
const MAX_SECONDS = 12;

function clock(at: number, cfg: Config['station']): string {
  return new Intl.DateTimeFormat(cfg.locale || 'en-US', { timeZone: cfg.timezone, hour: 'numeric', minute: '2-digit' }).format(at);
}

function runtime(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60 ? `${m % 60}m` : ''}`.trim() : `${m}m`;
}

/** The on-screen words and the voice line. `rand` picks the phrasing. */
export function upNextScript(s: UpNextSubject, station: Config['station'], now: number, rand = Math.random): UpNextScript {
  const f = s.next;
  const time = clock(s.start, station);
  const when = describeAirTime(s.start, now, station.timezone, station.locale);
  const meta =
    f.kind === 'show'
      ? [s.episodes && s.episodes > 1 ? `${s.episodes} episodes` : '', f.rating, f.genres.slice(0, 2).join(' / ')]
      : [f.year ? String(f.year) : '', f.rating, runtime(f.durationMs), f.genres.slice(0, 2).join(' / ')];
  const m = s.marathon;
  const say = m
    ? m.part === 1
      ? `The ${m.name} marathon starts ${lower(when)} with ${f.title}. Stay right here.`
      : m.part === m.of
        ? `The ${m.name} marathon wraps up ${lower(when)}: ${f.title}, the last of ${m.of}.`
        : `The ${m.name} marathon rolls on. Part ${m.part} of ${m.of}, ${f.title}, ${lower(when)}.`
    : pickOne(
        [
          `Up next on ${s.channelName}: ${f.title}. ${when}.`,
          `Stay with us. ${when}, it's ${f.title}.`,
          `Don't go anywhere. ${f.title} is next, ${lower(when)}.`,
          `Coming up next: ${f.title}. ${when}, only on ${s.channelName}.`,
        ],
        rand,
      );
  return {
    tag: 'UP NEXT',
    time,
    title: f.title,
    kicker: m ? `${m.name} marathon \u00b7 part ${m.part} of ${m.of}`.toUpperCase() : '',
    meta: meta.filter(Boolean).join('  \u00b7  '),
    later: s.later ? `LATER  ${s.later.title} \u00b7 ${clock(s.later.start, station)}` : '',
    bug: `CH ${s.channelNumber} \u00b7 ${s.channelName.toUpperCase()}`,
    voiceover: say,
  };
}

const lower = (when: string) => when.charAt(0).toLowerCase() + when.slice(1);
const pickOne = <T>(xs: T[], rand: () => number): T => xs[Math.floor(rand() * xs.length) % xs.length]!;

/**
 * The lower-third as one full-frame transparent SVG in the 1920x1080 design
 * space. The poster (if any) is laid on by FFmpeg into the white frame drawn
 * here at POSTER.
 */
export const POSTER = { x: 90, y: 672, w: 216, h: 324 };

export function lowerThirdSvg(sc: UpNextScript, withPoster: boolean, stationName: string): { panel: string; bug: string } {
  const x0 = withPoster ? POSTER.x + POSTER.w + 44 : 110;
  const maxW = 1920 - x0 - 140;
  const title = fit(sc.title, { family: 'Anton' }, maxW, 92, 54, 2);
  const titleLh = 1.04;
  const titleH = title.size * titleLh * (title.lines.length - 1) + title.size * 0.74;
  const parts: string[] = [];
  // Rows from the bottom up, so the block always ends at the same line.
  const bottom = 992;
  let y = bottom;
  const later = sc.later ? fit(sc.later, { family: 'Poppins', weight: 600 }, maxW, 28, 20, 1) : null;
  if (later) {
    parts.push(text({ family: 'Poppins', weight: 600, fitted: later, x: x0, cy: y - 10, anchor: 'start', fill: '#ffffff', attrs: 'fill-opacity="0.62"', ls: 0.04 }));
    y -= 52;
  }
  const meta = sc.meta ? fit(sc.meta, { family: 'Poppins', weight: 300 }, maxW, 32, 22, 1) : null;
  if (meta) {
    parts.push(text({ family: 'Poppins', weight: 300, fitted: meta, x: x0, cy: y - 12, anchor: 'start', fill: '#ffffff' }));
    y -= 56;
  }
  parts.push(text({ family: 'Anton', fitted: title, x: x0, cy: y - titleH / 2, anchor: 'start', fill: '#ffffff', lh: titleLh, cap: 0.74 }));
  y -= titleH + 32;
  if (sc.kicker) {
    const k = fit(sc.kicker, { family: 'Poppins', weight: 600 }, maxW, 26, 18, 1);
    parts.push(text({ family: 'Poppins', weight: 600, fitted: k, x: x0, cy: y - 10, anchor: 'start', fill: ACCENT, ls: 0.08 }));
    y -= 46;
  }
  // The pill and the time on one row.
  const pillH = 50;
  const pillTop = y - pillH;
  const pillW = 190;
  parts.push(`<rect x="${x0}" y="${pillTop}" width="${pillW}" height="${pillH}" rx="8" fill="${ACCENT}"/>`);
  parts.push(
    `<text x="${x0 + pillW / 2}" y="${pillTop + pillH / 2 + 12}" font-family="Anton" font-size="34" letter-spacing="3" text-anchor="middle" fill="#101624">${esc(sc.tag)}</text>`,
  );
  parts.push(
    `<text x="${x0 + pillW + 22}" y="${pillTop + pillH / 2 + 12}" font-family="Poppins" font-weight="600" font-size="34" fill="#ffffff">${esc(sc.time)}</text>`,
  );
  const top = Math.min(pillTop, withPoster ? POSTER.y : pillTop) - 14;
  // Accent rule down the left of the text block.
  const rule = `<rect x="${x0 - 22}" y="${pillTop}" width="6" height="${bottom - pillTop}" rx="3" fill="${ACCENT}"/>`;
  const frame = withPoster
    ? `<rect x="${POSTER.x - 5}" y="${POSTER.y - 5}" width="${POSTER.w + 10}" height="${POSTER.h + 10}" rx="4" fill="#ffffff" fill-opacity="0.92"/>`
    : '';
  const shade =
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/>` +
    `<stop offset="0.45" stop-color="#000" stop-opacity="0.55"/><stop offset="1" stop-color="#000" stop-opacity="0.88"/></linearGradient></defs>` +
    `<rect x="0" y="${Math.max(0, top - 160)}" width="1920" height="${1080 - Math.max(0, top - 160)}" fill="url(#g)"/>`;
  const panel = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">${shade}${frame}${rule}${parts.join('')}</svg>`;
  const bugFit = fit(sc.bug, { family: 'Poppins', weight: 600 }, 700, 26, 18, 1);
  const stationFit = fit(stationName.toUpperCase(), { family: 'Poppins', weight: 300 }, 700, 20, 14, 1);
  const bug =
    `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">` +
    text({ family: 'Poppins', weight: 600, fitted: bugFit, x: 1830, cy: 82, anchor: 'end', fill: '#ffffff', attrs: 'fill-opacity="0.88"', ls: 0.06 }) +
    (stationName ? text({ family: 'Poppins', weight: 300, fitted: stationFit, x: 1830, cy: 116, anchor: 'end', fill: '#ffffff', attrs: 'fill-opacity="0.6"', ls: 0.12 }) : '') +
    `</svg>`;
  return { panel, bug };
}

export type UpNextRender = {
  script: UpNextScript;
  stationName: string;
  voicePath: string | null;
  bedPath: string | null;
  backdropPath: string | null;
  posterPath: string | null;
  outPath: string;
};

export function upNextSeconds(voiceSeconds: number): number {
  return voiceSeconds > 0 ? Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.ceil(voiceSeconds + 1.8))) : 7;
}

/** Renders the lower-third clip with FFmpeg. */
export async function renderUpNext(cfg: Config['clips'], input: UpNextRender): Promise<{ seconds: number }> {
  const W = cfg.width;
  const H = cfg.height;
  const s = (n: number) => Math.max(1, Math.round((n * H) / 1080));
  const f2 = (n: number) => n.toFixed(2);
  const voiceSeconds = input.voicePath ? await probeDuration(input.voicePath) : 0;
  const D = upNextSeconds(voiceSeconds);
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'upnext-'));
  try {
    const { panel, bug } = lowerThirdSvg(input.script, !!input.posterPath, input.stationName);
    const panelPng = path.join(tmp, 'panel.png');
    const bugPng = path.join(tmp, 'bug.png');
    await rasterize(panel, W, panelPng);
    await rasterize(bug, W, bugPng);

    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    let idx = 0;
    const backIdx = input.backdropPath ? idx++ : -1;
    if (input.backdropPath) args.push('-framerate', '30', '-loop', '1', '-t', String(D), '-i', input.backdropPath);
    const panelIdx = idx++;
    args.push('-framerate', '30', '-loop', '1', '-t', String(D), '-i', panelPng);
    const bugIdx = idx++;
    args.push('-framerate', '30', '-loop', '1', '-t', String(D), '-i', bugPng);
    const posterIdx = input.posterPath ? idx++ : -1;
    if (input.posterPath) args.push('-framerate', '30', '-loop', '1', '-t', String(D), '-i', input.posterPath);
    const voiceIdx = input.voicePath ? idx++ : -1;
    if (input.voicePath) args.push('-i', input.voicePath);
    const bedIdx = input.bedPath ? idx++ : -1;
    if (input.bedPath) args.push('-i', input.bedPath);

    const chains: string[] = [];
    if (backIdx >= 0) {
      // The finished film's backdrop, slowly pushing in, dimmed like end credits.
      const bw = Math.round((W * 1.12) / 2) * 2;
      const bh = Math.round((H * 1.12) / 2) * 2;
      chains.push(
        `[${backIdx}:v]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},` +
          `crop=${W}:${H}:x='(iw-ow)*t/${D}':y='(ih-oh)/2',setsar=1,eq=brightness=-0.12:saturation=0.85,vignette=PI/4,fps=30,format=yuv420p[bg]`,
      );
    } else {
      chains.push(`gradients=s=${W}x${H}:c0=0x0b1020:c1=0x1b2440:c2=0x2a1c08:n=3:speed=0.02:r=30:d=${D},vignette=PI/5,setsar=1,format=yuv420p[bg]`);
    }
    // Everything in the lower-third slides in from the left together, and drops away at the end.
    const t0 = 0.35;
    const slideX = `-pow(max(0,1-(t-${t0})/0.6),3)*${W}`;
    const outY = `pow(max(0,(t-${f2(D - 0.55)})/0.55),2)*${s(420)}`;
    let last = 'bg';
    if (posterIdx >= 0) {
      chains.push(`[${posterIdx}:v]scale=${s(POSTER.w)}:${s(POSTER.h)}:force_original_aspect_ratio=increase,crop=${s(POSTER.w)}:${s(POSTER.h)},setsar=1,settb=AVTB[po]`);
    }
    chains.push(`[${panelIdx}:v]setsar=1,settb=AVTB[pn]`);
    chains.push(`[${last}][pn]overlay=x='${slideX}':y='${outY}':format=auto[l1]`);
    last = 'l1';
    if (posterIdx >= 0) {
      chains.push(`[${last}][po]overlay=x='${s(POSTER.x)}${slideX}':y='${s(POSTER.y)}+${outY}':format=auto[l2]`);
      last = 'l2';
    }
    chains.push(`[${bugIdx}:v]setsar=1,format=rgba,fade=t=in:st=0.2:d=0.5:alpha=1,settb=AVTB[bug]`);
    chains.push(`[${last}][bug]overlay=0:0:format=auto,fade=t=in:st=0:d=0.4,fade=t=out:st=${f2(D - 0.4)}:d=0.4,format=yuv420p[v]`);
    chains.push(...audioChains(voiceIdx, bedIdx, D));
    args.push(
      '-filter_complex', chains.join(';'),
      '-map', '[v]', '-map', '[a]',
      '-t', String(D),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-r', '30', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
      '-movflags', '+faststart',
      input.outPath,
    );
    await mkdir(path.dirname(input.outPath), { recursive: true });
    await run('ffmpeg', args);
    return { seconds: D };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Makes the clips (into the intros folder, so one Tunarr scan finds both). */
export class UpNextMaker {
  constructor(
    private cfg: Config,
    private tts: Tts,
    private tunarr: TunarrClient | null = null,
    private rand: () => number = Math.random,
  ) {}

  get dir(): string {
    return path.join(this.cfg.clips.dir, INTROS_FOLDER);
  }

  get tunarrDir(): string {
    return `${this.cfg.tunarr.clipsPath.replace(/\/+$/, '')}/${INTROS_FOLDER}`;
  }

  async make(s: UpNextSubject, channelId: string, now = Date.now()): Promise<{ file: string; seconds: number }> {
    await mkdir(path.join(this.dir, '.tmp'), { recursive: true });
    const script = upNextScript(s, this.cfg.station, now, this.rand);
    const id = crypto.randomBytes(4).toString('hex');
    const tmp = (ext: string) => path.join(this.dir, '.tmp', `${id}${ext}`);
    const [voiceTmp, videoTmp, bedTmp, backTmp, posterTmp] = ['-un.wav', '-un.mp4', '-un-bed.wav', '-un-back.img', '-un-poster.img'].map(tmp) as [string, string, string, string, string];
    try {
      let backdrop: string | null = null;
      let poster: string | null = null;
      if (this.tunarr && this.cfg.clips.artwork) {
        const ends = s.prevProgramId ?? s.nextProgramId;
        [backdrop, poster] = await Promise.all([
          ends ? this.tunarr.artwork(ends, 'fanart', ['landscape'], backTmp) : null,
          s.nextProgramId ? this.tunarr.artwork(s.nextProgramId, 'poster', ['thumbnail'], posterTmp) : null,
        ]);
        // The next film's backdrop will do if the last one has none.
        if (!backdrop && s.nextProgramId && s.nextProgramId !== ends) backdrop = await this.tunarr.artwork(s.nextProgramId, 'fanart', ['landscape'], backTmp);
      }
      let voice: string | null = null;
      try {
        voice = await this.tts.speak(script.voiceover, voiceTmp, 'intro');
      } catch (err) {
        console.warn(`[up next] voice failed, rendering without it: ${(err as Error).message}`);
      }
      let bed: string | null = null;
      try {
        await makeBed('promo', MAX_SECONDS + 1, bedTmp, this.cfg.clips.musicDir, this.rand);
        bed = bedTmp;
      } catch (err) {
        console.warn(`[up next] no music bed: ${(err as Error).message.slice(0, 200)}`);
      }
      const { seconds } = await renderUpNext(this.cfg.clips, {
        script,
        stationName: this.cfg.station.name,
        voicePath: voice,
        bedPath: bed,
        backdropPath: backdrop,
        posterPath: poster,
        outPath: videoTmp,
      });
      const file = `${upNextPrefix(channelId)}${slugify(s.next.title)}-${id}.mp4`;
      await rename(videoTmp, path.join(this.dir, file));
      return { file, seconds };
    } finally {
      for (const f of [voiceTmp, videoTmp, bedTmp, backTmp, posterTmp]) await unlink(f).catch(() => undefined);
    }
  }

  /** Deletes this channel's up-next files the current lineup no longer uses. */
  async prune(channelId: string, keep: Set<string>): Promise<number> {
    let removed = 0;
    let names: string[] = [];
    try {
      names = await readdir(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      if (!name.startsWith(upNextPrefix(channelId)) || keep.has(name)) continue;
      await unlink(path.join(this.dir, name)).catch(() => undefined);
      removed++;
    }
    return removed;
  }
}

export const upNextPrefix = (channelId: string) => `upnext-${channelId.slice(0, 8)}-`;

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'feature';
}
