// Turns a script plus a voice track into a short broadcast-style video clip
// with FFmpeg: an animated gradient background, the station bug, big title
// text, timed cards, and a quiet synth bed under the voice. Text goes in
// through drawtext's textfile= so no escaping of user or LLM text is needed.

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config } from './config.js';
import type { CardScript, ClipKind } from './scripts.js';

const PALETTES: Record<ClipKind, [string, string, string][]> = {
  'station-id': [
    ['0x1b1464', '0x6a0572', '0xff6f61'],
    ['0x0f2027', '0x203a43', '0x2c5364'],
    ['0x232526', '0x414345', '0xe94057'],
  ],
  commercial: [
    ['0xf7971e', '0xffd200', '0xff5e62'],
    ['0x11998e', '0x38ef7d', '0x0b8793'],
    ['0xee0979', '0xff6a00', '0xffb347'],
    ['0x4568dc', '0xb06ab3', '0x5f2c82'],
  ],
  promo: [
    ['0x141e30', '0x243b55', '0x00b4db'],
    ['0x200122', '0x6f0000', '0xc31432'],
  ],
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
export function wrap(text: string, maxChars: number): string {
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
  return lines.slice(0, 3).join('\n');
}

export type RenderInput = {
  script: CardScript;
  stationName: string;
  voicePath: string | null;
  outPath: string;
};

export async function renderClip(cfg: Config['clips'], input: RenderInput, rand = Math.random): Promise<{ seconds: number }> {
  const { script } = input;
  const voiceSeconds = input.voicePath ? await probeDuration(input.voicePath) : 0;
  const total = clipSeconds(script.kind, voiceSeconds, cfg.maxCommercialSeconds);
  const W = cfg.width;
  const H = cfg.height;
  const palettes = PALETTES[script.kind];
  const [c0, c1, c2] = palettes[Math.floor(rand() * palettes.length)]!;

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'clip-'));
  try {
    const files: Record<string, string> = {};
    const put = async (key: string, text: string) => {
      const p = path.join(tmp, `${key}.txt`);
      await writeFile(p, text);
      files[key] = p;
      return p;
    };

    const bold = cfg.fontFile;
    const regular = cfg.fontFileRegular;
    const s = (n: number) => Math.round((n * H) / 1080);
    const fade = (start: number, dur = 0.5) =>
      `alpha='if(lt(t,${start}),0,if(lt(t,${start + dur}),(t-${start})/${dur},if(gt(t,${total - 0.6}),max(0,(${total}-t)/0.6),1)))'`;

    const draws: string[] = [];
    // Station bug, top-left corner, always on.
    await put('bug', input.stationName.toUpperCase());
    draws.push(
      `drawtext=fontfile=${bold}:textfile=${files.bug}:fontsize=${s(34)}:fontcolor=white@0.85:x=${s(60)}:y=${s(50)}:box=1:boxcolor=black@0.25:boxborderw=${s(14)}`,
    );

    const headlineSize = script.kind === 'station-id' ? s(150) : s(110);
    await put('headline', wrap(script.headline, script.kind === 'station-id' ? 18 : 24));
    draws.push(
      `drawtext=fontfile=${bold}:textfile=${files.headline}:fontsize=${headlineSize}:fontcolor=white:line_spacing=${s(10)}` +
        `:x=(w-text_w)/2:y=(h-text_h)/2-${s(120)}:shadowcolor=black@0.45:shadowx=${s(4)}:shadowy=${s(4)}:${fade(0.3)}`,
    );

    if (script.subline) {
      await put('subline', wrap(script.subline, 46));
      draws.push(
        `drawtext=fontfile=${regular}:textfile=${files.subline}:fontsize=${s(56)}:fontcolor=white@0.95` +
          `:x=(w-text_w)/2:y=(h/2)+${s(10)}:shadowcolor=black@0.4:shadowx=${s(2)}:shadowy=${s(2)}:${fade(0.9)}`,
      );
    }

    // Cards share the middle of the clip, one after another, in a lower band.
    if (script.cards.length) {
      const startAt = Math.min(2, total * 0.2);
      const span = Math.max(1, total - startAt - 1.2);
      const each = span / script.cards.length;
      for (const [i, card] of script.cards.entries()) {
        const t0 = startAt + i * each;
        const t1 = t0 + each;
        await put(`card${i}`, wrap(card, 40));
        draws.push(
          `drawtext=fontfile=${bold}:textfile=${files[`card${i}`]}:fontsize=${s(62)}:fontcolor=black` +
            `:box=1:boxcolor=white@0.9:boxborderw=${s(22)}:x=(w-text_w)/2:y=h-${s(300)}` +
            `:enable='between(t,${t0.toFixed(2)},${t1.toFixed(2)})'`,
        );
      }
    }

    if (script.smallPrint) {
      await put('small', wrap(script.smallPrint, 90));
      draws.push(
        `drawtext=fontfile=${regular}:textfile=${files.small}:fontsize=${s(28)}:fontcolor=white@0.8` +
          `:x=(w-text_w)/2:y=h-${s(80)}:${fade(1.2)}`,
      );
    }

    const video =
      `gradients=s=${W}x${H}:c0=${c0}:c1=${c1}:c2=${c2}:n=3:speed=0.015:r=30:d=${total},` +
      `vignette=PI/5,` +
      draws.join(',') +
      `,fade=t=in:st=0:d=0.4,fade=t=out:st=${(total - 0.5).toFixed(2)}:d=0.5,format=yuv420p[v]`;

    // A soft major-chord pad as the bed, ducked well under the voice.
    const bed = `aevalsrc='0.05*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*0.25*t))+0.04*sin(2*PI*277.18*t)+0.035*sin(2*PI*329.63*t)':s=48000:d=${total},` +
      `afade=t=in:st=0:d=0.8,afade=t=out:st=${(total - 1).toFixed(2)}:d=1,aformat=channel_layouts=stereo[bed]`;

    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    let filter: string;
    if (input.voicePath) {
      args.push('-i', input.voicePath);
      filter =
        `${video};${bed};` +
        `[0:a]aresample=48000,aformat=channel_layouts=stereo,adelay=600|600,apad,atrim=0:${total},volume=1.6[vo];` +
        `[bed]volume=0.5[bedq];[vo][bedq]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.9[a]`;
    } else {
      filter = `${video};${bed};[bed]anull[a]`;
    }
    args.push(
      '-filter_complex', filter,
      '-map', '[v]', '-map', '[a]',
      '-t', String(total),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-r', '30', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
      '-movflags', '+faststart',
      input.outPath,
    );

    await mkdir(path.dirname(input.outPath), { recursive: true });
    await run('ffmpeg', args);
    return { seconds: total };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
