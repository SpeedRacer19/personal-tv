// First-run setup wizard (/setup): station, Tunarr, how you watch (Plex,
// Jellyfin or a web link), voice, AI writer and token limits, all in the web
// page instead of container variables. Values are saved to settings.json in
// the clips folder (see config.ts) and win over the container's env. Saving
// restarts the service in place (supervisor.mjs) so every part picks them up.
//   GET  /setup              the wizard
//   GET  /setup/state        current values, where each comes from, what this image has
//   POST /setup/test/tunarr  { values } → Tunarr version, channels, media sources
//   POST /setup/test/plex    { values } → Plex libraries (optional step)
//   POST /setup/test/llm     { values } → one short line from the AI writer
//   POST /setup/test/voice   { values } → a spoken sample (audio/wav)
//   POST /setup/save         { values } → write settings.json, restart
//   POST /setup/skip         mark setup done without changing anything
//   POST /setup/reset        forget page settings, back to container settings, restart

import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  loadConfig,
  PAGE_SETTINGS,
  readSettingsFile,
  SECRET_SETTINGS,
  settingsPath,
  type Config,
  type PageSetting,
  type SettingsFile,
} from './config.js';
import { defaultModel, testLlm } from './llm.js';
import { speakStrict } from './tts.js';
import { TunarrClient } from './tunarr.js';
import { escapeHtml, page, type Brand } from './ui/shell.js';

/** Exit code that tells supervisor.mjs to start the service again. */
export const RESTART_EXIT_CODE = 75;

/** Whether the service runs under supervisor.mjs (the Docker image does). */
export const supervised = (): boolean => process.env.PTV_SUPERVISED === '1';

/** Each page setting's effective value in a loaded config. */
function effective(c: Config, key: PageSetting, values: Partial<Record<string, string>>): string {
  switch (key) {
    case 'STATION_NAME': return c.station.name;
    case 'STATION_TAGLINE': return c.station.tagline;
    case 'TZ': return c.station.timezone;
    case 'HOST_NAME': return c.host.name;
    case 'HOST_PERSONA': return c.host.persona;
    case 'TUNARR_URL': return c.tunarr.url;
    case 'TUNARR_PUBLIC_URL': return c.tunarr.publicUrl;
    case 'TUNARR_CLIPS_PATH': return c.tunarr.clipsPath;
    case 'TUNARR_USER': return c.tunarr.user;
    case 'TUNARR_PASSWORD': return c.tunarr.password;
    case 'VIEWER': return c.viewer;
    case 'TTS_ENGINE': return c.tts.engine;
    case 'SUBWAVE_URL': return c.tts.subwaveUrl;
    case 'SUBWAVE_USER': return c.tts.subwaveUser;
    case 'SUBWAVE_PASSWORD': return c.tts.subwavePassword;
    case 'SUBWAVE_ENGINE': return c.tts.subwaveEngine;
    case 'TTS_BASE_URL': return c.tts.openaiBaseUrl;
    case 'TTS_API_KEY': return c.tts.openaiApiKey;
    case 'TTS_MODEL': return c.tts.openaiModel;
    case 'TTS_VOICE': return c.tts.openaiVoice;
    case 'LLM_PROVIDER': return c.llm.provider;
    case 'LLM_MODEL': return c.llm.model;
    case 'LLM_BASE_URL': return c.llm.baseUrl;
    case 'LLM_API_KEY': return c.llm.apiKey;
    default:
      // Settings read elsewhere (PLEX_URL, PLEX_TOKEN for the health check).
      return (values[key] ?? '').trim() || (process.env[key] ?? '').trim();
  }
}

function snapshot(values: Partial<Record<string, string>>): Record<PageSetting, string> {
  const c = loadConfig({ values });
  return Object.fromEntries(PAGE_SETTINGS.map((k) => [k, effective(c, k, values)])) as Record<PageSetting, string>;
}

/** Form values from the browser: known keys only, strings only, trimmed. */
export function cleanValues(raw: unknown): Partial<Record<PageSetting, string>> {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Partial<Record<PageSetting, string>> = {};
  for (const k of PAGE_SETTINGS) {
    const v = src[k];
    if (typeof v === 'string') out[k] = v.trim().slice(0, 2000);
  }
  return out;
}

/**
 * The page settings to store for a submitted form: only values that differ
 * from what the container settings already give, so a later change to the
 * Unraid template or .env still takes effect for anything left alone. A blank
 * secret keeps the one already saved.
 */
export function valuesToStore(form: Partial<Record<PageSetting, string>>, saved: SettingsFile['values']): SettingsFile['values'] {
  const base = snapshot({});
  const out: SettingsFile['values'] = {};
  for (const k of PAGE_SETTINGS) {
    let v = form[k];
    if (v === undefined) v = saved[k];
    else if (SECRET_SETTINGS.has(k) && v === '') v = saved[k];
    if (v === undefined || v.trim() === '') continue;
    if (v.trim() !== base[k]) out[k] = v.trim();
  }
  return out;
}

/** A config from the form as it stands, for the Test buttons. */
function draftConfig(form: Partial<Record<PageSetting, string>>): Config {
  const saved = readSettingsFile().values;
  const merged: Record<string, string> = { ...saved };
  for (const [k, v] of Object.entries(form)) {
    if (SECRET_SETTINGS.has(k) && v === '') continue;
    merged[k] = v as string;
  }
  // A blank form field means "use the container setting", so drop it here too.
  for (const k of Object.keys(merged)) if (form[k as PageSetting] === '' && !SECRET_SETTINGS.has(k)) delete merged[k];
  return loadConfig({ values: merged });
}

export async function writeSettingsFile(data: SettingsFile, file = settingsPath()): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  // API keys live here: readable by this container's user only.
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600).catch(() => undefined);
}

export type SetupOpts = {
  brand: Brand;
  /** Restarts the service to apply saved settings; false when it can't. */
  restart: () => boolean;
};

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw Object.assign(new Error('too large'), { status: 413 });
  }
  try {
    const j = JSON.parse(raw || '{}');
    return j && typeof j === 'object' ? j : {};
  } catch {
    throw Object.assign(new Error('body must be JSON'), { status: 400 });
  }
}

function errText(err: unknown): string {
  const e = err as Error;
  if (e.name === 'TimeoutError' || /aborted due to timeout/i.test(e.message)) return 'No answer in time (timed out)';
  // fetch and the AI SDK bury the useful part (ECONNREFUSED, ENOTFOUND...) in causes.
  let cause = '';
  let c = (e as { cause?: unknown }).cause as { code?: string; message?: string; cause?: unknown } | undefined;
  for (let i = 0; c && i < 5; i++, c = c.cause as typeof c) {
    const bit = c.code || c.message || '';
    if (bit && !e.message.includes(bit)) cause = bit;
    if (c.code) break;
  }
  if (/^(fetch failed|Cannot connect to API)/i.test(e.message) && cause) return `connection failed, ${cause}`;
  return cause ? `${e.message} (${cause})` : e.message;
}

export function setupRoutes(opts: SetupOpts) {
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/setup' && !url.pathname.startsWith('/setup/')) return false;
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'GET' && url.pathname === '/setup') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(setupHtml(opts.brand));
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/setup/state') {
        send(200, state());
        return true;
      }
      if (req.method !== 'POST') {
        send(405, { error: 'method not allowed' });
        return true;
      }
      const body = await readJson(req);
      const form = cleanValues(body.values);
      switch (url.pathname) {
        case '/setup/test/tunarr':
          send(200, await testTunarr(draftConfig(form)));
          return true;
        case '/setup/test/plex':
          send(200, await testPlex(form));
          return true;
        case '/setup/test/llm': {
          const c = draftConfig(form);
          if (c.llm.provider === 'none') {
            send(200, { ok: true, message: 'No AI writer: clips use the built-in scripts and the programmer its built-in rules.' });
            return true;
          }
          try {
            const r = await testLlm(c.llm, `Say good evening to viewers of ${c.station.name} in under 15 words.`);
            send(200, { ok: true, ...r, message: `${r.label} answered in ${(r.ms / 1000).toFixed(1)}s` });
          } catch (err) {
            send(200, { ok: false, error: errText(err) });
          }
          return true;
        }
        case '/setup/test/voice': {
          const c = draftConfig(form);
          const out = path.join(os.tmpdir(), `setup-voice-${Date.now()}.wav`);
          try {
            await speakStrict(c.tts, `You're watching ${c.station.name}. ${c.station.tagline}`.trim(), out, 'station-id');
            const wav = await readFile(out);
            res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'no-store' });
            res.end(wav);
          } catch (err) {
            send(200, { ok: false, error: errText(err) });
          } finally {
            await rm(out, { force: true });
          }
          return true;
        }
        case '/setup/save': {
          const before = readSettingsFile();
          const values = valuesToStore(form, before.values);
          await writeSettingsFile({ setupDone: true, savedAt: new Date().toISOString(), values });
          console.log(`[setup] saved ${Object.keys(values).length} page settings: ${Object.keys(values).join(', ') || 'none'}`);
          const restarting = opts.restart();
          send(200, { ok: true, restarting, stored: Object.keys(values) });
          return true;
        }
        case '/setup/skip': {
          const before = readSettingsFile();
          await writeSettingsFile({ ...before, setupDone: true, savedAt: new Date().toISOString() });
          send(200, { ok: true });
          return true;
        }
        case '/setup/reset': {
          await writeSettingsFile({ setupDone: true, savedAt: new Date().toISOString(), values: {} });
          console.log('[setup] page settings cleared; using container settings');
          send(200, { ok: true, restarting: opts.restart() });
          return true;
        }
      }
      send(404, { error: 'not found' });
    } catch (err) {
      send((err as { status?: number }).status ?? 500, { error: errText(err) });
    }
    return true;
  };
}

function state() {
  const file = readSettingsFile();
  const values = snapshot(file.values);
  const base = snapshot({});
  const sources: Record<string, 'page' | 'env' | 'default'> = {};
  const secretsSet: Record<string, boolean> = {};
  const out: Record<string, string> = {};
  for (const k of PAGE_SETTINGS) {
    const fromPage = (file.values[k] ?? '').trim() !== '';
    const fromEnv = process.env[k]?.trim();
    sources[k] = fromPage ? 'page' : fromEnv ? 'env' : 'default';
    if (SECRET_SETTINGS.has(k)) {
      secretsSet[k] = values[k] !== '';
      out[k] = '';
    } else out[k] = values[k];
  }
  const c = loadConfig({ values: file.values });
  return {
    setupDone: file.setupDone === true,
    savedAt: file.savedAt ?? null,
    supervised: supervised(),
    file: settingsPath(),
    values: out,
    containerValues: Object.fromEntries(PAGE_SETTINGS.filter((k) => !SECRET_SETTINGS.has(k)).map((k) => [k, base[k]])),
    sources,
    secretsSet,
    image: {
      kokoro: existsSync(c.tts.kokoroModel) && existsSync(c.tts.kokoroPython),
      piper: existsSync(c.tts.piperVoice),
    },
    defaultModels: { ollama: defaultModel('ollama'), openai: defaultModel('openai'), anthropic: defaultModel('anthropic') },
    clipsDir: c.clips.dir,
  };
}

/** False for localhost and bare container names, which TVs and Plex can't use. */
export function looksLikeLanAddress(u: string): boolean {
  let host: string;
  try {
    host = new URL(u).hostname;
  } catch {
    return false;
  }
  if (/^(localhost|127\.|0\.0\.0\.0)/i.test(host)) return false;
  return host.includes('.') || host.includes(':');
}

async function testTunarr(c: Config) {
  const t = new TunarrClient(c.tunarr);
  let version: string;
  try {
    version = (await t.version()).tunarr;
  } catch (err) {
    const msg = errText(err);
    const hint = /ENOTFOUND|EAI_AGAIN/.test(msg)
      ? 'That name does not resolve from this container. Use the Tunarr container name only when both are on the same custom Docker network; otherwise use http://SERVER-IP:PORT.'
      : /ECONNREFUSED/.test(msg)
        ? 'Nothing answered on that port. Inside a shared Docker network use Tunarr\'s own port (8000), not the host port you mapped.'
        : /401|403/.test(msg)
          ? 'Tunarr wants a login: fill in the Tunarr user and password.'
          : '';
    return { ok: false, error: msg, hint };
  }
  const [channels, sources] = await Promise.all([t.channels().catch(() => []), t.mediaSources().catch(() => [])]);
  let publicCheck: { ok: boolean; message: string } | null = null;
  if (c.tunarr.publicUrl) {
    try {
      const r = await fetch(`${c.tunarr.publicUrl.replace(/\/+$/, '')}/api/version`, { signal: AbortSignal.timeout(5000) });
      publicCheck = r.ok ? { ok: true, message: 'Answers from here too.' } : { ok: false, message: `Answered HTTP ${r.status}.` };
    } catch (err) {
      publicCheck = {
        ok: false,
        message: `Could not reach it from inside this container (${errText(err)}). That can be fine with some Docker networks; check it opens in a browser on your LAN.`,
      };
    }
    if (!looksLikeLanAddress(c.tunarr.publicUrl)) {
      publicCheck = { ok: false, message: 'This looks like a container name or localhost. TVs and Plex need your server\'s LAN address, like http://192.168.1.10:8000.' };
    }
  }
  return {
    ok: true,
    version,
    channels: channels.map((ch) => `${ch.number} ${ch.name}`),
    sources: sources.map((s) => `${s.name} (${s.type})`),
    publicCheck,
  };
}

async function testPlex(form: Partial<Record<PageSetting, string>>) {
  const saved = readSettingsFile().values;
  const url = (form.PLEX_URL || saved.PLEX_URL || process.env.PLEX_URL || '').replace(/\/+$/, '');
  const token = form.PLEX_TOKEN || saved.PLEX_TOKEN || process.env.PLEX_TOKEN || '';
  if (!url) return { ok: false, error: 'Enter the Plex address first.' };
  try {
    const r = await fetch(`${url}/library/sections`, {
      headers: { Accept: 'application/json', ...(token ? { 'X-Plex-Token': token } : {}) },
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 401) return { ok: false, error: token ? 'Plex refused that token.' : 'Plex wants a token.' };
    if (!r.ok) return { ok: false, error: `Plex answered HTTP ${r.status}` };
    const j = (await r.json()) as { MediaContainer?: { Directory?: { title: string; type: string }[] } };
    const libs = (j.MediaContainer?.Directory ?? []).map((d) => `${d.title} (${d.type})`);
    return { ok: true, libraries: libs };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
}

export function setupHtml(brand: Brand): string {
  const body = `
<div class="wizard">
<ol class="steps" id="steps" aria-label="Setup steps">
  <li><button type="button" data-step="0">Station</button></li>
  <li><button type="button" data-step="1">Tunarr</button></li>
  <li><button type="button" data-step="2">Watching</button></li>
  <li><button type="button" data-step="3">Voice</button></li>
  <li><button type="button" data-step="4">AI writer</button></li>
  <li><button type="button" data-step="5">Finish</button></li>
</ol>
<div id="top-banner"></div>
<form id="setup" autocomplete="off">

<section class="card card-pad step" data-step="0">
  <h2 class="section-title">Your station</h2>
  <p class="hint lead">Welcome. A few questions and your station is on the air. Everything here can be changed later by coming back to Setup. Fields marked <span class="src env">container</span> come from the Docker or Unraid settings; anything you change here wins over them.</p>
  <div class="grid">
    <div><label for="STATION_NAME">Station name</label><input id="STATION_NAME" maxlength="60" required><div class="hint">Shown and spoken in every clip.</div></div>
    <div><label for="STATION_TAGLINE">Tagline</label><input id="STATION_TAGLINE" maxlength="120"><div class="hint">On station IDs and promos.</div></div>
    <div><label for="HOST_NAME">Announcer name</label><input id="HOST_NAME" maxlength="40"></div>
    <div><label for="TZ">Time zone</label><input id="TZ" list="tz-list" placeholder="e.g. America/Chicago"><datalist id="tz-list"></datalist><div class="hint">For promo times like "Tonight at 8:00 PM" and the holiday calendar.</div></div>
  </div>
  <div style="margin-top:16px"><label for="HOST_PERSONA">How the announcer talks</label><textarea id="HOST_PERSONA" maxlength="600"></textarea><div class="hint">Used by the AI writer. Free text, like a casting note.</div></div>
</section>

<section class="card card-pad step" data-step="1" hidden>
  <h2 class="section-title">Tunarr</h2>
  <p class="hint lead">Tunarr plays your movies and shows as live channels. This service makes the breaks and programs the channels through Tunarr's API, so it needs two addresses: how <b>this container</b> reaches Tunarr, and how <b>your TVs and Plex</b> reach it.</p>
  <div class="grid">
    <div><label for="TUNARR_URL">Tunarr address from this container</label><input id="TUNARR_URL" placeholder="http://tunarr:8000"><div class="hint">Same custom Docker network: the container name and Tunarr's own port, e.g. <code>http://Tunarr:8000</code>. Otherwise <code>http://SERVER-IP:PORT</code>.</div></div>
    <div><label for="TUNARR_PUBLIC_URL">Tunarr address your TVs use</label><input id="TUNARR_PUBLIC_URL" placeholder="http://192.168.1.10:8000"><div class="hint">The LAN address you open Tunarr with in a browser. Used for channel logos and the Plex/Jellyfin steps.</div></div>
    <div><label for="TUNARR_CLIPS_PATH">Clips folder inside Tunarr</label><input id="TUNARR_CLIPS_PATH" placeholder="/clips"><div class="hint">Map the same host folder as this container's clips folder into Tunarr (read-only) and enter its path there.</div></div>
    <div><label for="TUNARR_USER">Tunarr user <span class="opt">optional</span></label><input id="TUNARR_USER"><div class="hint">Only if you turned on a login in Tunarr.</div></div>
    <div><label for="TUNARR_PASSWORD">Tunarr password <span class="opt">optional</span></label><input id="TUNARR_PASSWORD" type="password" autocomplete="new-password"></div>
  </div>
  <div class="actions"><button type="button" id="test-tunarr">Test connection</button><span class="status" id="tunarr-status"></span></div>
  <div id="tunarr-result"></div>
  <details class="gotchas"><summary>Tunarr setup tips</summary>
    <ul>
      <li><b>Transcode folder in RAM.</b> Point Tunarr's Settings → FFmpeg → Transcode Path at <code>/transcode</code> and give the container <code>--mount type=tmpfs,destination=/transcode,tmpfs-size=4G,tmpfs-mode=1777</code> (Unraid: Extra Parameters). Without <code>tmpfs-mode=1777</code> the folder comes back owned by root after a restart and every channel stops.</li>
      <li><b>Clips folder.</b> On Unraid the default is <code>/mnt/user/appdata/personal-tv/clips</code>, mapped to <code>/clips</code> in both containers (read-only in Tunarr).</li>
      <li><b>Port clashes.</b> If Tunarr's 8000 is taken, map another host port (e.g. 8010). Inside a shared Docker network keep using 8000.</li>
    </ul>
  </details>
</section>

<section class="card card-pad step" data-step="2" hidden>
  <h2 class="section-title">How you watch</h2>
  <p class="hint lead">Tunarr serves the channels; pick where you watch them and follow the steps. You can use more than one.</p>
  <div class="viewer-pick" role="radiogroup" aria-label="Watch with">
    <label class="check"><input type="radio" name="VIEWER" value="plex"> Plex</label>
    <label class="check"><input type="radio" name="VIEWER" value="jellyfin"> Jellyfin</label>
    <label class="check"><input type="radio" name="VIEWER" value="web"> A web link</label>
  </div>
  <div class="viewer" data-viewer="plex">
    <ol class="howto">
      <li>In Plex open <b>Settings → Live TV &amp; DVR → Set up Plex DVR</b>.</li>
      <li>Plex won't find Tunarr by itself. Choose <b>"Don't see your HDHomeRun device? Enter its network address manually"</b> and type <code class="pub-host">SERVER-IP:PORT</code> (your server's IP, not localhost or a container name).</li>
      <li>For the guide pick <b>"Use XMLTV guide data"</b> and enter <code class="pub-url" data-suffix="/api/xmltv.xml"></code>.</li>
      <li>Watch in Plex Web, the TV apps or mobile. <b>The Plex Windows desktop app can't play Tunarr Live TV</b> (a known issue); use Plex Web on a PC.</li>
      <li>Movies that won't start in a channel usually lack stream info in Plex: run <b>Analyze</b> on them, then rescan in Tunarr.</li>
      <li>If you ever change Tunarr's address or port, remove the DVR in Plex and add it again: Plex remembers the old address.</li>
    </ol>
    <details class="gotchas"><summary>Optional: let this app talk to Plex directly</summary>
      <p class="hint">The health check can watch your Plex DVR. Without these it uses the Plex server Tunarr already knows.</p>
      <div class="grid">
        <div><label for="PLEX_URL">Plex address</label><input id="PLEX_URL" placeholder="http://192.168.1.10:32400"></div>
        <div><label for="PLEX_TOKEN">Plex token</label><input id="PLEX_TOKEN" type="password" autocomplete="new-password"><div class="hint"><a href="https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/" target="_blank" rel="noopener">How to find your Plex token</a></div></div>
      </div>
      <div class="actions"><button type="button" id="test-plex">Test Plex</button><span class="status" id="plex-status"></span></div>
    </details>
  </div>
  <div class="viewer" data-viewer="jellyfin" hidden>
    <ol class="howto">
      <li>In Jellyfin open <b>Dashboard → Live TV → Tuner Devices → +</b>, pick <b>M3U Tuner</b> and enter <code class="pub-url" data-suffix="/api/channels.m3u"></code>.</li>
      <li>Under <b>TV Guide Data Providers → + → XMLTV</b> enter <code class="pub-url" data-suffix="/api/xmltv.xml"></code>, then map channels if asked.</li>
      <li>Run <b>Refresh Guide Data</b> in Scheduled Tasks if the guide stays empty.</li>
    </ol>
    <p class="hint">Jellyfin support follows Tunarr's own; it has had less testing here than Plex.</p>
  </div>
  <div class="viewer" data-viewer="web" hidden>
    <ol class="howto">
      <li>Open <a class="pub-link" target="_blank" rel="noopener"><code class="pub-url" data-suffix="/web/guide"></code></a> in any browser on your network to see the guide and play channels.</li>
      <li>Players that take an M3U playlist (VLC, TiviMate, IPTV apps) can use <code class="pub-url" data-suffix="/api/channels.m3u"></code> with the guide at <code class="pub-url" data-suffix="/api/xmltv.xml"></code>.</li>
    </ol>
  </div>
  <p class="hint" id="pub-missing" hidden>Fill in "Tunarr address your TVs use" on the Tunarr step to see your exact addresses here.</p>
</section>

<section class="card card-pad step" data-step="3" hidden>
  <h2 class="section-title">Voice</h2>
  <p class="hint lead" id="voice-lead">Who reads the station IDs, promos and fake ads.</p>
  <div class="grid">
    <div><label for="TTS_ENGINE">Voice engine</label>
      <select id="TTS_ENGINE">
        <option value="kokoro">Kokoro, built in (all-in-one image)</option>
        <option value="piper">Piper, built in (offline, plain)</option>
        <option value="subwave">Sub/Wave station's voices</option>
        <option value="openai">OpenAI-compatible speech server</option>
        <option value="none">No voice (silent clips)</option>
      </select><div class="hint" id="engine-hint"></div></div>
  </div>
  <div class="grid engine" data-engine="subwave" hidden>
    <div><label for="SUBWAVE_URL">Sub/Wave address</label><input id="SUBWAVE_URL" placeholder="http://subwave"><div class="hint">Same custom network: <code>http://CONTAINER-NAME</code> (port 80 inside).</div></div>
    <div><label for="SUBWAVE_ENGINE">Sub/Wave engine</label><select id="SUBWAVE_ENGINE"><option>kokoro</option><option>pocket-tts</option><option>chatterbox</option><option>piper</option><option>elevenlabs</option><option>openai</option></select></div>
    <div><label for="SUBWAVE_USER">Sub/Wave admin user</label><input id="SUBWAVE_USER"></div>
    <div><label for="SUBWAVE_PASSWORD">Sub/Wave admin password</label><input id="SUBWAVE_PASSWORD" type="password" autocomplete="new-password"><div class="hint">A wrong password pauses Sub/Wave voices for 30 minutes so Sub/Wave doesn't lock you out.</div></div>
  </div>
  <div class="grid engine" data-engine="openai" hidden>
    <div><label for="TTS_BASE_URL">Speech server address</label><input id="TTS_BASE_URL" placeholder="https://api.openai.com/v1"><div class="hint">Kokoro-FastAPI: <code>http://SERVER-IP:8880/v1</code>. OpenAI retires its speech models on 2027-01-06.</div></div>
    <div><label for="TTS_MODEL">Model</label><input id="TTS_MODEL" placeholder="kokoro"></div>
    <div><label for="TTS_VOICE">Voice</label><input id="TTS_VOICE" placeholder="am_michael"></div>
    <div><label for="TTS_API_KEY">API key <span class="opt">if needed</span></label><input id="TTS_API_KEY" type="password" autocomplete="new-password"></div>
  </div>
  <div class="actions"><button type="button" id="test-voice">Play a sample</button><span class="status" id="voice-status"></span></div>
  <audio id="voice-audio" controls hidden></audio>
  <p class="hint">Voices per clip type can be fine-tuned later on the Clip styles page.</p>
</section>

<section class="card card-pad step" data-step="4" hidden>
  <h2 class="section-title">AI writer</h2>
  <p class="hint lead">An AI model writes the station IDs, promos and fake ads, and picks and orders each channel's movies. It's optional: without one, built-in scripts and rules do the job. A local model (Ollama, LM Studio and other OpenAI-compatible servers) keeps everything on your network.</p>
  <div class="grid">
    <div><label for="LLM_PROVIDER">Provider</label>
      <select id="LLM_PROVIDER">
        <option value="none">None (built-in scripts)</option>
        <option value="ollama">Ollama (local)</option>
        <option value="openai">OpenAI, or an OpenAI-compatible server</option>
        <option value="anthropic">Anthropic (Claude)</option>
      </select></div>
    <div class="llm-field"><label for="LLM_MODEL">Model</label><input id="LLM_MODEL"><div class="hint" id="model-hint"></div></div>
    <div class="llm-field" data-for="ollama openai anthropic"><label for="LLM_BASE_URL">Server address</label><input id="LLM_BASE_URL"><div class="hint" id="base-hint"></div></div>
    <div class="llm-field" data-for="openai anthropic"><label for="LLM_API_KEY">API key</label><input id="LLM_API_KEY" type="password" autocomplete="new-password"><div class="hint">Not needed for local servers.</div></div>
  </div>
  <div class="actions"><button type="button" id="test-llm">Test the writer</button><span class="status" id="llm-status"></span></div>
  <div id="llm-result"></div>
  <h3 class="sub-title">Token limits</h3>
  <p class="hint">For paid or metered APIs. When a limit is reached the built-in scripts and rules take over until it resets. 0 means no limit. These apply right away and also live on the System page.</p>
  <div class="grid">
    <div><label for="tok-daily">Tokens per day</label><input id="tok-daily" type="number" min="0" step="1000" inputmode="numeric"></div>
    <div><label for="tok-monthly">Tokens per month</label><input id="tok-monthly" type="number" min="0" step="10000" inputmode="numeric"></div>
    <div><label for="tok-reply">Longest reply (tokens)</label><input id="tok-reply" type="number" min="0" step="100" inputmode="numeric"><div class="hint">0 = provider default. Keep 1500+ for the programmer.</div></div>
  </div>
</section>

<section class="card card-pad step" data-step="5" hidden>
  <h2 class="section-title">Ready to go on air</h2>
  <p class="hint lead">Check the summary and save. The service restarts in a few seconds to use the new settings.</p>
  <dl class="kv" id="summary"></dl>
  <div id="finish-result"></div>
  <details class="gotchas"><summary>Start over from the container settings</summary>
    <p class="hint">Forget everything saved on this page (settings.json) and use only the Docker or Unraid settings again.</p>
    <button type="button" id="reset">Use container settings only</button>
  </details>
</section>

<div class="wizard-nav">
  <button type="button" id="back">Back</button>
  <span class="grow"></span>
  <button type="button" class="ghost" id="skip" title="Keep the container settings and stop showing this page on start">Skip setup</button>
  <button type="button" class="primary" id="next">Next</button>
  <button type="submit" class="primary" id="save" hidden>Save and restart</button>
</div>
</form>
</div>`;
  const script = `<script>
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const KEYS = ${JSON.stringify(PAGE_SETTINGS)};
const SECRETS = ${JSON.stringify([...SECRET_SETTINGS])};
let S = null, step = 0;
const LAST = 5;
function node(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function banner(el, tone, text, extra) { const b = node('div', 'banner ' + tone, text); if (extra) b.append(node('div', 'hint', extra)); el.replaceChildren(b); }
function form() {
  const v = {};
  for (const k of KEYS) {
    if (k === 'VIEWER') { const r = document.querySelector('input[name=VIEWER]:checked'); v.VIEWER = r ? r.value : ''; continue; }
    const el = document.getElementById(k);
    if (el) v[k] = el.value.trim();
  }
  return v;
}
function show(n) {
  step = Math.max(0, Math.min(LAST, n));
  $$('.step').forEach((s) => (s.hidden = Number(s.dataset.step) !== step));
  $$('#steps button').forEach((b) => b.setAttribute('aria-current', String(Number(b.dataset.step) === step)));
  $$('#steps li').forEach((li, i) => li.classList.toggle('done', i < step));
  $('#back').disabled = step === 0;
  $('#next').hidden = step === LAST;
  $('#save').hidden = step !== LAST;
  if (step === 2) pubUrls();
  if (step === LAST) summary();
  history.replaceState(null, '', '#' + step);
  window.scrollTo({ top: 0 });
}
function tag(k) {
  const src = S.sources[k];
  const lab = document.querySelector('label[for="' + k + '"]');
  if (!lab) return;
  lab.querySelector('.src')?.remove();
  if (src === 'page' || src === 'env') lab.append(node('span', 'src ' + src, src === 'page' ? 'saved here' : 'container'));
}
function fill() {
  for (const k of KEYS) {
    if (k === 'VIEWER') { const r = document.querySelector('input[name=VIEWER][value="' + (S.values.VIEWER || 'plex') + '"]'); if (r) r.checked = true; continue; }
    const el = document.getElementById(k);
    if (!el) continue;
    el.value = S.values[k] ?? '';
    if (SECRETS.includes(k)) el.placeholder = S.secretsSet[k] ? 'Saved (leave blank to keep)' : '';
    tag(k);
  }
  const tz = $('#tz-list');
  try { for (const z of Intl.supportedValuesOf('timeZone')) tz.append(new Option(z)); } catch {}
  if (!$('#TZ').value || $('#TZ').value === 'UTC') $('#TZ').placeholder = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const k = $('#TTS_ENGINE').querySelector('option[value=kokoro]');
  if (!S.image.kokoro) { k.textContent = 'Kokoro (needs the all-in-one :aio image)'; k.disabled = true; }
  if (!S.image.piper) $('#TTS_ENGINE').querySelector('option[value=piper]').textContent = 'Piper (not in this image)';
  $('#voice-lead').textContent = S.image.kokoro
    ? 'Who reads the station IDs, promos and fake ads. This is the all-in-one image, so Kokoro is built in and is the best choice.'
    : 'Who reads the station IDs, promos and fake ads. This is the lite image: Piper is built in; for natural voices use a Sub/Wave station or a Kokoro-FastAPI server, or switch to the :aio image.';
  engine(); provider(); viewer();
  if (!S.setupDone) banner($('#top-banner'), 'info', 'Welcome to ' + (S.values.STATION_NAME || 'your station') + '. Let\\'s get it on the air.');
  if (!S.supervised) banner($('#top-banner'), 'warn', 'This service is not running under its supervisor, so after saving you will need to restart the container yourself.');
}
function engine() {
  const e = $('#TTS_ENGINE').value;
  $$('.engine').forEach((g) => (g.hidden = g.dataset.engine !== e));
  const hints = { kokoro: 'Natural voices, a different one per clip type. Runs on the CPU.', piper: 'Works offline everywhere, but sounds flat.', subwave: 'Uses the voices of a Sub/Wave radio station you already run.', openai: 'Any server with an OpenAI /audio/speech API, such as Kokoro-FastAPI.', none: 'Clips get music and on-screen text only.' };
  $('#engine-hint').textContent = hints[e] || '';
  $('#test-voice').disabled = e === 'none';
}
function provider() {
  const p = $('#LLM_PROVIDER').value;
  $$('.llm-field').forEach((f) => (f.hidden = p === 'none' || (f.dataset.for && !f.dataset.for.split(' ').includes(p))));
  $('#LLM_MODEL').placeholder = S.defaultModels[p] || '';
  $('#model-hint').textContent = p === 'ollama' ? 'The exact name Ollama lists, e.g. qwen2.5:14b. Blank = ' + S.defaultModels.ollama + '.' : p === 'openai' ? 'Blank = ' + S.defaultModels.openai + ' on OpenAI. Local servers: the model name they list.' : p === 'anthropic' ? 'Blank = ' + S.defaultModels.anthropic + '.' : '';
  $('#LLM_BASE_URL').placeholder = p === 'ollama' ? 'http://ollama:11434' : p === 'openai' ? 'Blank for OpenAI' : 'Blank for Anthropic';
  $('#base-hint').textContent = p === 'ollama' ? 'Ollama on your server: http://SERVER-IP:11434.' : p === 'openai' ? 'LM Studio http://PC-IP:1234/v1, LocalAI http://SERVER-IP:8080/v1, vLLM, llama.cpp, OpenRouter…' : '';
}
function viewer() {
  const v = (document.querySelector('input[name=VIEWER]:checked') || {}).value || 'plex';
  $$('.viewer').forEach((d) => (d.hidden = d.dataset.viewer !== v));
}
function pubUrls() {
  const raw = $('#TUNARR_PUBLIC_URL').value.trim().replace(/\\/+$/, '');
  let host = 'SERVER-IP:PORT', base = 'http://SERVER-IP:PORT';
  try { if (raw) { const u = new URL(raw); host = u.host; base = u.origin; } } catch {}
  $('#pub-missing').hidden = !!raw;
  $$('.pub-host').forEach((e) => (e.textContent = host));
  $$('.pub-url').forEach((e) => (e.textContent = base + (e.dataset.suffix || '')));
  $$('.pub-link').forEach((a) => (a.href = base + '/web/guide'));
}
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const type = r.headers.get('content-type') || '';
  if (type.startsWith('audio/')) return { ok: true, audio: await r.blob() };
  const j = await r.json();
  if (!r.ok && !j.error) j.error = r.statusText;
  if (!r.ok) j.ok = false;
  return j;
}
async function busy(btn, status, label, fn) {
  btn.disabled = true; $(status).textContent = label;
  try { await fn(); } catch (e) { $(status).textContent = 'Failed: ' + e.message; } finally { btn.disabled = false; }
}
$('#test-tunarr').addEventListener('click', (ev) => busy(ev.target, '#tunarr-status', 'Testing…', async () => {
  const j = await post('/setup/test/tunarr', { values: form() });
  $('#tunarr-status').textContent = '';
  const out = $('#tunarr-result');
  if (!j.ok) return banner(out, 'bad', 'Could not reach Tunarr: ' + j.error, j.hint);
  const lines = ['Connected to Tunarr ' + j.version + '.', j.channels.length + ' channel' + (j.channels.length === 1 ? '' : 's') + (j.channels.length ? ': ' + j.channels.slice(0, 8).join(', ') + (j.channels.length > 8 ? '…' : '') : '. Create channels in Tunarr, then switch them on in the Programmer.'), j.sources.length ? 'Media sources: ' + j.sources.join(', ') : 'No media sources yet: add your Plex or Jellyfin server in Tunarr → Settings → Media Sources.'];
  const b = node('div', 'banner ok'); lines.forEach((l) => b.append(node('div', '', l)));
  if (j.publicCheck) b.append(node('div', 'hint', 'TV address: ' + j.publicCheck.message));
  out.replaceChildren(b);
}));
$('#test-plex').addEventListener('click', (ev) => busy(ev.target, '#plex-status', 'Testing…', async () => {
  const j = await post('/setup/test/plex', { values: form() });
  $('#plex-status').textContent = j.ok ? 'Connected: ' + (j.libraries.join(', ') || 'no libraries') : 'Failed: ' + j.error;
}));
$('#test-llm').addEventListener('click', (ev) => busy(ev.target, '#llm-status', 'Asking the writer… (local models can take a minute)', async () => {
  const j = await post('/setup/test/llm', { values: form() });
  $('#llm-status').textContent = '';
  if (!j.ok) return banner($('#llm-result'), 'bad', 'The writer failed: ' + j.error);
  const b = node('div', 'banner ok', j.message);
  if (j.reply) b.append(node('div', 'quote', '“' + j.reply + '”'));
  $('#llm-result').replaceChildren(b);
}));
$('#test-voice').addEventListener('click', (ev) => busy(ev.target, '#voice-status', 'Speaking… (the first Kokoro line takes a few seconds)', async () => {
  const j = await post('/setup/test/voice', { values: form() });
  if (!j.ok) { $('#voice-status').textContent = 'Failed: ' + j.error; return; }
  const a = $('#voice-audio');
  if (a.src) URL.revokeObjectURL(a.src);
  a.src = URL.createObjectURL(j.audio); a.hidden = false; a.play().catch(() => {});
  $('#voice-status').textContent = '';
}));
const ENGINE = { kokoro: 'Kokoro (built in)', piper: 'Piper (built in)', subwave: 'Sub/Wave', openai: 'OpenAI-compatible', none: 'No voice' };
const PROVIDER = { none: 'Built-in scripts', ollama: 'Ollama', openai: 'OpenAI-compatible', anthropic: 'Anthropic' };
function summary() {
  const v = form();
  const rows = [
    ['Station', v.STATION_NAME + (v.STATION_TAGLINE ? ' · ' + v.STATION_TAGLINE : '')],
    ['Announcer', v.HOST_NAME], ['Time zone', v.TZ || $('#TZ').placeholder],
    ['Tunarr', v.TUNARR_URL], ['Tunarr for TVs', v.TUNARR_PUBLIC_URL || 'Not set'],
    ['Watch with', { plex: 'Plex', jellyfin: 'Jellyfin', web: 'Web link' }[v.VIEWER] || 'Plex'],
    ['Voice', ENGINE[v.TTS_ENGINE] + (v.TTS_ENGINE === 'subwave' ? ' · ' + v.SUBWAVE_ENGINE : '')],
    ['AI writer', PROVIDER[v.LLM_PROVIDER] + (v.LLM_PROVIDER !== 'none' ? ' · ' + (v.LLM_MODEL || S.defaultModels[v.LLM_PROVIDER]) : '')],
    ['Saved to', S.file],
  ];
  $('#summary').replaceChildren(...rows.flatMap(([k, x]) => [node('dt', '', k), node('dd', '', x || '—')]));
}
async function waitForRestart() {
  const deadline = Date.now() + 90000;
  await new Promise((r) => setTimeout(r, 2500));
  while (Date.now() < deadline) {
    try { const r = await fetch('/health', { cache: 'no-store' }); if (r.ok) return true; } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}
function finished(restarted) {
  $('#top-banner').replaceChildren();
  const out = $('#finish-result');
  const b = node('div', 'banner ok', restarted ? 'Saved and restarted. Your station is using the new settings.' : 'Saved. Restart the container to use the new settings.');
  const links = node('div', 'next-links');
  const a = (href, text) => { const x = node('a', 'btn', text); x.href = href; return x; };
  links.append(a('/system#health', 'Run the health check'), a('/', 'Program your channels'), a('/clips', 'See the clips'));
  out.replaceChildren(b, links);
}
async function saveLimits() {
  const body = { dailyTokens: $('#tok-daily').value, monthlyTokens: $('#tok-monthly').value, maxOutputTokens: $('#tok-reply').value };
  await fetch('/llm-usage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}
let limitsDirty = false;
['#tok-daily', '#tok-monthly', '#tok-reply'].forEach((s) => $(s).addEventListener('input', () => { limitsDirty = true; }));
$('#setup').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!$('#STATION_NAME').value.trim()) { show(0); $('#STATION_NAME').focus(); return; }
  const btn = $('#save'); btn.disabled = true;
  banner($('#finish-result'), 'info', 'Saving…');
  try {
    if (limitsDirty) await saveLimits();
    const j = await post('/setup/save', { values: form() });
    if (!j.ok) throw new Error(j.error);
    if (!j.restarting) return finished(false);
    banner($('#finish-result'), 'info', 'Saved. Restarting the service…');
    const ok = await waitForRestart();
    if (!ok) return banner($('#finish-result'), 'warn', 'Saved, but the service has not come back yet. Check the container log.');
    finished(true);
  } catch (e) {
    banner($('#finish-result'), 'bad', 'Could not save: ' + e.message);
  } finally { btn.disabled = false; }
});
$('#reset').addEventListener('click', async (ev) => {
  ev.target.disabled = true;
  const j = await post('/setup/reset', {});
  if (j.restarting) { banner($('#finish-result'), 'info', 'Restarting with the container settings…'); await waitForRestart(); }
  location.reload();
});
$('#skip').addEventListener('click', async () => { await post('/setup/skip', {}); location.href = '/'; });
$('#back').addEventListener('click', () => show(step - 1));
$('#next').addEventListener('click', () => show(step + 1));
$$('#steps button').forEach((b) => b.addEventListener('click', () => show(Number(b.dataset.step))));
$('#TTS_ENGINE').addEventListener('change', engine);
$('#LLM_PROVIDER').addEventListener('change', provider);
$$('input[name=VIEWER]').forEach((r) => r.addEventListener('change', viewer));
$('#TUNARR_PUBLIC_URL').addEventListener('input', pubUrls);
(async () => {
  try {
    S = await (await fetch('/setup/state', { cache: 'no-store' })).json();
  } catch (e) { return banner($('#top-banner'), 'bad', 'Could not load settings: ' + e.message); }
  fill();
  try {
    const u = await (await fetch('/llm-usage')).json();
    $('#tok-daily').value = u.limits.dailyTokens; $('#tok-monthly').value = u.limits.monthlyTokens; $('#tok-reply').value = u.limits.maxOutputTokens;
  } catch {}
  show(Number(location.hash.slice(1)) || 0);
})();
</script>`;
  return page({
    title: 'Setup',
    sub: `Get ${brand.name} on the air.`,
    active: 'setup',
    brand,
    body: body + `<p class="hint" style="margin-top:20px">${escapeHtml(brand.name)} AI host setup.</p>`,
    script,
  });
}
