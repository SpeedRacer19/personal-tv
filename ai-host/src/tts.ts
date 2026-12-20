// Text to speech. Engines (ElevenLabs is reachable through subwave with
// SUBWAVE_ENGINE=elevenlabs, using the key saved in Sub/Wave):
//   - kokoro: Kokoro bundled in the all-in-one image (:aio), run locally by
//     kokoro/speak.py with kokoro-onnx. Same voices and per-clip picks as the
//     Sub/Wave option, no Sub/Wave needed. Missing in the lite image.
//   - piper: the built-in CPU voice baked into the image. The wrapper is
//     adapted from Sub/Wave's controller/src/audio/piper.ts (MIT). Always the
//     fallback, so a clip never goes out silent.
//   - subwave: speaks through a Sub/Wave station's own engines (Kokoro,
//     PocketTTS, Chatterbox, its OpenAI/ElevenLabs voices) using the admin
//     voice-sample endpoint, POST /api/settings/tts/preview, which returns the
//     rendered audio. That endpoint takes at most 200 characters, so text is
//     spoken a sentence at a time and joined with short, natural pauses.
//   - openai: any OpenAI-compatible /audio/speech endpoint: OpenAI itself or a
//     self-hosted Kokoro-FastAPI.
//   - none: silent clips (useful for testing rendering).
//
// Each clip asks for a voice "role" (station-id, promo, intro, or the ad
// format), so station IDs get an announcer, promos a trailer voice, and each
// fake-ad style its own voice and pace. TTS_VOICES overrides any of them.

import { spawn } from 'node:child_process';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config.js';
import { retiredModelHint } from './llm.js';
import { run } from './render.js';

export type Tts = {
  label: string;
  /** Writes speech for `text` to `outPath` and returns the path, or null for no voice. */
  speak(text: string, outPath: string, role?: string): Promise<string | null>;
};

export type VoicePick = { engine?: string; voice: string; speed: number };

/**
 * Kokoro voices per role. Picked from Kokoro's better-graded voices: a warm
 * announcer for idents, a deeper trailer voice for promos, and a distinct
 * voice and pace for each fake-ad style.
 */
export const KOKORO_VOICES: Record<string, VoicePick> = {
  'station-id': { voice: 'am_michael', speed: 1.0 },
  promo: { voice: 'am_fenrir', speed: 0.95 },
  intro: { voice: 'am_michael', speed: 0.98 },
  commercial: { voice: 'af_heart', speed: 1.05 },
  infomercial: { voice: 'am_puck', speed: 1.12 },
  luxury: { voice: 'bf_emma', speed: 0.88 },
  retro: { voice: 'af_bella', speed: 1.1 },
  pharma: { voice: 'af_heart', speed: 1.0 },
  tech: { voice: 'bm_george', speed: 0.94 },
  local: { voice: 'af_aoede', speed: 1.02 },
  toy80s: { voice: 'am_fenrir', speed: 1.14 },
  lawyer: { voice: 'am_michael', speed: 0.96 },
};

/** Speaking style per role for OpenAI's gpt-4o-mini-tts. */
const OPENAI_STYLES: Record<string, string> = {
  'station-id': 'A warm, confident TV station announcer.',
  promo: 'A deep, dramatic movie-trailer narrator, building excitement.',
  intro: 'A friendly late-night host introducing the next feature.',
  infomercial: 'A loud, fast, over-excited late-night infomercial host.',
  luxury: 'A slow, hushed, breathy luxury perfume commercial voice.',
  retro: 'A cheesy, high-energy 1980s kids cereal commercial announcer.',
  pharma: 'A calm, reassuring pharmaceutical ad voice. Read the side effects quickly.',
  tech: 'A minimal, calm tech keynote voice with dramatic pauses.',
  local: 'A folksy, friendly small-town business owner.',
  toy80s: 'A wildly over-excited 1980s Saturday-morning toy commercial announcer, shouting with joy.',
  lawyer: 'A stern, serious daytime-TV injury lawyer looking straight into the camera.',
};

/** Parses TTS_VOICES: "role=voice", "role=voice@speed", "role=engine:voice@speed", comma separated. */
export function parseVoiceMap(spec: string): Record<string, VoicePick> {
  const out: Record<string, VoicePick> = {};
  for (const part of spec.split(',')) {
    const m = /^\s*([\w-]+)\s*=\s*(?:([\w-]+):)?([^@\s]+)\s*(?:@\s*([\d.]+))?\s*$/.exec(part);
    if (!m) continue;
    const speed = Number(m[4]);
    out[m[1]!.toLowerCase()] = { engine: m[2], voice: m[3]!, speed: Number.isFinite(speed) && speed > 0 ? speed : 1 };
  }
  return out;
}

/** The voice for a role: an override, then the built-in pick, then the role's family, then the default. */
export function pickVoice(role: string | undefined, overrides: Record<string, VoicePick>, defaults: Record<string, VoicePick>, fallback: VoicePick): VoicePick {
  const keys = role ? [role, ROLE_FAMILY[role] ?? ''].filter(Boolean) : [];
  for (const k of keys) if (overrides[k]) return overrides[k]!;
  for (const k of keys) if (defaults[k]) return defaults[k]!;
  return overrides.default ?? fallback;
}

const ROLE_FAMILY: Record<string, string> = {
  infomercial: 'commercial',
  luxury: 'commercial',
  retro: 'commercial',
  pharma: 'commercial',
  tech: 'commercial',
  local: 'commercial',
  toy80s: 'retro',
  lawyer: 'commercial',
};

/**
 * Splits text into chunks of at most `max` characters at sentence ends, then
 * commas, then spaces. Each chunk says how long a pause should follow it.
 */
export function splitForSpeech(text: string, max = 190): { text: string; pause: number }[] {
  const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?…]+(?:\.\.\.|[.!?…]+)?["')\]]*\s*/g) ?? [];
  const out: { text: string; pause: number }[] = [];
  const pauseAfter = (s: string) => (/(\.\.\.|…)\W*$/.test(s) ? 0.55 : /[!?]\W*$/.test(s) ? 0.32 : /\.\W*$/.test(s) ? 0.38 : 0.15);
  const pushPieces = (s: string) => {
    let rest = s.trim();
    while (rest.length > max) {
      let cut = rest.lastIndexOf(', ', max);
      if (cut < max / 3) cut = rest.lastIndexOf(' ', max);
      if (cut < 1) cut = max;
      out.push({ text: rest.slice(0, cut + 1).trim(), pause: 0.15 });
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) out.push({ text: rest, pause: pauseAfter(rest) });
  };
  for (const s of sentences) if (s.trim()) pushPieces(s);
  // Merge short neighbours so each request carries a natural phrase.
  const merged: { text: string; pause: number }[] = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last && last.text.length < 40 && last.text.length + c.text.length + 1 <= max && last.pause < 0.3) {
      last.text = `${last.text} ${c.text}`;
      last.pause = c.pause;
    } else merged.push({ ...c });
  }
  if (merged.length) merged[merged.length - 1]!.pause = 0;
  return merged;
}

/** Pharma ads read their side effects at speed, like the real thing. */
function chunkSpeed(role: string | undefined, text: string, speed: number): number {
  const fast = role === 'pharma' && /side effects|may include|do not take|talk to your/i.test(text) ? 1.25 : 1;
  return Math.round(speed * fast * 100) / 100;
}

export function createTts(cfg: Config['tts']): Tts {
  const overrides = parseVoiceMap(cfg.voices);
  const piper: Tts = { label: `piper (${path.basename(cfg.piperVoice)})`, speak: (t, o) => piperSpeak(cfg, t, o) };

  /** Wraps an engine so any failure falls back to Piper. */
  const withPiper = (label: string, speak: Tts['speak'], setting: string): Tts => {
    let hinted = false;
    return {
      label: `${label}, Piper fallback`,
      speak: async (t, o, role) => {
        try {
          return await speak(t, o, role);
        } catch (err) {
          const msg = (err as Error).message;
          console.warn(`[tts] ${label} failed (${msg.slice(0, 200)}); using Piper`);
          const hint = retiredModelHint(msg, setting);
          if (hint && !hinted) {
            hinted = true;
            console.warn(hint);
          }
          return piperSpeak(cfg, t, o);
        }
      },
    };
  };

  switch (cfg.engine) {
    case 'piper':
      return piper;

    case 'kokoro': {
      const kv = new KokoroVoice(cfg, overrides);
      return withPiper('kokoro (built in)', (t, o, r) => kv.speak(t, o, r), 'TTS_VOICES');
    }

    case 'subwave': {
      if (!cfg.subwaveUser || !cfg.subwavePassword) {
        console.warn('[tts] TTS_ENGINE=subwave needs SUBWAVE_USER and SUBWAVE_PASSWORD (the Sub/Wave admin login); using Piper');
        return piper;
      }
      const sw = new SubwaveVoice(cfg, overrides);
      return withPiper(`subwave (${cfg.subwaveUrl}, ${cfg.subwaveEngine})`, (t, o, r) => sw.speak(t, o, r), 'TTS_VOICES');
    }

    case 'openai': {
      if (!cfg.openaiApiKey && /api\.openai\.com/.test(cfg.openaiBaseUrl)) {
        console.warn('[tts] TTS_ENGINE=openai needs TTS_API_KEY for OpenAI; using the built-in Piper voice instead');
        return piper;
      }
      if (/api\.openai\.com/.test(cfg.openaiBaseUrl) && Date.now() < Date.parse('2027-01-07')) {
        console.warn(
          '[tts] Note: OpenAI shuts down its speech models (tts-1, tts-1-hd, gpt-4o-mini-tts) on 2027-01-06. ' +
            'After that the built-in Piper voice takes over automatically. A self-hosted Kokoro-FastAPI server keeps working.',
        );
      }
      // Kokoro-FastAPI speaks the same voice ids as Sub/Wave's Kokoro.
      const kokoro = /kokoro/i.test(cfg.openaiModel) || /:8880\b/.test(cfg.openaiBaseUrl);
      const fallback = { voice: cfg.openaiVoice, speed: 1 };
      return withPiper(
        `openai-compatible (${cfg.openaiModel}/${cfg.openaiVoice})`,
        (t, o, role) => openaiSpeak(cfg, t, o, pickVoice(role, overrides, kokoro ? KOKORO_VOICES : {}, fallback), role),
        'TTS_MODEL',
      );
    }

    default:
      return { label: 'none (silent clips)', speak: async () => null };
  }
}

/** Kokoro voice ids starting with b are British English. */
function kokoroLang(voice: string): string | undefined {
  if (/^b[fm]_/.test(voice)) return 'en-gb';
  if (/^a[fm]_/.test(voice)) return 'en-us';
  return undefined;
}

const CLOUD_PROVIDERS = new Set(['elevenlabs', 'openai', 'fish-audio']);

class SubwaveVoice {
  /** After a refused login, wait before trying again so Sub/Wave's lockout isn't tripped. */
  private blockedUntil = 0;
  private blockReason = '';

  constructor(
    private cfg: Config['tts'],
    private overrides: Record<string, VoicePick>,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private defaultsFor(engine: string): Record<string, VoicePick> {
    return engine === 'kokoro' ? KOKORO_VOICES : {};
  }

  async speak(text: string, outPath: string, role?: string): Promise<string> {
    if (Date.now() < this.blockedUntil) throw new Error(this.blockReason);
    if (!text.trim()) throw new Error('Empty TTS text');
    // Built-in picks are Kokoro voice ids, so they only apply when the engine is Kokoro.
    const pick = pickVoice(role, this.overrides, this.defaultsFor(this.cfg.subwaveEngine), { voice: '', speed: 1 });
    const engine = pick.engine ?? this.cfg.subwaveEngine;

    const dir = `${outPath}.parts`;
    await mkdir(dir, { recursive: true });
    try {
      const parts: { file: string; pause: number }[] = [];
      for (const [i, chunk] of splitForSpeech(text).entries()) {
        const speed = chunkSpeed(role, chunk.text, pick.speed);
        parts.push({ file: await this.request(engine, pick.voice, speed, chunk.text, path.join(dir, String(i))), pause: chunk.pause });
      }
      await joinWithPauses(parts, outPath);
      return outPath;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async request(engine: string, voice: string, speed: number, text: string, stem: string): Promise<string> {
    const auth = Buffer.from(`${this.cfg.subwaveUser}:${this.cfg.subwavePassword}`).toString('base64');
    const lang = engine === 'kokoro' ? kokoroLang(voice) : undefined;
    const res = await this.fetchImpl(`${this.cfg.subwaveUrl}/api/settings/tts/preview`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
        // Sub/Wave's console header: refusals come back as JSON, not a password prompt.
        'X-Subwave-Console': '1',
      },
      body: JSON.stringify({
        // "elevenlabs", "openai" or "fish-audio" mean Sub/Wave's cloud engine with that provider.
        engine: CLOUD_PROVIDERS.has(engine) ? 'cloud' : engine,
        ...(CLOUD_PROVIDERS.has(engine) ? { cloudProvider: engine } : {}),
        voice,
        speed: Math.round(speed * 100) / 100,
        text,
        ...(lang ? { lang } : {}),
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (res.status === 401 || res.status === 429) {
      // Each wrong password counts toward Sub/Wave's admin lockout: stop for a while.
      this.blockedUntil = Date.now() + 30 * 60_000;
      this.blockReason =
        res.status === 401
          ? 'Sub/Wave refused the admin login. Check SUBWAVE_USER and SUBWAVE_PASSWORD (paused 30 minutes so Sub/Wave does not lock you out)'
          : 'Sub/Wave has locked admin logins after failed attempts; paused 30 minutes';
      throw new Error(this.blockReason);
    }
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('audio/')) {
      let detail = (await res.text()).slice(0, 300);
      try {
        detail = (JSON.parse(detail) as { message?: string; error?: string }).message ?? detail;
      } catch {
        // keep raw text
      }
      throw new Error(`Sub/Wave ${engine} voice "${voice || 'default'}" → HTTP ${res.status}: ${detail}`);
    }
    const ext = /mpeg|mp3/.test(type) ? '.mp3' : /ogg/.test(type) ? '.ogg' : '.wav';
    const file = `${stem}${ext}`;
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
    return file;
  }
}

/**
 * Kokoro running inside this container (all-in-one image). Each clip spawns
 * kokoro/speak.py once with all its sentences; the model loads in under a
 * second and speaks at roughly half realtime on a 4-core CPU.
 */
class KokoroVoice {
  private checked: Promise<void> | null = null;

  constructor(
    private cfg: Config['tts'],
    private overrides: Record<string, VoicePick>,
  ) {}

  /** Fails once, clearly, when this image has no Kokoro (the lite image). */
  private ready(): Promise<void> {
    this.checked ??= Promise.all(
      [this.cfg.kokoroPython, this.cfg.kokoroScript, this.cfg.kokoroModel, this.cfg.kokoroVoicesFile].map((f) =>
        access(f).catch(() => {
          throw new Error(`${f} not found. Kokoro is only in the all-in-one image (personal-tv-ai-host:aio); this looks like the lite image`);
        }),
      ),
    ).then(() => undefined);
    return this.checked;
  }

  /** The job sent to speak.py: one entry per sentence, with voice, speed and pause. */
  plan(text: string, role?: string): { text: string; voice: string; speed: number; lang?: string; pause: number }[] {
    const pick = pickVoice(role, this.overrides, KOKORO_VOICES, { voice: 'af_heart', speed: 1 });
    // A TTS_VOICES entry for another engine (e.g. "promo=pocket-tts:alba") can't run here.
    const voice = pick.engine && pick.engine !== 'kokoro' ? (KOKORO_VOICES[role ?? '']?.voice ?? 'af_heart') : pick.voice;
    return splitForSpeech(text).map((c) => ({
      text: c.text,
      voice,
      speed: chunkSpeed(role, c.text, pick.speed),
      lang: kokoroLang(voice),
      pause: c.pause,
    }));
  }

  async speak(text: string, outPath: string, role?: string): Promise<string> {
    if (!text.trim()) throw new Error('Empty TTS text');
    await this.ready();
    await mkdir(path.dirname(outPath), { recursive: true });
    const job = JSON.stringify({ out: outPath, chunks: this.plan(text, role) });
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(this.cfg.kokoroPython, ['-I', this.cfg.kokoroScript], {
        env: { ...process.env, KOKORO_MODEL: this.cfg.kokoroModel, KOKORO_VOICES_FILE: this.cfg.kokoroVoicesFile },
      });
      let stderr = '';
      const timer = setTimeout(() => proc.kill('SIGKILL'), 300_000);
      proc.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on('close', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) return resolve();
        reject(new Error(`Kokoro exited ${code ?? signal}: ${stderr.trim().slice(-400)}`));
      });
      proc.stdin.end(job);
    });
    return outPath;
  }
}

/** Joins speech parts into one 24 kHz mono WAV with silence between them. */
export async function joinWithPauses(parts: { file: string; pause: number }[], outPath: string): Promise<void> {
  if (!parts.length) throw new Error('No speech to join');
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  for (const p of parts) args.push('-i', p.file);
  const chains: string[] = [];
  const labels: string[] = [];
  parts.forEach((p, i) => {
    const pad = p.pause > 0 ? `,apad=pad_dur=${p.pause.toFixed(2)}` : '';
    chains.push(`[${i}:a]aresample=24000,aformat=sample_fmts=s16:channel_layouts=mono${pad}[p${i}]`);
    labels.push(`[p${i}]`);
  });
  chains.push(`${labels.join('')}concat=n=${parts.length}:v=0:a=1[a]`);
  await mkdir(path.dirname(outPath), { recursive: true });
  await run('ffmpeg', [...args, '-filter_complex', chains.join(';'), '-map', '[a]', '-ar', '24000', '-ac', '1', outPath]);
}

async function piperSpeak(cfg: Config['tts'], text: string, outPath: string): Promise<string> {
  if (!text.trim()) throw new Error('Empty TTS text');
  await mkdir(path.dirname(outPath), { recursive: true });
  const args = ['--model', cfg.piperVoice, '--config', `${cfg.piperVoice}.json`, '--output_file', outPath];
  // Piper's length_scale is a duration multiplier (higher = slower); our speed is the inverse.
  if (cfg.piperSpeed > 0 && cfg.piperSpeed !== 1) args.push('--length_scale', String(1 / cfg.piperSpeed));
  // A short pause between sentences instead of Piper's default rush.
  args.push('--sentence_silence', '0.3');

  return new Promise((resolve, reject) => {
    const proc = spawn(cfg.piperBinary, args);
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Piper exited ${code}: ${stderr.slice(-500)}`));
      resolve(outPath);
    });
    proc.stdin.write(text);
    proc.stdin.end();
  });
}

async function openaiSpeak(cfg: Config['tts'], text: string, outPath: string, pick: VoicePick, role?: string): Promise<string> {
  const style = (role && OPENAI_STYLES[role]) || cfg.openaiInstructions;
  const res = await fetch(`${cfg.openaiBaseUrl.replace(/\/+$/, '')}/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cfg.openaiApiKey ? { Authorization: `Bearer ${cfg.openaiApiKey}` } : {}),
    },
    body: JSON.stringify({
      model: cfg.openaiModel,
      voice: pick.voice || cfg.openaiVoice,
      input: text,
      response_format: 'wav',
      ...(pick.speed !== 1 ? { speed: pick.speed } : {}),
      // gpt-4o-mini-tts takes a speaking style; other servers don't need it.
      ...(/^gpt-.*tts/.test(cfg.openaiModel) && style ? { instructions: style } : {}),
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, Buffer.from(await res.arrayBuffer()));
  return outPath;
}

/**
 * Speaks with exactly the configured engine, with no Piper fallback, so the
 * setup wizard's "Play a sample" shows the real engine or its real error.
 */
export async function speakStrict(cfg: Config['tts'], text: string, outPath: string, role = 'station-id'): Promise<string> {
  const overrides = parseVoiceMap(cfg.voices);
  switch (cfg.engine) {
    case 'piper':
      return piperSpeak(cfg, text, outPath);
    case 'kokoro':
      return new KokoroVoice(cfg, overrides).speak(text, outPath, role);
    case 'subwave':
      if (!cfg.subwaveUser || !cfg.subwavePassword) throw new Error('Sub/Wave needs its admin user and password');
      return new SubwaveVoice(cfg, overrides).speak(text, outPath, role);
    case 'openai': {
      if (!cfg.openaiApiKey && /api\.openai\.com/.test(cfg.openaiBaseUrl)) throw new Error('OpenAI voices need an API key');
      const kokoro = /kokoro/i.test(cfg.openaiModel) || /:8880\b/.test(cfg.openaiBaseUrl);
      return openaiSpeak(cfg, text, outPath, pickVoice(role, overrides, kokoro ? KOKORO_VOICES : {}, { voice: cfg.openaiVoice, speed: 1 }), role);
    }
    default:
      throw new Error('Voice is off (silent clips)');
  }
}

export { KokoroVoice, SubwaveVoice };
