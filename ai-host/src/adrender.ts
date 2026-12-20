// Renders a fake commercial: one designed scene per beat (adart.ts), timed to
// the voice so each caption is on screen while its line is spoken, joined
// with transitions that suit the look, with the look's overlays (wobbling
// price bursts, a blinking CALL NOW), a finish (VHS tape, camcorder, film
// grain) and the ducked music bed. Only filters in FFmpeg 5.x are used
// (xfade, rgbashift, drawgrid, noise), so the Debian image renders the same.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config } from './config.js';
import type { Beat, CardScript } from './scripts.js';
import { audioChains, clipSeconds, probeDuration, run, type RenderInput } from './render.js';
import { FONT_FILE, LOOK_ART, rasterize, type Effect } from './adart.js';

const XFADE = 0.45;

/** Beats for a script: its own, or made from its cards and voiceover (old scripts). */
export function beatsOf(script: CardScript): Beat[] {
  if (script.beats && script.beats.length >= 2) return script.beats;
  const captions = script.cards.slice(1).length ? script.cards.slice(1) : [script.subline, script.headline];
  const sentences = script.voiceover.match(/[^.!?]+[.!?]*\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? [script.voiceover];
  const n = Math.max(2, Math.min(captions.length + 1, sentences.length));
  const per = Math.ceil(sentences.length / n);
  return Array.from({ length: n }, (_, i) => ({
    say: sentences.slice(i * per, (i + 1) * per).join(' ') || ' ',
    caption: i === 0 ? script.subline : captions[i - 1] ?? script.headline,
  }));
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * Start times of each scene: each beat starts when its line starts (by word
 * count across the voice), scenes last at least 1.2 s and the last one at
 * least 2 s. Without a voice the scenes share the clip evenly.
 */
export function sceneStarts(beats: Beat[], voiceSeconds: number, D: number): number[] {
  const n = beats.length;
  let starts: number[];
  if (voiceSeconds > 0) {
    const total = beats.reduce((a, b) => a + Math.max(1, words(b.say)), 0);
    let acc = 0;
    starts = beats.map((b) => {
      const t = acc;
      acc += Math.max(1, words(b.say));
      return t === 0 ? 0 : 0.6 + (voiceSeconds * t) / total;
    });
  } else {
    starts = beats.map((_, i) => (D * i) / n);
  }
  const minLen = 1.2;
  const lastLen = 2;
  // Push forward so no scene is too short, then pull back from the end.
  for (let i = 1; i < n; i++) starts[i] = Math.max(starts[i]!, starts[i - 1]! + minLen);
  starts[n - 1] = Math.min(starts[n - 1]!, D - lastLen);
  for (let i = n - 2; i >= 1; i--) starts[i] = Math.min(starts[i]!, starts[i + 1]! - minLen);
  starts[0] = 0;
  return starts.map((t) => Math.round(Math.max(0, t) * 100) / 100);
}

function finish(effect: Effect, s: (n: number) => number): string {
  switch (effect) {
    case 'vhs':
      return (
        `rgbashift=rh=-${s(5)}:bh=${s(5)}:rv=${s(1)},noise=alls=6:allf=t,eq=saturation=1.22:contrast=1.05,` +
        `drawgrid=w=iw:h=${Math.max(2, s(4))}:t=1:c=black@0.16,vignette=PI/5`
      );
    case 'camcorder':
      return `noise=alls=4:allf=t,eq=saturation=1.3:contrast=1.06:gamma=1.04,vignette=PI/6`;
    case 'film':
      return `noise=alls=4:allf=t,vignette=PI/4,drawbox=x=0:y=0:w=iw:h=${s(110)}:color=black:t=fill,drawbox=x=0:y=ih-${s(110)}:w=iw:h=${s(110)}:color=black:t=fill`;
    case 'grain':
      return `noise=alls=3:allf=t`;
    default:
      return '';
  }
}

/** Renders a commercial script. Throws if the look can't be drawn (the caller falls back to render.ts). */
export async function renderAd(cfg: Config['clips'], input: RenderInput, rand = Math.random): Promise<{ seconds: number }> {
  const { script } = input;
  const art = LOOK_ART[script.look ?? 'infomercial'];
  const voiceSeconds = input.voicePath ? await probeDuration(input.voicePath) : 0;
  const D = clipSeconds('commercial', voiceSeconds, cfg.maxCommercialSeconds);
  const W = cfg.width;
  const H = cfg.height;
  const s = (n: number) => Math.max(1, Math.round((n * H) / 1080));
  const f2 = (n: number) => n.toFixed(2);

  const beats = beatsOf(script);
  const scenes = art.scenes(
    {
      brand: script.brand ?? script.headline,
      tagline: script.subline,
      product: script.product ?? script.cards[0] ?? script.headline,
      offer: script.offer,
      contact: script.contact,
      smallPrint: script.smallPrint,
      captions: beats.map((b) => b.caption),
    },
    rand,
  );
  const starts = sceneStarts(beats, voiceSeconds, D);
  const n = scenes.length;

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'ad-'));
  try {
    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    const bw = Math.round((W * 1.05) / 2) * 2;
    let idx = 0;
    const chains: string[] = [];
    // Scenes: each runs from its start to the next start, plus the overlap of the transition.
    const sceneIdx: number[] = [];
    const lens: number[] = [];
    for (let i = 0; i < n; i++) {
      const file = path.join(tmp, `scene${i}.png`);
      // Drawn 5% oversize so the drift below is a plain crop.
      await rasterize(scenes[i]!.svg, bw, file);
      const end = i === n - 1 ? D : starts[i + 1]! + XFADE;
      const len = Math.max(0.5, end - starts[i]!);
      lens.push(len);
      args.push('-framerate', '30', '-loop', '1', '-t', f2(len), '-i', file);
      sceneIdx.push(idx++);
    }
    type Ov = { idx: number; anim: string; t0: number; t1: number };
    const overlays: Ov[] = [];
    for (let i = 0; i < n; i++) {
      for (const [j, o] of scenes[i]!.overlays.entries()) {
        const file = path.join(tmp, `ov${i}-${j}.png`);
        await rasterize(o.svg, W, file);
        const t0 = starts[i]! + (i ? XFADE : 0.3);
        const t1 = i === n - 1 ? D : starts[i + 1]! + XFADE / 2;
        args.push('-framerate', '30', '-loop', '1', '-t', f2(t1 - t0), '-itsoffset', f2(t0), '-i', file);
        overlays.push({ idx: idx++, anim: o.anim, t0, t1 });
      }
    }
    const voiceIdx = input.voicePath ? idx++ : -1;
    if (input.voicePath) args.push('-i', input.voicePath);
    const bedIdx = input.bedPath ? idx++ : -1;
    if (input.bedPath) args.push('-i', input.bedPath);

    // A slow drift on every scene so nothing sits dead still.
    for (let i = 0; i < n; i++) {
      const x = i % 2 ? `(iw-ow)*(1-t/${f2(lens[i]!)})` : `(iw-ow)*t/${f2(lens[i]!)}`;
      chains.push(
        `[${sceneIdx[i]}:v]crop=${W}:${H}:x='${x}':y='(ih-oh)/2',setsar=1,fps=30,format=yuv420p,settb=AVTB[s${i}]`,
      );
    }
    let last = 's0';
    for (let i = 1; i < n; i++) {
      const tr = art.transitions[(i - 1) % art.transitions.length]!;
      chains.push(`[${last}][s${i}]xfade=transition=${tr}:duration=${XFADE}:offset=${f2(starts[i]!)}[x${i}]`);
      last = `x${i}`;
    }

    // Overlays: full-frame transparent layers, moved as a whole.
    for (const [k, o] of overlays.entries()) {
      const t0 = f2(o.t0);
      const t1 = f2(o.t1);
      let x = '0';
      let y = '0';
      let enable = `between(t,${t0},${t1})`;
      if (o.anim === 'wiggle') {
        // Drops in from above, then wobbles.
        x = `${s(7)}*sin(t*11)`;
        y = `${s(5)}*cos(t*9)-pow(max(0,1-(t-${t0})/0.35),3)*${s(500)}`;
      } else if (o.anim === 'blink') {
        enable = `between(t,${t0},${t1})*lt(mod(t-${t0},0.8),0.55)`;
      } else if (o.anim === 'drop') {
        y = `-pow(max(0,1-(t-${t0})/0.4),3)*${s(400)}`;
      }
      chains.push(`[${o.idx}:v]setsar=1,settb=AVTB[ov${k}]`);
      chains.push(`[${last}][ov${k}]overlay=x='${x}':y='${y}':enable='${enable}':eof_action=pass:format=auto[o${k}]`);
      last = `o${k}`;
    }

    const post: string[] = [];
    if (art.crawl && script.smallPrint) {
      // Pharma: the side effects race past along the bottom of the last scene.
      const p = path.join(tmp, 'crawl.txt');
      await writeFile(p, script.smallPrint.replace(/\s+/g, ' '));
      const t0 = starts[n - 1]! + 0.4;
      post.push(
        `drawtext=fontfile=${FONT_FILE.poppinsLight}:textfile=${p}:fontsize=${s(32)}:fontcolor=0x1d3557` +
          `:x='w-(t-${f2(t0)})*${s(430)}':y=${s(975)}-text_h/2:enable='gte(t,${f2(t0)})'`,
      );
    }
    const fx = finish(art.effect, s);
    if (fx) post.push(fx);
    post.push(`fade=t=in:st=0:d=0.3,fade=t=out:st=${f2(D - 0.45)}:d=0.45,format=yuv420p`);
    chains.push(`[${last}]${post.join(',')}[v]`);
    chains.push(...audioChains(voiceIdx, bedIdx, D));

    args.push(
      '-filter_complex', chains.join(';'),
      '-map', '[v]', '-map', '[a]',
      '-t', String(D),
      // Film grain is costly to encode; the cap keeps a grainy 30 s ad around 20 MB.
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', `${Math.round((5 * H) / 1080) + 1}M`, '-bufsize', '12M', '-r', '30', '-pix_fmt', 'yuv420p',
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
