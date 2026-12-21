// Entry point: runs a generation pass at start and then on an interval, and
// serves a tiny status API plus the AI programmer's page (see programmer/web.ts):
//   GET  /          programmer web page (channel moods, preview, rebuild)
//   GET  /health    liveness
//   GET  /status    settings summary, clip counts, last pass
//   GET  /health/checks  setup checks with fixes (see health.ts); ?refresh=1 skips the cache
//   POST /generate  run a pass now
//   GET  /llm-usage token usage and limits; POST to change the limits
// `--once` runs a single pass and exits (handy for testing).
// GET /clips is a preview gallery of the clips (see gallery.ts).
// GET /styles edits the clip styles: kinds of fake ads, looks, voices (see styles-web.ts).
// GET /logos sets channel logos in Tunarr (see logos/web.ts).
// GET /setup is the first-run setup wizard (see setup.ts); a fresh install
// with nothing set up yet is sent there from /.
// GET /system is a readable view of /status (see system.ts); /ui/* serves the
// shared stylesheet, logo and fonts (see ui/shell.ts).

import http from 'node:http';
import { handleGallery } from './gallery.js';
import { handleUi } from './ui/shell.js';
import { systemHtml } from './system.js';
import { loadConfig, readSettingsFile } from './config.js';
import { RESTART_EXIT_CODE, setupRoutes, supervised } from './setup.js';
import { createLlm, llmConfigProblem } from './llm.js';
import { TokenBudget } from './usage.js';
import { createTts } from './tts.js';
import { Station } from './station.js';
import { Programmer } from './programmer/index.js';
import { programmerRoutes } from './programmer/web.js';
import { IntroMaker } from './programmer/intros.js';
import { UpNextMaker } from './programmer/upnext.js';
import { stylesRoutes } from './styles-web.js';
import { LogoService } from './logos/index.js';
import { logoRoutes } from './logos/web.js';
import { creditsRoutes } from './credits.js';
import { HealthChecker } from './health.js';

const cfg = loadConfig();
const budget = new TokenBudget(
  cfg.llm.usageFile,
  { dailyTokens: cfg.llm.dailyTokenLimit, monthlyTokens: cfg.llm.monthlyTokenLimit, maxOutputTokens: cfg.llm.maxOutputTokens },
  cfg.station.timezone,
);
await budget.load();
const llm = createLlm(cfg.llm, budget);
const tts = createTts(cfg.tts);
const station = new Station(cfg, llm, tts);
const programmer = new Programmer(cfg, llm, station.tunarr, undefined, Math.random, new IntroMaker(cfg, llm, tts, station.tunarr), new UpNextMaker(cfg, tts, station.tunarr));
const programmerHttp = programmerRoutes(programmer);
const stylesHttp = stylesRoutes(station, cfg.station);
const logos = new LogoService(cfg.clips.dir, station.tunarr, programmer, cfg.tunarr.publicUrl, cfg.tunarr.url);
const logosHttp = logoRoutes(logos, cfg.station);
const creditsHttp = creditsRoutes(cfg.station);
const health = new HealthChecker({
  cfg,
  clipCounts: () => {
    const counts: Record<string, number> = {};
    for (const r of station.store.all()) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
    return counts;
  },
  lastPass: () => station.lastPass,
  budget: () => (llm.budget ? budget.summary() : null),
  publicUrl: () => logos.publicUrl(),
  llmActive: cfg.llm.provider !== 'none' && !llmConfigProblem(cfg.llm),
});

/** Restarts in place to apply saved setup (supervisor.mjs starts us again). */
function restartForSettings(): boolean {
  if (!supervised()) {
    console.log('[setup] settings saved; restart the container to apply them');
    return false;
  }
  console.log('[setup] settings saved; restarting to apply them');
  // Let the HTTP reply go out first.
  setTimeout(() => process.exit(RESTART_EXIT_CODE), 400).unref?.();
  return true;
}
const setupHttp = setupRoutes({ brand: cfg.station, restart: restartForSettings });

console.log(`[ai-host] ${cfg.station.name} · host ${cfg.host.name} · LLM ${llm.label} · TTS ${tts.label}`);
console.log(`[ai-host] clips in ${cfg.clips.dir} · Tunarr ${cfg.tunarr.sync ? cfg.tunarr.url : 'sync off'}`);

await station.store.load();
await programmer.plans.load();
await programmer.holidays.load();
await station.styles.load();
await logos.load();
station.holidays = programmer.holidays;
// Read the library in the background so the page has it when first opened.
void programmer.getCatalog().catch((err) => console.warn(`[programmer] library read failed: ${(err as Error).message}`));

if (process.argv.includes('--once')) {
  const r = await station.pass();
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.failures.length && !r.made.length ? 1 : 0);
}

function status() {
  const counts: Record<string, number> = {};
  for (const r of station.store.all()) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
  return {
    station: cfg.station.name,
    host: cfg.host.name,
    llm: llm.label,
    llmUsage: llm.budget ? llm.budget.summary() : null,
    tts: tts.label,
    tunarr: cfg.tunarr.sync ? cfg.tunarr.url : 'off',
    clips: counts,
    caps: station.caps(),
    passRunning: station.isRunning(),
    lastPass: station.lastPass,
    programmer: {
      enabled: cfg.programmer.enabled,
      ai: programmer.usesAi ? llm.label : null,
      channels: Object.entries(programmer.plans.plans())
        .filter(([, p]) => p.enabled)
        .map(([id]) => ({ id, ...programmer.plans.state(id), history: undefined })),
      lastTick: programmer.lastTick,
    },
  };
}

const server = http.createServer(async (req, res) => {
  if (handleUi(req, res)) return;
  if (await setupHttp(req, res)) return;
  // A fresh install (setup never finished, no clips made yet) starts in the wizard.
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html') && !readSettingsFile().setupDone && station.store.all().length === 0) {
    res.writeHead(302, { Location: '/setup' });
    return res.end();
  }
  if (await programmerHttp(req, res)) return;
  if (await stylesHttp(req, res)) return;
  if (await logosHttp(req, res)) return;
  if (creditsHttp(req, res)) return;
  const send = (code: number, body: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body, null, 2));
  };
  if (req.url?.startsWith('/clips')) {
    const resync = () => {
      if (cfg.tunarr.sync) void station.syncTunarr().catch((e) => console.warn(`[tunarr] ${(e as Error).message}`));
    };
    handleGallery(req, res, station.store, cfg.clips.dir, cfg.station, cfg.station.timezone, resync).then(
      (handled) => handled || send(404, { error: 'not found' }),
      (err) => send(500, { error: (err as Error).message }),
    );
    return;
  }
  if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
  if (req.method === 'GET' && req.url === '/status') return send(200, status());
  if (req.method === 'GET' && (req.url === '/health/checks' || req.url?.startsWith('/health/checks?'))) {
    health.report(/[?&]refresh=1\b/.test(req.url)).then(
      (r) => send(200, r),
      (err) => send(500, { error: (err as Error).message }),
    );
    return;
  }
  if (req.method === 'GET' && req.url === '/system') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(systemHtml(cfg.station));
  }
  if (req.url === '/llm-usage') {
    if (req.method === 'GET') return send(200, { active: !!llm.budget, ...budget.summary() });
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 10_000) return send(413, { error: 'too large' });
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        return send(400, { error: 'body must be JSON' });
      }
      if (body.reset) await budget.resetLimits();
      else await budget.setLimits(body);
      console.log(`[llm] token limits now ${JSON.stringify(budget.limits())}${budget.fromPage ? ' (System page)' : ' (env)'}`);
      return send(200, { active: !!llm.budget, ...budget.summary() });
    }
  }
  if (req.method === 'POST' && req.url === '/generate') {
    station.pass().then(
      (r) => send(200, r),
      (err) => send(500, { error: (err as Error).message }),
    );
    return;
  }
  send(404, { error: 'not found' });
});
server.listen(cfg.http.port, () => console.log(`[ai-host] status API on :${cfg.http.port}`));

let retryTimer: NodeJS.Timeout | null = null;
const runPass = async () => {
  try {
    const r = await station.pass();
    // A failed Tunarr sync is retried in 5 minutes rather than at the next pass.
    if (cfg.tunarr.sync && !r.tunarr.synced && !retryTimer) {
      console.log('[tunarr] will retry the sync in 5 minutes');
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void runPass();
      }, 5 * 60_000);
    }
  } catch (err) {
    console.error(`[station] pass crashed: ${(err as Error).stack}`);
  }
};

// Give Tunarr a moment to come up on a fresh `docker compose up`.
setTimeout(runPass, 15_000);
setInterval(runPass, Math.max(5, cfg.schedule.intervalMinutes) * 60_000);
// Expired promos must leave the filler lists before their show starts, which
// can fall between full passes, so check for them every 10 minutes.
setInterval(async () => {
  const removed = await station.store.prune(station.caps());
  if (removed && cfg.tunarr.sync) await station.syncTunarr().catch((e) => console.warn(`[tunarr] ${e.message}`));
}, 10 * 60_000);

if (cfg.programmer.enabled) {
  const tick = () =>
    programmer.tick().catch((err) => console.error(`[programmer] check crashed: ${(err as Error).stack}`));
  setTimeout(tick, 30_000);
  setInterval(tick, Math.max(1, cfg.programmer.checkEveryMinutes) * 60_000);
}

// Channel logos: give new channels one and keep auto logos current (the
// Holiday channel's follows the holiday). Hourly is plenty for that.
if (cfg.tunarr.sync && cfg.logos.auto) {
  const logoTick = () =>
    logos.tick().then(
      (r) => r.applied.length && console.log(`[logos] set ${r.applied.length}: ${r.applied.join(', ')}`),
      (err) => console.error(`[logos] check crashed: ${(err as Error).stack}`),
    );
  setTimeout(logoTick, 60_000);
  setInterval(logoTick, 60 * 60_000);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close();
    process.exit(0);
  });
}
