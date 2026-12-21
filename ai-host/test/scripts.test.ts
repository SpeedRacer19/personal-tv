import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { ScriptWriter, extractJson, trimWords, templates, fitBeats, FAKE_ADS, repeatedTopic, pickArea, AD_AREAS } from '../src/scripts.js';
import { builtInStyle, ClipStyleStore, newStyleId } from '../src/clipstyles.js';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Llm } from '../src/llm.js';

const cfg = loadConfig();
const fakeLlm = (reply: string | null): Llm => ({ label: 'fake', write: async () => reply });

test('extractJson tolerates fences and chatter', () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a":1}\n```'), { a: 1 });
  assert.equal(extractJson('no json here'), null);
});

test('trimWords cuts long voiceovers at a sentence end', () => {
  const t = trimWords('One two three. Four five six seven eight nine ten.', 5);
  assert.equal(t, 'One two three.');
});

test('commercial uses the model reply when valid', async () => {
  const w = new ScriptWriter(cfg, fakeLlm(JSON.stringify({
    premises: ['a', 'b', 'c'],
    brand: 'Sofasaurus', product: 'Dino Cushion', tagline: 'Roar into comfort.',
    beats: [
      { say: 'Is your couch too comfortable for a dinosaur?', caption: 'TOO COMFY?' },
      { say: 'Meet the Dino Cushion.', caption: 'DINO CUSHION' },
      { say: 'Sofasaurus. Roar into comfort.', caption: 'ROAR!' },
    ],
    disclaimer: 'Not a real dinosaur.',
  })));
  const s = await w.commercial([], builtInStyle('toy-80s'));
  assert.equal(s.headline, 'Sofasaurus');
  assert.equal(s.cards[0], 'Dino Cushion');
  assert.equal(s.brand, 'Sofasaurus');
  assert.equal(s.look, 'toy80s');
  assert.equal(s.voice, 'toy80s');
  assert.equal(s.styleName, '80s toy commercial');
  assert.equal(s.beats?.length, 3);
  assert.equal(s.voiceover, 'Is your couch too comfortable for a dinosaur? Meet the Dino Cushion. Sofasaurus. Roar into comfort.');
});

test('commercial still accepts the older cards + voiceover reply', async () => {
  const w = new ScriptWriter(cfg, fakeLlm(JSON.stringify({
    brand: 'Sofasaurus', product: 'Dino Cushion', tagline: 'Roar into comfort.',
    cards: ['Extra fluffy', 'Prehistoric support'], disclaimer: 'Not a real dinosaur.',
    voiceover: 'Meet the Dino Cushion from Sofasaurus. It is extra fluffy. Roar into comfort.',
  })));
  const s = await w.commercial([]);
  assert.equal(s.brand, 'Sofasaurus');
  assert.ok((s.beats?.length ?? 0) >= 2);
});

test('the prompt carries the style brief, ideas, house rules and the comedy rules', async () => {
  let prompt = '';
  const llm: Llm = { label: 'fake', write: async (_s, p) => ((prompt = p), null) };
  const style = { ...builtInStyle('toy-80s')!, ideas: 'Tax Return Rangers' };
  const s = await new ScriptWriter(cfg, llm).commercial([], style, { houseRules: 'No clowns.', commercialSeconds: 20 });
  assert.match(prompt, /Saturday-morning toy commercial/);
  assert.match(prompt, /Tax Return Rangers/);
  assert.match(prompt, /No clowns\./);
  assert.match(prompt, /Start from something TRUE/);
  assert.equal(s.look, 'toy80s', 'falls back to a template in the same style');
  assert.ok(FAKE_ADS['toy-80s']!.some((a) => a.brand === s.brand));
});

test('fitBeats drops middle beats first and keeps the call to action', () => {
  const beats = [
    { say: 'one two three four five', caption: 'a' },
    { say: 'six seven eight nine ten', caption: 'b' },
    { say: 'eleven twelve thirteen fourteen', caption: 'c' },
    { say: 'Buy it now', caption: 'd' },
  ];
  const out = fitBeats(beats, 13);
  assert.deepEqual(out.map((b) => b.caption), ['a', 'b', 'd']);
});

test('style store: weighted pick, edits, custom styles and reset', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'styles-'));
  try {
    const store = new ClipStyleStore(path.join(dir, 'clip-styles.json'));
    await store.load();
    assert.ok(store.ofKind('commercial').length >= 7);
    assert.equal(store.pick('commercial', () => 0)?.id, 'toy-80s');
    await store.put({ ...store.get('toy-80s')!, enabled: false });
    assert.notEqual(store.pick('commercial', () => 0)?.id, 'toy-80s');
    await store.put({ id: newStyleId('80s Toys!', store.all().map((s) => s.id)), kind: 'commercial', name: '80s Toys!', brief: 'x' });
    const again = new ClipStyleStore(store.file);
    await again.load();
    assert.equal(again.get('toy-80s')?.enabled, false);
    assert.equal(again.get('80s-toys')?.look, 'infomercial', 'new ads get a look');
    await again.remove('toy-80s');
    assert.equal(again.get('toy-80s')?.enabled, true, 'reset to built-in');
    await assert.rejects(again.put({ id: 'toy-80s', kind: 'promo', name: 'x' }));
    await again.setSettings({ houseRules: 'PG only' });
    assert.equal(again.settings().houseRules, 'PG only');
    assert.equal(again.settings().commercialSeconds, 25);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('commercial falls back to a template on bad output or a repeated brand', async () => {
  const bad = await new ScriptWriter(cfg, fakeLlm('lol')).commercial([]);
  assert.equal(bad.kind, 'commercial');
  assert.ok(bad.voiceover.length > 20);
  const repeat = await new ScriptWriter(cfg, fakeLlm(JSON.stringify({
    brand: 'Couchwell', product: 'x y', tagline: 'ab', cards: ['c'], disclaimer: '', voiceover: 'some words here',
  }))).commercial(['Couchwell']);
  assert.notEqual(repeat.brand, 'Couchwell');
});

test('no LLM still gives a station ID that names the station', async () => {
  const s = await new ScriptWriter(cfg, fakeLlm(null)).stationId();
  assert.equal(s.headline, cfg.station.name);
  assert.match(s.voiceover, new RegExp(cfg.station.name));
});

test('promo template names title, time and channel', () => {
  const p = templates.promo({ title: 'Seinfeld', when: 'Tonight at 8:00 PM', channelName: 'Sitcoms', channelNumber: 3 });
  assert.equal(p.voiceover, 'Coming up tonight at 8:00 PM: Seinfeld. Only on channel 3, Sitcoms.');
});

test('cloud providers without a key fall back to templates', async () => {
  const { createLlm, llmConfigProblem } = await import('../src/llm.js');
  const base = { model: '', baseUrl: '', apiKey: '', timeoutMs: 1000 };
  assert.match(llmConfigProblem({ ...base, provider: 'openai' })!, /LLM_API_KEY/);
  assert.equal(llmConfigProblem({ ...base, provider: 'openai', baseUrl: 'http://lmstudio:1234/v1' }), null);
  assert.match(llmConfigProblem({ ...base, provider: 'anthropic' })!, /LLM_API_KEY/);
  const llm = createLlm({ ...base, provider: 'openai' });
  assert.match(llm.label, /^templates only/);
  assert.equal(await llm.write('s', 'p'), null);
});

test('OpenAI voice without a key falls back to Piper', async () => {
  const { createTts } = await import('../src/tts.js');
  const tts = createTts({ ...cfg.tts, engine: 'openai', openaiApiKey: '', openaiBaseUrl: 'https://api.openai.com/v1' });
  assert.match(tts.label, /^piper/);
});

test('topic repeats are caught across wording', () => {
  const recent = [{ brand: 'Sheet Wrangler', product: 'The Sheet Wrangler', topic: 'folding fitted sheets' }];
  assert.ok(repeatedTopic('bed sheet corners', recent));
  assert.equal(repeatedTopic('tangled phone chargers', recent), undefined);
  assert.equal(repeatedTopic('', recent), undefined);
});

test('pickArea skips areas the recent ads used', () => {
  const used = AD_AREAS.slice(0, AD_AREAS.length - 1).map((area) => ({ area }));
  // Only the last half count, so the first half are free again; never a recent one.
  for (let i = 0; i < 20; i++) {
    const a = pickArea(used, Math.random);
    assert.ok(!used.slice(-Math.floor(AD_AREAS.length / 2)).some((u) => u.area === a));
  }
});

test('commercial prompt lists ads on air and an area, and retries a repeated subject', async () => {
  const prompts: string[] = [];
  const ad = (topic: string, brand: string) =>
    JSON.stringify({
      topic, brand, product: `${brand} Pro`, tagline: 'It works.',
      beats: [{ say: 'Hook line here.', caption: 'HOOK' }, { say: `${brand}. It works.`, caption: 'BUY' }],
    });
  const replies = [ad('bed sheet corners', 'Cornerly'), ad('lost TV remotes', 'Remotely')];
  const llm: Llm = { label: 'fake', write: async (_s, p) => (prompts.push(p), replies.shift() ?? null) };
  const s = await new ScriptWriter(cfg, llm, () => 0).commercial([{ brand: 'Sheet Wrangler', product: 'The Sheet Wrangler', topic: 'fitted sheets' }]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0]!, /already air on this station.*fitted sheets/);
  assert.match(prompts[0]!, new RegExp(`part of everyday life: ${AD_AREAS[0]}`));
  assert.match(prompts[1]!, /too close to an ad already on air/);
  assert.equal(s.brand, 'Remotely');
  assert.equal(s.topic, 'lost TV remotes');
  assert.equal(s.area, AD_AREAS[0]);
});

test('template fallback skips a template whose subject is already on air', () => {
  for (let i = 0; i < 10; i++) {
    const s = templates.commercial(cfg, [{ topic: 'fitted sheets' }], Math.random, builtInStyle('infomercial'));
    assert.notEqual(s.brand, 'Sheet Wrangler');
  }
});
