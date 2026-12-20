import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { KOKORO_VOICES, KokoroVoice, SubwaveVoice, createTts, parseVoiceMap, pickVoice, splitForSpeech } from '../src/tts.js';
import { probeDuration, run } from '../src/render.js';

test('splitForSpeech keeps chunks under the limit and pauses at sentence ends', () => {
  const text = 'Lost the remote again? Not anymore! ' + 'The Remote Finder beeps when you clap, under cushions, behind the couch, even in the fridge, and in places you never knew existed. '.repeat(2) + 'Wait for it...';
  const parts = splitForSpeech(text, 100);
  assert.ok(parts.every((p) => p.text.length <= 100), JSON.stringify(parts));
  assert.equal(parts.map((p) => p.text).join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' ').trim());
  assert.equal(parts[parts.length - 1]!.pause, 0);
  assert.ok(parts.some((p) => p.pause >= 0.3));
});

test('parseVoiceMap and pickVoice resolve overrides, families and defaults', () => {
  const map = parseVoiceMap('station-id=bm_george@0.9, commercial=pocket-tts:alba ,bad entry');
  assert.deepEqual(map['station-id'], { engine: undefined, voice: 'bm_george', speed: 0.9 });
  assert.deepEqual(map.commercial, { engine: 'pocket-tts', voice: 'alba', speed: 1 });
  assert.equal(pickVoice('station-id', map, KOKORO_VOICES, { voice: 'x', speed: 1 }).voice, 'bm_george');
  // Ad formats fall back to the "commercial" override before the built-in pick.
  assert.equal(pickVoice('luxury', map, KOKORO_VOICES, { voice: 'x', speed: 1 }).voice, 'alba');
  assert.equal(pickVoice('promo', {}, KOKORO_VOICES, { voice: 'x', speed: 1 }).voice, 'am_fenrir');
  assert.equal(pickVoice(undefined, {}, KOKORO_VOICES, { voice: 'x', speed: 1 }).voice, 'x');
});

test('subwave engine speaks sentence by sentence through the preview API and joins the parts', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tts-test-'));
  try {
    const tone = path.join(dir, 'tone.wav');
    await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=0.5', '-ar', '24000', tone]);
    const wav = await readFile(tone);
    const calls: { url: string; auth: string; body: Record<string, unknown> }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: (init.headers as Record<string, string>).Authorization!, body: JSON.parse(String(init.body)) });
      return new Response(wav, { headers: { 'content-type': 'audio/wav' } });
    }) as unknown as typeof fetch;
    const cfg = loadConfig().tts;
    Object.assign(cfg, { subwaveUrl: 'http://subwave', subwaveUser: 'admin', subwavePassword: 'pw', subwaveEngine: 'kokoro' });
    const sw = new SubwaveVoice(cfg, {}, fake);
    const out = path.join(dir, 'out.wav');
    await sw.speak('Coming up tonight. Heat! Only on channel five.', out, 'promo');
    assert.ok(calls.length >= 2);
    assert.equal(calls[0]!.url, 'http://subwave/api/settings/tts/preview');
    assert.equal(calls[0]!.auth, `Basic ${Buffer.from('admin:pw').toString('base64')}`);
    assert.deepEqual({ ...calls[0]!.body, text: undefined }, { engine: 'kokoro', voice: 'am_fenrir', speed: 0.95, lang: 'en-us', text: undefined });
    const d = await probeDuration(out);
    assert.ok(d > calls.length * 0.5, `joined ${d}s from ${calls.length} parts`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('subwave engine stops after a refused login instead of retrying', async () => {
  let calls = 0;
  const fake = (async () => {
    calls++;
    return new Response('{"error":"admin auth required"}', { status: 401, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const cfg = loadConfig().tts;
  Object.assign(cfg, { subwaveUser: 'admin', subwavePassword: 'wrong' });
  const sw = new SubwaveVoice(cfg, {}, fake);
  await assert.rejects(sw.speak('One. Two. Three.', path.join(os.tmpdir(), 'x.wav')), /refused the admin login/);
  await assert.rejects(sw.speak('Again.', path.join(os.tmpdir(), 'y.wav')), /refused the admin login/);
  assert.equal(calls, 1);
});

test('kokoro engine sends every sentence with its voice, speed, language and pause to the worker', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kokoro-'));
  try {
    // A stand-in for the venv's python: records the job and writes a tiny file.
    const fakePython = path.join(dir, 'python');
    await writeFile(
      fakePython,
      `#!/usr/bin/env node
let s = '';
process.stdin.on('data', (d) => (s += d)).on('end', () => {
  const fs = require('node:fs');
  fs.writeFileSync(${JSON.stringify(path.join(dir, 'job.json'))}, JSON.stringify({ args: process.argv.slice(2), model: process.env.KOKORO_MODEL, job: JSON.parse(s) }));
  fs.writeFileSync(JSON.parse(s).out, 'RIFF');
});
`,
    );
    await chmod(fakePython, 0o755);
    const cfg = loadConfig().tts;
    Object.assign(cfg, { kokoroPython: fakePython, kokoroScript: fakePython, kokoroModel: fakePython, kokoroVoicesFile: fakePython });
    const kv = new KokoroVoice(cfg, parseVoiceMap('tech=pocket-tts:alba'));
    const out = path.join(dir, 'out', 'pharma.wav');
    await kv.speak('Feel better today. Side effects may include dizziness and dry mouth.', out, 'pharma');
    const rec = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8'));
    assert.equal(rec.args[0], '-I');
    assert.equal(rec.model, fakePython);
    assert.equal(rec.job.out, out);
    assert.equal(rec.job.chunks.length, 2);
    assert.deepEqual(rec.job.chunks[0], { text: 'Feel better today.', voice: 'af_heart', speed: 1, lang: 'en-us', pause: 0.38 });
    assert.equal(rec.job.chunks[1].speed, 1.25); // side effects read fast
    assert.equal(rec.job.chunks[1].pause, 0);
    // A TTS_VOICES entry for another engine falls back to the built-in Kokoro voice.
    assert.equal(kv.plan('Think different.', 'tech')[0]!.voice, 'bm_george');
    assert.equal(kv.plan('Indulge.', 'luxury')[0]!.lang, 'en-gb');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('kokoro engine on the lite image says so and falls back to Piper', async () => {
  const cfg = loadConfig().tts;
  Object.assign(cfg, { engine: 'kokoro', kokoroPython: '/nonexistent/python', piperBinary: '/nonexistent/piper' });
  const tts = createTts(cfg);
  assert.match(tts.label, /kokoro.*Piper fallback/);
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => warnings.push(m);
  try {
    // Piper is missing here too, so the call fails, but only after the Kokoro warning.
    await assert.rejects(tts.speak('Hello there.', path.join(os.tmpdir(), 'never.wav'), 'promo'));
  } finally {
    console.warn = warn;
  }
  assert.match(warnings.join('\n'), /only in the all-in-one image/);
});

// Real synthesis when a Kokoro install is present (the :aio image, or a dev venv).
const realPython = process.env.KOKORO_TEST_PYTHON;
test('kokoro engine renders real speech', { skip: !realPython && 'set KOKORO_TEST_PYTHON to run' }, async () => {
  const cfg = loadConfig().tts;
  cfg.kokoroPython = realPython!;
  await access(cfg.kokoroModel);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kokoro-real-'));
  try {
    const out = path.join(dir, 'id.wav');
    await new KokoroVoice(cfg, {}).speak('You are watching Jaeger Picture Show. Step into the drift.', out, 'station-id');
    const secs = await probeDuration(out);
    assert.ok(secs > 2 && secs < 10, `duration ${secs}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
