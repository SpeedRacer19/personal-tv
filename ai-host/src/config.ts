// Settings come from environment variables (docker-compose / .env / the Unraid
// template), overlaid by the values saved in the setup wizard (/setup), which
// live in settings.json in the clips folder and win over the env. Defaults aim
// at a working station with no AI keys at all: built-in Piper voice, template
// scripts, local Tunarr.

import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Settings the setup wizard may save, by their env var names. Anything else in
 * settings.json is ignored, so the file can never reach paths or internals.
 */
export const PAGE_SETTINGS = [
  'STATION_NAME', 'STATION_TAGLINE', 'TZ', 'HOST_NAME', 'HOST_PERSONA',
  'TUNARR_URL', 'TUNARR_PUBLIC_URL', 'TUNARR_CLIPS_PATH', 'TUNARR_USER', 'TUNARR_PASSWORD',
  'VIEWER', 'PLEX_URL', 'PLEX_TOKEN',
  'TTS_ENGINE', 'SUBWAVE_URL', 'SUBWAVE_USER', 'SUBWAVE_PASSWORD', 'SUBWAVE_ENGINE',
  'TTS_BASE_URL', 'TTS_API_KEY', 'TTS_MODEL', 'TTS_VOICE',
  'LLM_PROVIDER', 'LLM_MODEL', 'LLM_BASE_URL', 'LLM_API_KEY',
] as const;
export type PageSetting = (typeof PAGE_SETTINGS)[number];

/** Settings shown masked in the wizard and never sent back to the browser. */
export const SECRET_SETTINGS: ReadonlySet<string> = new Set(['TUNARR_PASSWORD', 'PLEX_TOKEN', 'SUBWAVE_PASSWORD', 'TTS_API_KEY', 'LLM_API_KEY']);

export type SettingsFile = { setupDone?: boolean; savedAt?: string; values: Partial<Record<PageSetting, string>> };

export function settingsPath(env: NodeJS.ProcessEnv = process.env): string {
  const clips = env.CLIPS_DIR?.trim() || '/clips';
  return path.resolve(env.SETTINGS_FILE?.trim() || path.join(clips, 'settings.json'));
}

/** Reads settings.json; a missing or broken file means no page settings. */
export function readSettingsFile(file = settingsPath()): SettingsFile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[config] ignoring ${file}: ${(err as Error).message}`);
    return { values: {} };
  }
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const src = (obj.values && typeof obj.values === 'object' ? obj.values : {}) as Record<string, unknown>;
  const values: SettingsFile['values'] = {};
  for (const k of PAGE_SETTINGS) if (typeof src[k] === 'string') values[k] = src[k] as string;
  return { setupDone: obj.setupDone === true, savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : undefined, values };
}

let overrides: Record<string, string> = {};
// The container's own TZ, kept aside once a wizard time zone replaces it in process.env.
const envTz = () => (process.env.PTV_ENV_TZ ?? process.env.TZ)?.trim();

function str(name: string, fallback = ''): string {
  const page = overrides[name];
  if (page !== undefined && page.trim() !== '') return page.trim();
  const v = process.env[name];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

function num(name: string, fallback: number): number {
  const raw = str(name);
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = str(name).toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

export type LlmProvider = 'none' | 'ollama' | 'openai' | 'anthropic';
export type TtsEngine = 'piper' | 'kokoro' | 'subwave' | 'openai' | 'none';

/**
 * `values`: use these page settings instead of settings.json (the wizard's
 * Test buttons build a config from the form this way, without applying it).
 */
export function loadConfig(opts: { values?: Partial<Record<string, string>> } = {}) {
  overrides = (opts.values ?? readSettingsFile().values) as Record<string, string>;
  // Date formatting elsewhere follows the process time zone, so a time zone
  // chosen in the wizard has to reach it too.
  if (!opts.values && overrides.TZ?.trim()) {
    process.env.PTV_ENV_TZ ??= process.env.TZ ?? '';
    process.env.TZ = overrides.TZ.trim();
  }
  const clipsDir = path.resolve(str('CLIPS_DIR', '/clips'));
  return {
    station: {
      name: str('STATION_NAME', 'Personal TV'),
      tagline: str('STATION_TAGLINE', 'Your movies. Your channels.'),
      timezone: overrides.TZ?.trim() || envTz() || 'UTC',
      locale: str('STATION_LOCALE', 'en-US'),
      // Shown under the station name on every card.
      city: str('STATION_CITY', ''),
    },
    host: {
      name: str('HOST_NAME', 'Max'),
      // Free text that shapes how the host talks. Sub/Wave's personas work the same way.
      persona: str(
        'HOST_PERSONA',
        'A warm, quick-witted late-night TV announcer with a dry sense of humour. Never mean, never crude.',
      ),
    },
    llm: {
      provider: str('LLM_PROVIDER', 'none') as LlmProvider,
      model: str('LLM_MODEL', ''),
      baseUrl: str('LLM_BASE_URL', ''),
      apiKey: str('LLM_API_KEY', ''),
      timeoutMs: num('LLM_TIMEOUT_MS', 60_000),
      // Token limits for paid or metered APIs (0 = no limit). These are the
      // starting values; the System page can change them, and its values win.
      dailyTokenLimit: Math.max(0, num('LLM_DAILY_TOKEN_LIMIT', 0)),
      monthlyTokenLimit: Math.max(0, num('LLM_MONTHLY_TOKEN_LIMIT', 0)),
      // Longest reply the model may write (0 = provider default).
      maxOutputTokens: Math.max(0, num('LLM_MAX_OUTPUT_TOKENS', 0)),
      // Token usage and the page's limits.
      usageFile: path.resolve(str('LLM_USAGE_FILE', path.join(clipsDir, 'llm-usage.json'))),
    },
    tts: {
      engine: str('TTS_ENGINE', 'piper') as TtsEngine,
      piperBinary: str('PIPER_BINARY', 'piper'),
      piperVoice: str('PIPER_VOICE', '/opt/piper/voices/en_GB-alan-medium.onnx'),
      piperSpeed: num('PIPER_SPEED', 1.0),
      openaiBaseUrl: str('TTS_BASE_URL', 'https://api.openai.com/v1'),
      openaiApiKey: str('TTS_API_KEY', ''),
      openaiModel: str('TTS_MODEL', 'gpt-4o-mini-tts'),
      openaiInstructions: str('TTS_INSTRUCTIONS', 'Speak like a warm, upbeat TV announcer.'),
      openaiVoice: str('TTS_VOICE', 'alloy'),
      // Sub/Wave: speak through the engines of a Sub/Wave station (Kokoro,
      // PocketTTS, Chatterbox, its cloud voices) via its admin voice-sample API.
      subwaveUrl: str('SUBWAVE_URL', 'http://subwave').replace(/\/+$/, ''),
      subwaveUser: str('SUBWAVE_USER', ''),
      subwavePassword: str('SUBWAVE_PASSWORD', ''),
      subwaveEngine: str('SUBWAVE_ENGINE', 'kokoro'),
      // Voice per clip type, e.g. "station-id=am_michael,promo=am_fenrir@0.95,
      // infomercial=pocket-tts:alba". Blank = built-in picks (see tts.ts).
      voices: str('TTS_VOICES', ''),
      // Kokoro built into the all-in-one image (:aio). The lite image has no
      // Kokoro, so TTS_ENGINE=kokoro there falls back to Piper with a warning.
      kokoroPython: str('KOKORO_PYTHON', '/opt/kokoro/venv/bin/python'),
      kokoroScript: str('KOKORO_SCRIPT', path.resolve('kokoro/speak.py')),
      kokoroModel: str('KOKORO_MODEL', '/opt/kokoro/kokoro-v1.0.int8.onnx'),
      kokoroVoicesFile: str('KOKORO_VOICES_FILE', '/opt/kokoro/voices-v1.0.bin'),
    },
    clips: {
      dir: clipsDir,
      // How many clips of each kind to keep on disk. Tunarr rotates through them.
      keepStationIds: num('KEEP_STATION_IDS', 6),
      keepCommercials: num('KEEP_COMMERCIALS', 12),
      keepPromos: num('KEEP_PROMOS', 8),
      /** Extra station IDs with the holiday greeting, made on each holiday's day(s). 0 = off. */
      holidayStationIds: num('HOLIDAY_STATION_IDS', 2),
      // Upper bound on a fake commercial, in seconds. Short keeps breaks light.
      maxCommercialSeconds: num('MAX_COMMERCIAL_SECONDS', 30),
      width: num('VIDEO_WIDTH', 1920),
      height: num('VIDEO_HEIGHT', 1080),
      fontFile: str('FONT_FILE', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'),
      fontFileRegular: str('FONT_FILE_REGULAR', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),
      fontFileSerif: str('FONT_FILE_SERIF', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf'),
      // Optional folder of royalty-free music for clip beds. Empty or missing
      // means a generated groove is used instead.
      musicDir: str('MUSIC_DIR', '/music'),
      // Use posters and backdrops of upcoming titles from Tunarr in clips.
      artwork: bool('CLIP_ARTWORK', true),
    },
    schedule: {
      // Minutes between generation passes. Each pass tops up whatever is short
      // and replaces the oldest promos, since those name upcoming air times.
      intervalMinutes: num('GENERATE_EVERY_MINUTES', 60),
      // At most this many new clips per pass, to keep LLM/TTS load modest.
      maxNewPerPass: num('MAX_NEW_CLIPS_PER_PASS', 6),
      // How far ahead promos look in the guide.
      promoLookaheadHours: num('PROMO_LOOKAHEAD_HOURS', 6),
    },
    tunarr: {
      url: str('TUNARR_URL', 'http://tunarr:8000').replace(/\/+$/, ''),
      user: str('TUNARR_USER', ''),
      password: str('TUNARR_PASSWORD', ''),
      // Where Tunarr sees the clips folder (its container path), when it differs.
      clipsPath: str('TUNARR_CLIPS_PATH', clipsDir),
      sync: bool('TUNARR_SYNC', true),
      // The Tunarr address TVs and Plex use (for channel logos). Can also be
      // set on the Logos page; a plain-IP TUNARR_URL is used when neither is.
      publicUrl: str('TUNARR_PUBLIC_URL', ''),
      // Optional: only these channel numbers get promos (comma list). Empty = all.
      promoChannels: str('PROMO_CHANNELS', '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0),
    },
    plex: {
      // Optional, for the System page's health checks (Live TV tuner address).
      // Blank = use the Plex server Tunarr is connected to.
      url: str('PLEX_URL', '').replace(/\/+$/, ''),
      token: str('PLEX_TOKEN', ''),
    },
    logos: {
      // Give channels without an icon a logo and keep auto logos current.
      auto: bool('LOGOS_AUTO', true),
    },
    programmer: {
      // Master switch. Channels are only touched once switched on in the web page.
      enabled: bool('PROGRAMMER_ENABLED', true),
      // Plans and history; beside the clips state, outside the folders Tunarr scans.
      file: path.resolve(str('PROGRAMMER_FILE', path.join(clipsDir, 'programmer.json'))),
      // Use the LLM (when LLM_PROVIDER is set) to choose and order films.
      useLlm: bool('PROGRAMMER_USE_LLM', true),
      // Most films shown to the LLM per build, to keep prompts modest.
      maxPool: num('PROGRAMMER_MAX_POOL', 120),
      // Minutes between checks for channels due a rebuild.
      checkEveryMinutes: num('PROGRAMMER_CHECK_MINUTES', 5),
      // Choosing a whole lineup is a long prompt; local models need time.
      llmTimeoutMs: num('PROGRAMMER_LLM_TIMEOUT_MS', 300_000),
      // Host intros per build. "auto" = every feature that airs before the next
      // scheduled rebuild (all of them for manual channels); a number caps it; 0 = none.
      introsPerBuild: ((v) => (v === 'auto' || !Number.isFinite(Number(v)) ? 'auto' : Math.max(0, Number(v))))(
        str('PROGRAMMER_INTROS_PER_BUILD', 'auto').toLowerCase(),
      ) as 'auto' | number,
    },
    http: {
      port: num('PORT', 8090),
    },
    /** How the person watches: plex, jellyfin or web. Only shapes the setup tips. */
    viewer: str('VIEWER', 'plex'),
  };
}

export type Config = ReturnType<typeof loadConfig>;
