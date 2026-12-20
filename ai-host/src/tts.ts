// Text to speech. Two engines:
//   - piper: the built-in CPU voice baked into the image. The wrapper is
//     adapted from Sub/Wave's controller/src/audio/piper.ts (MIT).
//   - openai: any OpenAI-compatible /audio/speech endpoint, which covers
//     OpenAI itself and self-hosted servers such as Kokoro-FastAPI.
// 'none' makes silent clips (useful for testing rendering without a voice).

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config.js';
import { retiredModelHint } from './llm.js';

export type Tts = {
  label: string;
  /** Writes speech for `text` to `outPath` and returns the path, or null for no voice. */
  speak(text: string, outPath: string): Promise<string | null>;
};

export function createTts(cfg: Config['tts']): Tts {
  switch (cfg.engine) {
    case 'piper':
      return { label: `piper (${path.basename(cfg.piperVoice)})`, speak: (t, o) => piperSpeak(cfg, t, o) };
    case 'openai':
      if (!cfg.openaiApiKey && /api\.openai\.com/.test(cfg.openaiBaseUrl)) {
        console.warn('[tts] TTS_ENGINE=openai needs TTS_API_KEY for OpenAI; using the built-in Piper voice instead');
        return createTts({ ...cfg, engine: 'piper' });
      }
      if (/api\.openai\.com/.test(cfg.openaiBaseUrl) && Date.now() < Date.parse('2027-01-07')) {
        console.warn(
          '[tts] Note: OpenAI shuts down its speech models (tts-1, tts-1-hd, gpt-4o-mini-tts) on 2027-01-06. ' +
            'After that the built-in Piper voice takes over automatically. A self-hosted Kokoro-FastAPI server keeps working.',
        );
      }
      let hinted = false;
      return {
        label: `openai-compatible (${cfg.openaiModel}/${cfg.openaiVoice}), Piper fallback`,
        // A clip should never go out silent: if the speech server fails, use Piper.
        speak: async (t, o) => {
          try {
            return await openaiSpeak(cfg, t, o);
          } catch (err) {
            const msg = (err as Error).message;
            console.warn(`[tts] speech server failed (${msg.slice(0, 160)}); using Piper`);
            const hint = retiredModelHint(msg, 'TTS_MODEL');
            if (hint && !hinted) {
              hinted = true;
              console.warn(hint);
            }
            return piperSpeak(cfg, t, o);
          }
        },
      };
    default:
      return { label: 'none (silent clips)', speak: async () => null };
  }
}

async function piperSpeak(cfg: Config['tts'], text: string, outPath: string): Promise<string> {
  if (!text.trim()) throw new Error('Empty TTS text');
  await mkdir(path.dirname(outPath), { recursive: true });
  const args = ['--model', cfg.piperVoice, '--config', `${cfg.piperVoice}.json`, '--output_file', outPath];
  // Piper's length_scale is a duration multiplier (higher = slower); our speed is the inverse.
  if (cfg.piperSpeed > 0 && cfg.piperSpeed !== 1) args.push('--length_scale', String(1 / cfg.piperSpeed));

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

async function openaiSpeak(cfg: Config['tts'], text: string, outPath: string): Promise<string> {
  const res = await fetch(`${cfg.openaiBaseUrl.replace(/\/+$/, '')}/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cfg.openaiApiKey ? { Authorization: `Bearer ${cfg.openaiApiKey}` } : {}),
    },
    body: JSON.stringify({
      model: cfg.openaiModel,
      voice: cfg.openaiVoice,
      input: text,
      response_format: 'wav',
      // gpt-4o-mini-tts takes a speaking style; other servers don't need it.
      ...(/^gpt-.*tts/.test(cfg.openaiModel) && cfg.openaiInstructions ? { instructions: cfg.openaiInstructions } : {}),
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, Buffer.from(await res.arrayBuffer()));
  return outPath;
}
