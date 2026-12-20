import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { HealthChecker, scanTunarrLog, type HealthDeps } from '../src/health.js';
import { FILLER_NAMES, SOURCE_NAME } from '../src/tunarr.js';

const NOW = Date.parse('2026-12-20T13:00:00Z');

function baseCfg() {
  const cfg = loadConfig();
  cfg.clips.dir = mkdtempSync(path.join(tmpdir(), 'hc-'));
  cfg.tunarr.url = 'http://tunarr:8000';
  cfg.tunarr.clipsPath = '/clips';
  cfg.tunarr.sync = true;
  cfg.tts.engine = 'none';
  cfg.llm.provider = 'none';
  cfg.plex.url = '';
  cfg.plex.token = '';
  return cfg;
}

type Routes = Record<string, unknown | ((url: string) => unknown)>;

/** Fake fetch: exact URL → JSON body / string / Error / Response. */
function fakeFetch(routes: Routes, seen: string[] = []): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(`${init?.method ?? 'GET'} ${url}`);
    const key = Object.keys(routes).find((k) => url === k || url.startsWith(k + '?'));
    if (!key) {
      const err = new TypeError('fetch failed') as TypeError & { cause?: unknown };
      err.cause = { code: 'ECONNREFUSED' };
      throw err;
    }
    let v = routes[key];
    if (typeof v === 'function') v = (v as (u: string) => unknown)(url);
    if (v instanceof Error) throw v;
    if (v instanceof Response) return v;
    return typeof v === 'string' ? new Response(v, { status: 200 }) : Response.json(v);
  }) as typeof fetch;
}

function deps(cfg: ReturnType<typeof baseCfg>, routes: Routes, extra: Partial<HealthDeps> = {}, seen?: string[]): HealthDeps {
  return {
    cfg,
    clipCounts: () => ({ 'station-id': 2, commercial: 3 }),
    lastPass: () => null,
    budget: () => null,
    publicUrl: () => 'http://192.168.5.20:8010',
    llmActive: false,
    fetch: fakeFetch(routes, seen),
    now: () => NOW,
    ...extra,
  };
}

const T = 'http://tunarr:8000';
function healthyTunarr(over: Routes = {}): Routes {
  return {
    [`${T}/api/version`]: { tunarr: '2026.12.1' },
    [`${T}/api/system/health`]: { FfmpegVersion: { type: 'healthy' } },
    [`${T}/api/ffmpeg-settings`]: { transcodeDirectory: '/transcode' },
    [`${T}/api/system/debug/logs`]: '{"level":30,"time":1,"msg":"started"}\n',
    [`${T}/api/hdhr-settings`]: { tunerCount: 4 },
    [`${T}/api/media-sources`]: [
      {
        id: 's1', type: 'local', name: SOURCE_NAME, paths: [],
        libraries: [
          { id: 'l1', name: 'station-ids', externalKey: '/clips/station-ids' },
          { id: 'l2', name: 'commercials', externalKey: '/clips/commercials' },
        ],
      },
    ],
    [`${T}/api/media-libraries/l1/programs`]: { total: 2, result: [{}] },
    [`${T}/api/media-libraries/l2/programs`]: { total: 3, result: [{}] },
    [`${T}/api/filler-lists`]: [{ id: 'f1', name: FILLER_NAMES.commercial }],
    [`${T}/api/channels`]: [
      { name: 'Action', number: 1, fillerCollections: [{ id: 'f1' }], icon: { path: 'http://192.168.5.20:8010/images/a.png' } },
    ],
    'http://192.168.5.20:8010/images/a.png': 'png',
    ...over,
  };
}

const byId = (r: { checks: { id: string }[] }, id: string) => r.checks.find((c) => c.id === id) as any;

test('a healthy setup passes and only reads', async () => {
  const seen: string[] = [];
  const r = await new HealthChecker(deps(baseCfg(), healthyTunarr(), {}, seen)).runAll();
  const bad = r.checks.filter((c) => c.status === 'bad' || c.status === 'warn');
  assert.deepEqual(bad, []);
  assert.equal(r.overall, 'ok');
  for (const id of ['tunarr-reach', 'tunarr-own', 'transcode', 'tuners', 'clips-shared', 'filler-in-use', 'logos', 'clips-dir']) {
    assert.equal(byId(r, id)?.status, 'ok', id);
  }
  assert.ok(seen.every((s) => s.startsWith('GET ')), 'only GET requests');
  assert.equal(byId(r, 'plex').status, 'skip');
});

test('unreachable Tunarr explains the address and skips the rest', async () => {
  const cfg = baseCfg();
  const r = await new HealthChecker(deps(cfg, {})).runAll();
  const c = byId(r, 'tunarr-reach');
  assert.equal(c.status, 'bad');
  assert.match(c.detail, /connection refused/);
  assert.match(c.fix, /TUNARR_URL/);
  assert.ok(r.checks.some((x) => x.status === 'skip' && x.title === 'Transcode folder'));
});

test('a recent EACCES on /transcode is a problem with the tmpfs fix', async () => {
  const line = JSON.stringify({ level: 50, time: NOW - 10 * 60_000, msg: "EACCES: permission denied, mkdir '/transcode/stream_abc'" });
  const r = await new HealthChecker(deps(baseCfg(), healthyTunarr({ [`${T}/api/system/debug/logs`]: line }))).runAll();
  const c = byId(r, 'transcode');
  assert.equal(c.status, 'bad');
  assert.match(c.detail, /10 minutes ago/);
  assert.match(c.detail, /\/transcode\/stream_abc/);
  assert.match(c.fix, /tmpfs-mode=1777/);
  assert.match(c.fix, /chmod 1777 \/transcode/);
});

test('scanTunarrLog keeps the newest stream error and ignores unrelated lines', () => {
  const lines = [
    JSON.stringify({ time: NOW - 3600_000, msg: "EACCES: permission denied, mkdir '/transcode/stream_old'" }),
    JSON.stringify({ time: NOW - 60_000, msg: "EACCES: permission denied, open '/config/other.db'" }),
    JSON.stringify({ time: NOW - 120_000, msg: "EACCES: permission denied, mkdir '/transcode/stream_new'" }),
  ].join('\n');
  const hit = scanTunarrLog(lines, NOW)!;
  assert.equal(hit.kind, 'eacces');
  assert.equal(hit.path, '/transcode/stream_new');
  assert.equal(hit.ageMs, 120_000);
  assert.equal(scanTunarrLog('{"msg":"all fine"}', NOW), null);
});

test('few tuners, unshared clips, unused filler and localhost logos are flagged', async () => {
  const r = await new HealthChecker(
    deps(
      baseCfg(),
      healthyTunarr({
        [`${T}/api/hdhr-settings`]: { tunerCount: 2 },
        [`${T}/api/media-libraries/l1/programs`]: { total: 0, result: [] },
        [`${T}/api/media-libraries/l2/programs`]: { total: 0, result: [] },
        [`${T}/api/channels`]: [
          { name: 'Action', number: 1, fillerCollections: [], icon: { path: 'http://localhost:8000/images/a.png' } },
        ],
      }),
    ),
  ).runAll();
  assert.equal(byId(r, 'tuners').status, 'warn');
  assert.equal(byId(r, 'clips-shared').status, 'bad');
  assert.match(byId(r, 'clips-shared').fix, /TUNARR_CLIPS_PATH/);
  assert.equal(byId(r, 'filler-in-use').status, 'warn');
  assert.equal(byId(r, 'logos').status, 'bad');
  assert.match(byId(r, 'logos').fix, /192\.168\.5\.20:8010/);
  assert.equal(r.overall, 'bad');
});

test('Plex DVR saved at a dead container address says to re-add it', async () => {
  const P = 'http://192.168.5.20:32400';
  const routes = healthyTunarr({
    [`${T}/api/media-sources`]: [
      ...(healthyTunarr()[`${T}/api/media-sources`] as unknown[]),
      { id: 'p1', type: 'plex', name: 'Home', uri: P, accessToken: 'tok' },
    ],
    [`${P}/identity`]: { MediaContainer: {} },
    [`${P}/livetv/dvrs`]: {
      MediaContainer: { Dvr: [{ key: '1', Device: [{ uri: 'http://172.18.0.5:8000', uuid: 'device://tv.plex.grabbers.hdhomerun/Tunarr', make: 'Silicondust' }] }] },
    },
  });
  const r = await new HealthChecker(deps(baseCfg(), routes)).runAll();
  const c = r.checks.find((x) => x.area === 'Plex')!;
  assert.equal(c.status, 'bad');
  assert.match(c.detail, /Device not found/);
  assert.match(c.fix!, /192\.168\.5\.20:8010/);
});

test('Plex DVR at the right address passes; PLEX_URL wins over Tunarr', async () => {
  const cfg = baseCfg();
  cfg.plex.url = 'http://plex:32400';
  cfg.plex.token = 'abc';
  const seen: string[] = [];
  const routes = healthyTunarr({
    'http://plex:32400/identity': {},
    'http://plex:32400/livetv/dvrs': { MediaContainer: { Dvr: [{ Device: [{ uri: 'http://192.168.5.20:8010', make: 'Silicondust' }] }] } },
    'http://192.168.5.20:8010/discover.json': { DeviceID: 'Tunarr' },
  });
  const r = await new HealthChecker(deps(cfg, routes, {}, seen)).runAll();
  assert.equal(r.checks.find((x) => x.area === 'Plex')!.status, 'ok');
  assert.ok(seen.includes('GET http://plex:32400/livetv/dvrs'));
});

test('voice and AI writer: missing Ollama model and a paused token budget', async () => {
  const cfg = baseCfg();
  cfg.tunarr.sync = false;
  cfg.llm.provider = 'ollama';
  cfg.llm.model = 'qwen3:8b';
  cfg.llm.baseUrl = 'http://192.168.5.20:11434';
  cfg.tts.engine = 'subwave';
  cfg.tts.subwaveUser = '';
  const r = await new HealthChecker(
    deps(cfg, { 'http://192.168.5.20:11434/api/tags': { models: [{ name: 'llama3.2:latest' }] } }, {
      llmActive: true,
      budget: () => ({ limits: { dailyTokens: 1000, monthlyTokens: 0 }, today: { total: 1000 }, month: { total: 1000 }, blocked: 'daily limit reached' }),
    }),
  ).runAll();
  assert.equal(byId(r, 'llm').status, 'bad');
  assert.match(byId(r, 'llm').fix, /ollama pull qwen3:8b/);
  assert.equal(byId(r, 'tokens').status, 'warn');
  assert.equal(byId(r, 'voice').status, 'bad');
  assert.equal(byId(r, 'tunarr-reach').status, 'skip');
});

test('report() caches for a minute unless forced', async () => {
  let t = NOW;
  let calls = 0;
  const cfg = baseCfg();
  cfg.tunarr.sync = false;
  const hc = new HealthChecker({ ...deps(cfg, {}), now: () => t, fetch: (async () => { calls++; throw new Error('x'); }) as typeof fetch });
  const a = await hc.report();
  t += 30_000;
  assert.equal(await hc.report(), a);
  assert.notEqual(await hc.report(true), a);
  void calls;
});
