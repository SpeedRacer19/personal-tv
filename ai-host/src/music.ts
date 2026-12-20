// Music under the voice. Two sources:
//   1. Your own tracks: drop royalty-free music into MUSIC_DIR (default
//      /music). A random file is used, from a random point, faded in and out.
//   2. A generated bed when there's no music folder: a short synth groove
//      (chords, arpeggio, bass, drums) whose tempo, key and mood depend on the
//      kind of clip. Far better than a plain tone, still no files to ship.

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { probeDuration, run } from './render.js';
import type { ClipKind } from './scripts.js';

const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wav']);

export async function listMusic(dir: string): Promise<string[]> {
  try {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
      if (entry.isFile() && AUDIO_EXT.has(path.extname(entry.name).toLowerCase())) {
        out.push(path.join(entry.parentPath ?? dir, entry.name));
      }
    }
    return out.sort();
  } catch {
    return [];
  }
}

type Mood = { bpm: number; minor: boolean; semitones: number; drums: boolean; arp: boolean };

const MOODS: Record<ClipKind, Mood[]> = {
  'station-id': [
    { bpm: 118, minor: false, semitones: 0, drums: true, arp: true },
    { bpm: 104, minor: false, semitones: 5, drums: false, arp: true },
  ],
  commercial: [
    { bpm: 128, minor: false, semitones: 2, drums: true, arp: true },
    { bpm: 122, minor: false, semitones: 7, drums: true, arp: true },
    { bpm: 96, minor: false, semitones: -3, drums: true, arp: false },
  ],
  promo: [
    { bpm: 90, minor: true, semitones: 0, drums: true, arp: true },
    { bpm: 100, minor: true, semitones: -2, drums: true, arp: false },
  ],
};

/** Beds for the commercial looks (adart.ts names one per look). */
export const NAMED_MOODS: Record<string, Mood> = {
  synth80s: { bpm: 132, minor: false, semitones: 2, drums: true, arp: true },
  hype: { bpm: 128, minor: false, semitones: 7, drums: true, arp: true },
  calm: { bpm: 84, minor: false, semitones: 5, drums: false, arp: true },
  luxe: { bpm: 72, minor: true, semitones: -3, drums: false, arp: false },
  minimal: { bpm: 100, minor: false, semitones: 0, drums: false, arp: true },
  folksy: { bpm: 108, minor: false, semitones: -5, drums: true, arp: false },
  serious: { bpm: 92, minor: true, semitones: -2, drums: true, arp: false },
};

// Chord roots (Hz, around C3) for two four-bar progressions: I–V–vi–IV and i–VI–III–VII.
const MAJOR = [
  [261.63, 329.63, 392.0],
  [196.0, 246.94, 293.66],
  [220.0, 261.63, 329.63],
  [174.61, 220.0, 261.63],
];
const MINOR = [
  [220.0, 261.63, 329.63],
  [174.61, 220.0, 261.63],
  [261.63, 329.63, 392.0],
  [196.0, 246.94, 293.66],
];

/** An ffmpeg aevalsrc expression for one channel of the generated bed. */
export function bedExpression(mood: Mood): string {
  const beat = 60 / mood.bpm;
  const bar = beat * 4;
  const k = Math.pow(2, mood.semitones / 12);
  const chords = (mood.minor ? MINOR : MAJOR).map((c) => c.map((f) => +(f * k).toFixed(2)));
  const b = `floor(mod(t,${(bar * 4).toFixed(4)})/${bar.toFixed(4)})`;
  // pick(i) → frequency of chord tone i for the current bar
  const pick = (i: number) =>
    `if(eq(${b},0),${chords[0]![i]},if(eq(${b},1),${chords[1]![i]},if(eq(${b},2),${chords[2]![i]},${chords[3]![i]})))`;
  const x = `mod(t,${bar.toFixed(4)})`;
  const padEnv = `min(1,${x}/0.25)*min(1,(${bar.toFixed(4)}-${x})/0.25)`;
  const pad = `0.05*${padEnv}*(sin(2*PI*${pick(0)}*t)+sin(2*PI*${pick(1)}*1.003*t)+sin(2*PI*${pick(2)}*0.997*t))`;
  const bass = `0.11*exp(-mod(t,${beat.toFixed(4)})*3)*(sin(2*PI*${pick(0)}/2*t)+0.3*sin(2*PI*${pick(0)}*t))`;
  const step = beat / 2;
  const n = `mod(floor(t/${step.toFixed(4)}),3)`;
  const arpF = `if(eq(${n},0),${pick(0)},if(eq(${n},1),${pick(1)},${pick(2)}))*2`;
  const arp = mood.arp
    ? `+0.045*min(1,mod(t,${step.toFixed(4)})/0.004)*exp(-mod(t,${step.toFixed(4)})*12)*sin(2*PI*${arpF}*t)`
    : '';
  const kb = `mod(t,${beat.toFixed(4)})`;
  const drums = mood.drums
    ? `+0.32*sin(2*PI*(45+90*exp(-${kb}*35))*${kb})*exp(-${kb}*9)` +
      `+0.05*(random(0)*2-1)*exp(-mod(t+${(beat / 2).toFixed(4)},${beat.toFixed(4)})*45)`
    : '';
  return `${pad}+${bass}${arp}${drums}`;
}

/**
 * Writes `seconds` of bed audio for `kind` to `outPath` (48 kHz stereo WAV)
 * and says where it came from.
 */
export async function makeBed(
  kind: ClipKind,
  seconds: number,
  outPath: string,
  musicDir: string,
  rand = Math.random,
  /** A NAMED_MOODS key for the generated bed. */
  moodName?: string,
): Promise<'music' | 'generated'> {
  const tracks = await listMusic(musicDir);
  const fadeOut = Math.max(0, seconds - 1.2).toFixed(2);
  if (tracks.length) {
    const track = tracks[Math.floor(rand() * tracks.length)]!;
    try {
      const len = await probeDuration(track);
      const start = len > seconds + 20 ? 10 + rand() * (len - seconds - 20) : 0;
      await run('ffmpeg', [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-ss', start.toFixed(2), '-i', track, '-t', String(seconds),
        '-af', `afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOut}:d=1.2,loudnorm=I=-20:TP=-3,aresample=48000,aformat=channel_layouts=stereo`,
        outPath,
      ]);
      return 'music';
    } catch (err) {
      console.warn(`[music] could not use ${path.basename(track)}: ${(err as Error).message.slice(0, 160)}`);
    }
  }
  const moods = MOODS[kind];
  const mood = (moodName && NAMED_MOODS[moodName]) || moods[Math.floor(rand() * moods.length)]!;
  const expr = bedExpression(mood);
  await run('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=48000:d=${seconds}`,
    '-af',
    `aecho=0.8:0.6:90|170:0.25|0.15,highpass=f=40,lowpass=f=9000,` +
      `afade=t=in:st=0:d=0.6,afade=t=out:st=${fadeOut}:d=1.2,alimiter=limit=0.8,aformat=channel_layouts=stereo`,
    outPath,
  ]);
  return 'generated';
}
