import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { KOKORO_VOICES, SubwaveVoice, parseVoiceMap, pickVoice, splitForSpeech } from '../src/tts.js';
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
