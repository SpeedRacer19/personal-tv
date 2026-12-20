// Turns a script, a voice track and a music bed into a short broadcast-style
// video clip with FFmpeg. Each clip gets:
//   - a background: a slowly drifting, darkened backdrop of a real upcoming
//     title (from Tunarr/Plex artwork) or an animated gradient when there's none
//   - a poster that slides in (promos), a tag pill, a headline that slides in,
//     a channel bug, timed cards, and for station IDs a scrolling "up next" ticker
//   - for commercials, a look per ad format (infomercial, luxury, retro...)
//   - the music bed ducked under the voice with a sidechain compressor
// Text goes in through drawtext's textfile= so no escaping of user or LLM text
// is needed. Only expressions long supported by FFmpeg 5.x are animated
// (drawtext x/y/alpha, overlay x, crop x), so the Debian image renders the same.

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config } from './config.js';
import type { AdFormat, CardScript, ClipKind } from './scripts.js';

type Look = {
  /** Gradient colours used when there's no backdrop. */
  palette: [string, string, string];
  /** Pill, card and bar colour. */
  accent: string;
  /** Text colour on top of the accent. */
  onAccent: string;
  font: 'sans' | 'serif';
  grid?: boolean;
  flashOffer?: boolean;
  scrollSmallPrint?: boolean;
  centered?: boolean;
};

const KIND_LOOKS: Record<Exclude<ClipKind, 'commercial'>, Look[]> = {
  'station-id': [
    { palette: ['0x1b1464', '0x6a0572', '0xff6f61'], accent: '0xff6f61', onAccent: 'white', font: 'sans' },
    { palette: ['0x0f2027', '0x203a43', '0x2c5364'], accent: '0x00c6ff', onAccent: 'black', font: 'sans' },
    { palette: ['0x232526', '0x414345', '0xe94057'], accent: '0xe94057', onAccent: 'white', font: 'sans' },
  ],
  promo: [
    { palette: ['0x141e30', '0x243b55', '0x00b4db'], accent: '0x00b4db', onAccent: 'black', font: 'sans' },
    { palette: ['0x200122', '0x6f0000', '0xc31432'], accent: '0xffc300', onAccent: 'black', font: 'sans' },
  ],
};

const AD_LOOKS: Record<AdFormat, Look> = {
  infomercial: { palette: ['0xff0000', '0xff8c00', '0xffd200'], accent: '0xffea00', onAccent: 'black', font: 'sans', flashOffer: true, centered: true },
  luxury: { palette: ['0x000000', '0x1a1a1a', '0x3a2f1b'], accent: '0xd4af37', onAccent: 'black', font: 'serif', centered: true },
  retro: { palette: ['0x2b0057', '0xff00a0', '0x00e5ff'], accent: '0x00e5ff', onAccent: 'black', font: 'sans', grid: true, centered: true },
  pharma: { palette: ['0x1e3c72', '0x2a5298', '0x4fb3d9'], accent: '0xffffff', onAccent: '0x1e3a8a', font: 'sans', scrollSmallPrint: true },
  tech: { palette: ['0x000000', '0x111111', '0x2a2a2a'], accent: '0xffffff', onAccent: 'black', font: 'sans', centered: true },
  local: { palette: ['0x8e2de2', '0xf09819', '0xedde5d'], accent: '0xc0392b', onAccent: 'white', font: 'sans' },
};

const MIN_SECONDS: Record<ClipKind, number> = { 'station-id': 5, commercial: 12, promo: 8 };

export function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    let out = '';
    let err = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.stderr.on('data', (d) => (err += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.slice(-1200)}`)),
    );
  });
}

export async function probeDuration(file: string): Promise<number> {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  const d = Number(out.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`Could not read duration of ${file}`);
  return d;
}

/** How long the clip runs: the voice plus breathing room, within the kind's limits. */
export function clipSeconds(kind: ClipKind, voiceSeconds: number, maxCommercial: number): number {
  const wanted = voiceSeconds > 0 ? voiceSeconds + 1.6 : MIN_SECONDS[kind] + 2;
  const max = kind === 'commercial' ? maxCommercial : kind === 'promo' ? 20 : 12;
  return Math.round(Math.min(max, Math.max(MIN_SECONDS[kind], wanted)) * 10) / 10;
}

// Rough wrap so long lines stay on screen; drawtext has no wrapping of its own.
export function wrap(text: string, maxChars: number, maxLines = 3): string {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (line && (line + ' ' + w).length > maxChars) {
      lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, maxLines).join('\n');
}

export function lookFor(script: CardScript, rand = Math.random): Look {
  if (script.kind === 'commercial') return AD_LOOKS[script.format ?? 'infomercial'];
  const looks = KIND_LOOKS[script.kind];
  return looks[Math.floor(rand() * looks.length)]!;
}

export type RenderInput = {
  script: CardScript;
  /** Top-right bug when the script has no channel bug of its own. */
  stationName: string;
  voicePath: string | null;
  /** Music bed (see music.ts). Without one the clip has the voice only. */
  bedPath?: string | null;
  /** Wide image used as a drifting background. */
  backdropPath?: string | null;
  /** Tall image that slides in on the right (promos). */
  posterPath?: string | null;
  outPath: string;
};

/** Filter chains ending in [a]: the voice (from 0.6 s) over the bed, ducked by a sidechain. */
export function audioChains(voiceIdx: number, bedIdx: number, D: number): string[] {
  const chains: string[] = [];
  const fit = `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:${D}`;
  if (voiceIdx >= 0 && bedIdx >= 0) {
    chains.push(`[${voiceIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=600|600,apad,atrim=0:${D},volume=1.5,asplit=2[vo][sc]`);
    chains.push(`[${bedIdx}:a]${fit},volume=1.1[bed]`);
    chains.push(`[bed][sc]sidechaincompress=threshold=0.03:ratio=8:attack=15:release=400[duck]`);
    chains.push(`[vo][duck]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.9[a]`);
  } else if (voiceIdx >= 0) {
    chains.push(`[${voiceIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=600|600,apad,atrim=0:${D},volume=1.5,alimiter=limit=0.9[a]`);
  } else if (bedIdx >= 0) {
    chains.push(`[${bedIdx}:a]${fit},volume=1.8,alimiter=limit=0.9[a]`);
  } else {
    chains.push(`anullsrc=r=48000:cl=stereo,atrim=0:${D}[a]`);
  }
  return chains;
}

export async function renderClip(cfg: Config['clips'], input: RenderInput, rand = Math.random): Promise<{ seconds: number }> {
  const { script } = input;
  const voiceSeconds = input.voicePath ? await probeDuration(input.voicePath) : 0;
  const D = clipSeconds(script.kind, voiceSeconds, cfg.maxCommercialSeconds);
  const W = cfg.width;
  const H = cfg.height;
  const base = lookFor(script, rand);
  const accent = script.accent && /^#[0-9a-f]{6}$/i.test(script.accent) ? `0x${script.accent.slice(1)}` : null;
  const look = accent && script.kind !== 'commercial' ? { ...base, accent, palette: [base.palette[0], base.palette[1], accent] as [string, string, string] } : base;
  const s = (n: number) => Math.round((n * H) / 1080);
  const f2 = (n: number) => n.toFixed(2);

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'clip-'));
  try {
    let n = 0;
    const put = async (text: string) => {
      const p = path.join(tmp, `t${n++}.txt`);
      await writeFile(p, text);
      return p;
    };

    const bold = look.font === 'serif' ? cfg.fontFileSerif : cfg.fontFile;
    const regular = look.font === 'serif' ? cfg.fontFileSerif : cfg.fontFileRegular;
    const accent = look.accent;
    const outFade = `if(gt(t,${f2(D - 0.6)}),max(0,(${D}-t)/0.6),1)`;
    const alphaIn = (start: number, dur = 0.5) =>
      `alpha='if(lt(t,${f2(start)}),0,if(lt(t,${f2(start + dur)}),(t-${f2(start)})/${dur},${outFade}))'`;
    // Ease-out slide: offset px at `start`, 0 after `dur` seconds.
    const slide = (start: number, px: number, dur = 0.7) => `-pow(max(0,1-(t-${f2(start)})/${dur}),3)*${px}`;

    // ---- inputs -----------------------------------------------------------
    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    let idx = 0;
    const voiceIdx = input.voicePath ? idx++ : -1;
    if (input.voicePath) args.push('-i', input.voicePath);
    const bedIdx = input.bedPath ? idx++ : -1;
    if (input.bedPath) args.push('-i', input.bedPath);
    const backIdx = input.backdropPath ? idx++ : -1;
    if (input.backdropPath) args.push('-framerate', '30', '-loop', '1', '-t', String(D), '-i', input.backdropPath);
    const posterIdx = input.posterPath ? idx++ : -1;
    if (input.posterPath) args.push('-framerate', '30', '-loop', '1', '-t', String(D), '-i', input.posterPath);

    const chains: string[] = [];

    // ---- background -------------------------------------------------------
    if (backIdx >= 0) {
      const bw = Math.round(W * 1.18 / 2) * 2;
      const bh = Math.round(H * 1.18 / 2) * 2;
      const dir = rand() < 0.5;
      const x = dir ? `(iw-ow)*t/${D}` : `(iw-ow)*(1-t/${D})`;
      chains.push(
        `[${backIdx}:v]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},` +
          `crop=${W}:${H}:x='${x}':y='(ih-oh)/2',setsar=1,eq=brightness=-0.10:saturation=0.9,` +
          // Darken, and darken the text side more, in steps, for a soft panel.
          `drawbox=x=0:y=0:w=iw:h=ih:color=black@0.30:t=fill,` +
          `drawbox=x=0:y=0:w=iw*0.66:h=ih:color=black@0.16:t=fill,` +
          `drawbox=x=0:y=0:w=iw*0.56:h=ih:color=black@0.16:t=fill,` +
          `drawbox=x=0:y=0:w=iw*0.46:h=ih:color=black@0.16:t=fill,` +
          `vignette=PI/4,fps=30[bg0]`,
      );
    } else {
      const [c0, c1, c2] = look.palette;
      chains.push(
        `gradients=s=${W}x${H}:c0=${c0}:c1=${c1}:c2=${c2}:n=3:speed=0.02:r=30:d=${D},vignette=PI/5` +
          (look.grid ? `,drawgrid=w=${s(90)}:h=${s(90)}:t=${Math.max(1, s(2))}:c=${accent}@0.35` : '') +
          `,setsar=1[bg0]`,
      );
    }

    let bg = 'bg0';
    if (posterIdx >= 0) {
      const ph = Math.round((H * 0.72) / 2) * 2;
      const b = Math.max(2, s(6));
      chains.push(`[${posterIdx}:v]scale=-2:${ph},setsar=1,pad=iw+${2 * b}:ih+${2 * b}:${b}:${b}:color=white@0.9[poster]`);
      chains.push(
        `[bg0][poster]overlay=x='W-w-${s(120)}+pow(max(0,1-(t-0.2)/0.9),3)*W*0.6':y='(H-h)/2':eof_action=repeat[bg1]`,
      );
      bg = 'bg1';
    }

    // ---- text layout ------------------------------------------------------
    const draws: string[] = [];
    const leftAligned = posterIdx >= 0 || (backIdx >= 0 && script.kind !== 'commercial') || (script.kind === 'commercial' && !look.centered);
    const leftX = s(120);
    const xFor = (start: number, px = s(220)) =>
      leftAligned ? `x='${leftX}${slide(start, px)}'` : `x='(w-text_w)/2${slide(start, px)}'`;
    const textWidthChars = posterIdx >= 0 ? 0.55 : leftAligned ? 0.7 : 0.9;

    const headlineSize = script.kind === 'station-id' ? s(140) : s(112);
    const headlineChars = Math.max(8, Math.floor((W * textWidthChars) / (headlineSize * 0.62 * (W / H) * (H / W))));
    const headline = wrap(script.headline, Math.min(headlineChars, 22), 3);
    const headLines = headline.split('\n').length;
    const subSize = s(54);
    const subline = script.subline ? wrap(script.subline, Math.floor((W * textWidthChars) / (subSize * 0.55)), 2) : '';
    const subLines = subline ? subline.split('\n').length : 0;
    const tagSize = s(36);

    // Stack: tag, headline, accent bar, subline. Centred a bit above middle.
    const tagH = script.tag ? tagSize + s(28) + s(30) : 0;
    const headH = headLines * headlineSize * 1.12;
    const barH = s(10) + s(36);
    const subH = subLines * subSize * 1.25;
    const lowerReserve = s(300);
    let y = Math.max(s(110), Math.round((H - lowerReserve - (tagH + headH + barH + subH)) / 2 + s(40)));

    if (script.tag) {
      const p = await put(script.tag.toUpperCase());
      draws.push(
        `drawtext=fontfile=${cfg.fontFile}:textfile=${p}:fontsize=${tagSize}:fontcolor=${look.onAccent}` +
          `:box=1:boxcolor=${accent}@0.95:boxborderw=${s(14)}:${xFor(0.1, s(120))}:y=${y}:${alphaIn(0.1, 0.4)}`,
      );
      y += tagH;
    }

    {
      const p = await put(headline);
      draws.push(
        `drawtext=fontfile=${bold}:textfile=${p}:fontsize=${headlineSize}:fontcolor=white:line_spacing=${s(8)}` +
          `:${xFor(0.3)}:y=${y}:shadowcolor=black@0.55:shadowx=${s(4)}:shadowy=${s(4)}:${alphaIn(0.3)}`,
      );
      y += Math.round(headH);
    }

    // Accent bar under the headline (appears after the headline lands).
    {
      const barW = s(260);
      const bx = leftAligned ? `${leftX}` : `(iw-${barW})/2`;
      draws.push(
        `drawbox=x=${bx}:y=${y + s(8)}:w=${barW}:h=${s(10)}:color=${accent}@0.95:t=fill:enable='between(t,0.9,${f2(D - 0.5)})'`,
      );
      y += barH;
    }

    if (subline) {
      const p = await put(subline);
      draws.push(
        `drawtext=fontfile=${regular}:textfile=${p}:fontsize=${subSize}:fontcolor=white@0.96:line_spacing=${s(10)}` +
          `:${xFor(0.8, s(160))}:y=${y}:shadowcolor=black@0.5:shadowx=${s(2)}:shadowy=${s(2)}:${alphaIn(0.8)}`,
      );
    }

    // Channel bug, top right, always on.
    {
      const p = await put((script.channelBug ?? input.stationName).toUpperCase());
      draws.push(
        `drawtext=fontfile=${cfg.fontFile}:textfile=${p}:fontsize=${s(30)}:fontcolor=white@0.9` +
          `:x=w-text_w-${s(70)}:y=${s(56)}:box=1:boxcolor=black@0.35:boxborderw=${s(14)}`,
      );
    }

    // ---- lower band: cards, offer, contact -------------------------------
    const cardY = H - s(290);
    const hasOffer = script.kind === 'commercial' && Boolean(script.offer || script.contact);
    if (script.cards.length) {
      const startAt = Math.min(2.2, D * 0.2);
      const endAt = hasOffer ? D * 0.62 : D - 1;
      const each = Math.max(0.8, (endAt - startAt) / script.cards.length);
      for (const [i, card] of script.cards.entries()) {
        const t0 = startAt + i * each;
        const t1 = Math.min(D - 0.4, t0 + each);
        if (t0 >= D - 0.6) break;
        const p = await put(wrap(card, 38, 2));
        const x = leftAligned ? `'${leftX}${slide(t0, s(140), 0.4)}'` : `'(w-text_w)/2${slide(t0, s(140), 0.4)}'`;
        draws.push(
          `drawtext=fontfile=${bold}:textfile=${p}:fontsize=${s(58)}:fontcolor=${look.onAccent}` +
            `:box=1:boxcolor=${accent}@0.92:boxborderw=${s(20)}:x=${x}:y=${cardY}` +
            `:enable='between(t,${f2(t0)},${f2(t1)})'`,
        );
      }
    }
    if (hasOffer) {
      const t0 = D * 0.62;
      if (script.offer) {
        const p = await put(script.offer.toUpperCase());
        const enable = look.flashOffer
          ? `enable='gte(t,${f2(t0)})*lt(mod(t-${f2(t0)},0.9),0.65)+gte(t,${f2(t0 + 2.7)})'`
          : `enable='gte(t,${f2(t0)})'`;
        draws.push(
          `drawtext=fontfile=${bold}:textfile=${p}:fontsize=${s(76)}:fontcolor=${look.onAccent}` +
            `:box=1:boxcolor=${accent}@0.96:boxborderw=${s(22)}:x=${leftAligned ? leftX : '(w-text_w)/2'}:y=${cardY - s(20)}:${enable}`,
        );
      }
      if (script.contact) {
        const p = await put(script.contact);
        draws.push(
          `drawtext=fontfile=${bold}:textfile=${p}:fontsize=${s(52)}:fontcolor=white` +
            `:x=${leftAligned ? leftX : '(w-text_w)/2'}:y=${cardY + s(110)}:shadowcolor=black@0.6:shadowx=${s(3)}:shadowy=${s(3)}` +
            `:${alphaIn(t0 + 0.3, 0.3)}`,
        );
      }
    }

    // ---- bottom: ticker or small print -------------------------------------
    if (script.ticker?.length) {
      const band = s(78);
      const ty = H - band;
      const label = await put('UP NEXT');
      const text = await put(script.ticker.join('   •   '));
      draws.push(`drawbox=x=0:y=${ty}:w=iw:h=${band}:color=black@0.7:t=fill`);
      draws.push(
        `drawtext=fontfile=${cfg.fontFile}:textfile=${text}:fontsize=${s(36)}:fontcolor=white` +
          `:x='w-mod(t*${s(240)},w+text_w)':y=${ty}+(${band}-text_h)/2`,
      );
      draws.push(`drawbox=x=0:y=${ty}:w=${s(250)}:h=${band}:color=${accent}@1:t=fill`);
      draws.push(
        `drawtext=fontfile=${cfg.fontFile}:textfile=${label}:fontsize=${s(34)}:fontcolor=${look.onAccent}` +
          `:x=(${s(250)}-text_w)/2:y=${ty}+(${band}-text_h)/2`,
      );
      if (script.smallPrint) {
        const p = await put(script.smallPrint);
        draws.push(
          `drawtext=fontfile=${regular}:textfile=${p}:fontsize=${s(28)}:fontcolor=white@0.8:x=w-text_w-${s(70)}:y=${ty - s(56)}:${alphaIn(1.2)}`,
        );
      }
    } else if (script.smallPrint) {
      if (look.scrollSmallPrint) {
        // Pharma: the side effects race past along the bottom.
        const t0 = Math.max(1, D * 0.45);
        const p = await put(script.smallPrint.replace(/\s+/g, ' '));
        draws.push(
          `drawtext=fontfile=${cfg.fontFileRegular}:textfile=${p}:fontsize=${s(30)}:fontcolor=white` +
            `:box=1:boxcolor=0x1e3a8a@0.75:boxborderw=${s(10)}:x='w-(t-${f2(t0)})*${s(420)}':y=h-${s(80)}:enable='gte(t,${f2(t0)})'`,
        );
      } else {
        const p = await put(wrap(script.smallPrint, 90, 2));
        draws.push(
          `drawtext=fontfile=${cfg.fontFileRegular}:textfile=${p}:fontsize=${s(28)}:fontcolor=white@0.82` +
            `:x=${leftAligned ? leftX : '(w-text_w)/2'}:y=h-${s(84)}:${alphaIn(1.2)}`,
        );
      }
    }

    chains.push(
      `[${bg}]` + draws.join(',') +
        `,fade=t=in:st=0:d=0.4,fade=t=out:st=${f2(D - 0.5)}:d=0.5,format=yuv420p[v]`,
    );

    // ---- audio -------------------------------------------------------------
    chains.push(...audioChains(voiceIdx, bedIdx, D));

    args.push(
      '-filter_complex', chains.join(';'),
      '-map', '[v]', '-map', '[a]',
      '-t', String(D),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-r', '30', '-pix_fmt', 'yuv420p',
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
