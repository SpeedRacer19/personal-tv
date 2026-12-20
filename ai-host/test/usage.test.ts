import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TokenBudget, cleanLimits } from '../src/usage.js';
import { createLlm } from '../src/llm.js';

const NONE = { dailyTokens: 0, monthlyTokens: 0, maxOutputTokens: 0 };

test('no limits never blocks', () => {
  const b = new TokenBudget(null, NONE);
  b.record('clips', 1_000_000, 1_000_000);
  assert.equal(b.blockReason(1_000_000), null);
});

test('daily limit blocks once used + estimate passes it, and resets the next day', () => {
  let now = Date.UTC(2026, 11, 20, 10);
  const b = new TokenBudget(null, { ...NONE, dailyTokens: 1000 }, 'UTC', () => now);
  b.record('clips', 600, 100);
  assert.equal(b.usedToday(), 700);
  assert.equal(b.blockReason(200), null);
  assert.match(b.blockReason(400) ?? '', /daily token limit/);
  now += 24 * 3600_000;
  assert.equal(b.usedToday(), 0);
  assert.equal(b.blockReason(400), null);
});

test('monthly limit sums the days of the month in the station time zone', () => {
  let now = Date.UTC(2026, 11, 1, 3);
  const b = new TokenBudget(null, { ...NONE, monthlyTokens: 5000 }, 'Asia/Bangkok', () => now);
  b.record('programmer', 3000, 500);
  now += 24 * 3600_000;
  b.record('intros', 1000, 200);
  assert.equal(b.usedThisMonth(), 4700);
  assert.match(b.blockReason(400) ?? '', /monthly token limit/);
  // 2026-12-31 18:00 UTC is already 1 January in Bangkok: a new month.
  now = Date.UTC(2026, 11, 31, 18);
  assert.equal(b.usedThisMonth(), 0);
  const s = b.summary();
  assert.equal(s.day, '2027-01-01');
});

test('day keys follow the station time zone', () => {
  const t = Date.UTC(2026, 11, 20, 18); // 01:00 on the 21st in Bangkok
  assert.equal(new TokenBudget(null, NONE, 'Asia/Bangkok', () => t).dayKey(), '2026-12-21');
  assert.equal(new TokenBudget(null, NONE, 'UTC', () => t).dayKey(), '2026-12-20');
});

test('cleanLimits keeps good numbers and falls back on junk', () => {
  const base = { dailyTokens: 5, monthlyTokens: 6, maxOutputTokens: 7 };
  assert.deepEqual(cleanLimits({ dailyTokens: '20000', monthlyTokens: -3, maxOutputTokens: 'x' }, base), {
    dailyTokens: 20000,
    monthlyTokens: 6,
    maxOutputTokens: 7,
  });
  assert.deepEqual(cleanLimits({ dailyTokens: '' }, base), base);
});

test('limits saved on the page win over env, survive a restart, and can be reset', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'usage-'));
  const file = path.join(dir, 'llm-usage.json');
  try {
    const env = { dailyTokens: 100, monthlyTokens: 0, maxOutputTokens: 0 };
    const a = new TokenBudget(file, env);
    await a.load();
    assert.equal(a.fromPage, false);
    await a.setLimits({ dailyTokens: 50000, maxOutputTokens: 1500 });
    a.record('clips', 10, 5);
    const b = new TokenBudget(file, env);
    await new Promise((r) => setTimeout(r, 50));
    await b.load();
    assert.deepEqual(b.limits(), { dailyTokens: 50000, monthlyTokens: 0, maxOutputTokens: 1500 });
    assert.equal(b.usedToday(), 15);
    await b.resetLimits();
    assert.deepEqual(b.limits(), env);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).limits, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A tiny OpenAI-compatible server that reports token usage like a real one. */
async function fakeOpenAi() {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    bodies.push(JSON.parse(raw));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'x',
        object: 'chat.completion',
        created: 0,
        model: 'local',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"slogan":"hi"}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, bodies, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

test('the writer records reported usage, caps replies, and stops at the limit', async () => {
  const { server, bodies, url } = await fakeOpenAi();
  try {
    const budget = new TokenBudget(null, { dailyTokens: 1200, monthlyTokens: 0, maxOutputTokens: 200 });
    const llm = createLlm({ provider: 'openai', model: 'local', baseUrl: url, apiKey: '', timeoutMs: 5000 }, budget);
    assert.equal(llm.budget, budget);
    assert.equal(await llm.write('system', 'prompt'), '{"slogan":"hi"}');
    const sent = bodies[0]!;
    assert.equal(sent.max_tokens ?? sent.max_completion_tokens, 200);
    assert.equal(budget.usedToday(), 150);
    await llm.write('system', 'prompt', { purpose: 'programmer' });
    const s = budget.summary();
    assert.equal(s.today.calls, 2);
    assert.equal(s.month.by.programmer!.input, 120);
    // Use most of the day; the next call (estimate + 200 reply) no longer fits.
    budget.record('clips', 800, 0);
    assert.equal(await llm.write('system', 'prompt'), null);
    assert.equal(bodies.length, 2, 'a blocked call must not reach the provider');
    assert.equal(budget.summary().today.skipped, 1);
    assert.match(budget.summary().blocked ?? '', /daily/);
  } finally {
    server.close();
  }
});
