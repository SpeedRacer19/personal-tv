import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, readSettingsFile } from '../src/config.js';
import { cleanValues, looksLikeLanAddress, setupHtml, setupRoutes, valuesToStore } from '../src/setup.js';

const brand = { name: 'Test <TV>', tagline: 'Fine & dandy' };

async function withSettings<T>(fn: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'setup-test-'));
  const file = path.join(dir, 'settings.json');
  const prev = { SETTINGS_FILE: process.env.SETTINGS_FILE, STATION_NAME: process.env.STATION_NAME, TUNARR_URL: process.env.TUNARR_URL };
  process.env.SETTINGS_FILE = file;
  try {
    return await fn(file);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

test('page settings win over env, and only known keys are read', () =>
  withSettings(async (file) => {
    process.env.STATION_NAME = 'From Env';
    process.env.TUNARR_URL = 'http://env-tunarr:8000';
    assert.equal(loadConfig().station.name, 'From Env');
    await writeFile(file, JSON.stringify({ setupDone: true, values: { STATION_NAME: 'From Page', CLIPS_DIR: '/etc', TUNARR_URL: '  ' } }));
    const c = loadConfig();
    assert.equal(c.station.name, 'From Page');
    assert.equal(c.tunarr.url, 'http://env-tunarr:8000', 'a blank page value falls back to env');
    assert.equal(c.clips.dir, path.resolve(process.env.CLIPS_DIR || '/clips'), 'unknown keys are ignored');
    assert.equal(readSettingsFile().setupDone, true);
    // Broken file = no page settings, no crash.
    await writeFile(file, '{nope');
    assert.equal(loadConfig().station.name, 'From Env');
  }));

test('only values that differ from the container settings are stored; blank secrets are kept', () =>
  withSettings(async () => {
    process.env.STATION_NAME = 'Same';
    const stored = valuesToStore(
      cleanValues({ STATION_NAME: 'Same', HOST_NAME: 'Rex', LLM_API_KEY: '', TUNARR_PASSWORD: 'new', BOGUS: 'x', LLM_MODEL: 7 }),
      { LLM_API_KEY: 'sk-old' },
    );
    assert.deepEqual(stored, { HOST_NAME: 'Rex', LLM_API_KEY: 'sk-old', TUNARR_PASSWORD: 'new' });
  }));

test('TV address check rejects localhost and container names', () => {
  assert.equal(looksLikeLanAddress('http://192.168.5.20:8010'), true);
  assert.equal(looksLikeLanAddress('http://tunarr.lan:8000'), true);
  assert.equal(looksLikeLanAddress('http://Tunarr:8000'), false);
  assert.equal(looksLikeLanAddress('http://localhost:8000'), false);
  assert.equal(looksLikeLanAddress('not a url'), false);
});

test('setup page renders with the brand escaped and the Setup nav item active', () => {
  const html = setupHtml(brand);
  assert.match(html, /href="\/setup" class="active"/);
  assert.match(html, /Test &lt;TV&gt;/);
  for (const id of ['TUNARR_URL', 'TUNARR_PUBLIC_URL', 'TTS_ENGINE', 'LLM_PROVIDER', 'PLEX_URL', 'tok-daily']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /tmpfs-mode=1777/);
  assert.match(html, /Windows desktop app/);
});

test('state hides secrets, save writes a private file and asks for a restart', () =>
  withSettings(async (file) => {
    let restarts = 0;
    const routes = setupRoutes({ brand, restart: () => (restarts++, true) });
    const server = http.createServer(async (req, res) => {
      if (!(await routes(req, res))) { res.writeHead(418); res.end(); }
    });
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (p: string, body: unknown) =>
      fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    try {
      assert.equal((await fetch(`${base}/setup`)).status, 200);
      assert.equal((await fetch(`${base}/elsewhere`)).status, 418);
      let s = await (await fetch(`${base}/setup/state`)).json();
      assert.equal(s.setupDone, false);

      const saved = await post('/setup/save', { values: { STATION_NAME: 'Night Owl TV', LLM_PROVIDER: 'anthropic', LLM_API_KEY: 'sk-secret' } });
      assert.equal(saved.ok, true);
      assert.equal(saved.restarting, true);
      assert.equal(restarts, 1);
      const onDisk = JSON.parse(await readFile(file, 'utf8'));
      assert.equal(onDisk.setupDone, true);
      assert.equal(onDisk.values.LLM_API_KEY, 'sk-secret');
      assert.equal((await stat(file)).mode & 0o777, 0o600);

      s = await (await fetch(`${base}/setup/state`)).json();
      assert.equal(s.values.STATION_NAME, 'Night Owl TV');
      assert.equal(s.sources.STATION_NAME, 'page');
      assert.equal(s.values.LLM_API_KEY, '', 'secrets never go back to the browser');
      assert.equal(s.secretsSet.LLM_API_KEY, true);

      // Saving again with a blank key keeps it.
      await post('/setup/save', { values: { STATION_NAME: 'Night Owl TV', LLM_API_KEY: '' } });
      assert.equal(readSettingsFile().values.LLM_API_KEY, 'sk-secret');

      // An AI test with no provider answers without calling anything.
      const t = await post('/setup/test/llm', { values: { LLM_PROVIDER: 'none' } });
      assert.equal(t.ok, true);

      await post('/setup/reset', {});
      assert.deepEqual(readSettingsFile().values, {});
      assert.equal(readSettingsFile().setupDone, true);
    } finally {
      server.close();
    }
  }));
