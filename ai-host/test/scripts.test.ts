import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { ScriptWriter, extractJson, trimWords, templates } from '../src/scripts.js';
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
    brand: 'Sofasaurus', product: 'Dino Cushion', tagline: 'Roar into comfort.',
    cards: ['Extra fluffy', 'Prehistoric support'], disclaimer: 'Not a real dinosaur.',
    voiceover: 'Meet the Dino Cushion from Sofasaurus. Roar into comfort.',
  })));
  const s = await w.commercial([]);
  assert.equal(s.headline, 'Sofasaurus');
  assert.equal(s.cards[0], 'Dino Cushion');
  assert.equal(s.brand, 'Sofasaurus');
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
