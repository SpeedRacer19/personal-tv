// Health checks for the System page (GET /health/checks). Each check looks for
// a setup problem seen on real installs and says how to fix it:
//   - Tunarr unreachable or the wrong TUNARR_URL
//   - Tunarr's transcode folder not writable (a tmpfs that came back
//     root-owned after a restart: EACCES mkdir /transcode/stream_...) or full
//   - Tunarr's own health checks
//   - too few HDHomeRun tuners for Plex (channel switches fail)
//   - the clips folder not shared with Tunarr, or no channel airing the clips
//   - channel logo links pointing at localhost or an old port
//   - Plex's DVR saved at an address that no longer answers ("Device not found")
//   - the voice engine or the AI writer not reachable, token limit reached
// Everything here only reads (GET requests, file stats); nothing is changed.
// Plex checks use PLEX_URL/PLEX_TOKEN, else the Plex server Tunarr already has.

import { access, constants, statfs } from 'node:fs/promises';
import type { Config } from './config.js';
import type { ClipKind } from './scripts.js';
import type { PassResult } from './station.js';
import { FILLER_NAMES, FOLDERS, SOURCE_NAME } from './tunarr.js';

export type CheckStatus = 'ok' | 'warn' | 'bad' | 'info' | 'skip';

export type CheckResult = {
  id: string;
  area: 'Tunarr' | 'Streaming' | 'Plex' | 'Clips' | 'Logos' | 'Voice' | 'AI writer';
  title: string;
  status: CheckStatus;
  detail: string;
  /** What to do about it, when there is something to do. */
  fix?: string;
};

export type HealthReport = {
  checkedAt: string;
  summary: Record<CheckStatus, number>;
  overall: 'ok' | 'warn' | 'bad';
  checks: CheckResult[];
};

type BudgetSummary = {
  limits: { dailyTokens: number; monthlyTokens: number };
  today: { total: number };
  month: { total: number };
  blocked: string | null;
};

export type HealthDeps = {
  cfg: Config;
  clipCounts: () => Partial<Record<ClipKind, number>>;
  lastPass: () => PassResult | null;
  budget: () => BudgetSummary | null;
  /** The Tunarr address TVs and Plex use (Logos page / TUNARR_PUBLIC_URL). */
  publicUrl: () => string;
  /** False when LLM_PROVIDER is unset or incomplete (templates only). */
  llmActive: boolean;
  fetch?: typeof fetch;
  now?: () => number;
};

const TIMEOUT_MS = 8000;
/** An EACCES newer than this counts as current. */
const RECENT_MS = 6 * 3600_000;

export const TRANSCODE_FIX =
  'In Unraid, edit the Tunarr container and set Extra Parameters to ' +
  '--mount type=tmpfs,destination=/transcode,tmpfs-size=4G,tmpfs-mode=1777 ' +
  '(with --mount it must be tmpfs-mode=, plain mode= is refused). Quick fix until the next restart: ' +
  'docker exec -u 0 Tunarr chmod 1777 /transcode';

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Turns a fetch failure into words a person can act on. */
export function explainFetchError(err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e instanceof HttpError) return e.message;
  const code = e.cause?.code ?? '';
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return 'no answer within 8 seconds';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'the name does not resolve (DNS)';
  if (code === 'ECONNREFUSED') return 'connection refused, nothing is listening on that port';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'host unreachable';
  if (code === 'ECONNRESET') return 'connection reset';
  return e.cause?.message || e.message || String(err);
}

function hostPort(u: string): string {
  try {
    const x = new URL(u);
    return `${x.hostname}:${x.port || (x.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    return '';
  }
}

const isLoopback = (h: string) => /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/i.test(h);
/** Docker's default bridge ranges: container addresses that change on recreate. */
const isDockerIp = (h: string) => /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h);
const isBareName = (h: string) => !h.includes('.') && !h.includes(':') && !isLoopback(h);

export class HealthChecker {
  private fetchImpl: typeof fetch;
  private now: () => number;
  private cache: { at: number; report: HealthReport } | null = null;
  private running: Promise<HealthReport> | null = null;

  constructor(private deps: HealthDeps) {
    this.fetchImpl = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
  }

  /** Cached for a minute so page refreshes don't hammer Tunarr and Plex. */
  async report(force = false): Promise<HealthReport> {
    if (!force && this.cache && this.now() - this.cache.at < 60_000) return this.cache.report;
    this.running ??= this.runAll().finally(() => {
      this.running = null;
    });
    const report = await this.running;
    this.cache = { at: this.now(), report };
    return report;
  }

  async runAll(): Promise<HealthReport> {
    const groups = await Promise.all([this.tunarrChecks(), this.plexChecks(), this.localChecks(), this.voiceChecks(), this.llmChecks()]);
    const checks = groups.flat();
    const summary: Record<CheckStatus, number> = { ok: 0, warn: 0, bad: 0, info: 0, skip: 0 };
    for (const c of checks) summary[c.status]++;
    return {
      checkedAt: new Date(this.now()).toISOString(),
      summary,
      overall: summary.bad ? 'bad' : summary.warn ? 'warn' : 'ok',
      checks,
    };
  }

  // ---------- HTTP helpers ----------

  private async get(url: string, headers: Record<string, string> = {}): Promise<Response> {
    const res = await this.fetchImpl(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 160).replace(/\s+/g, ' ');
      throw new HttpError(res.status, `HTTP ${res.status}${body ? `: ${body}` : ''}`);
    }
    return res;
  }

  private tunarrHeaders(): Record<string, string> {
    const t = this.deps.cfg.tunarr;
    const h: Record<string, string> = { Accept: 'application/json' };
    if (t.user && t.password) h.Authorization = `Basic ${Buffer.from(`${t.user}:${t.password}`).toString('base64')}`;
    return h;
  }

  private async tunarr<T>(path: string): Promise<T> {
    const res = await this.get(`${this.deps.cfg.tunarr.url}${path}`, this.tunarrHeaders());
    return (await res.json()) as T;
  }

  private async tunarrText(path: string): Promise<string> {
    return (await this.get(`${this.deps.cfg.tunarr.url}${path}`, this.tunarrHeaders())).text();
  }

  // ---------- Tunarr ----------

  async tunarrChecks(): Promise<CheckResult[]> {
    const t = this.deps.cfg.tunarr;
    if (!t.sync) {
      return [{ id: 'tunarr-reach', area: 'Tunarr', title: 'Tunarr connection', status: 'skip', detail: 'TUNARR_SYNC is off, so the AI host does not talk to Tunarr.' }];
    }
    let version = '';
    try {
      version = (await this.tunarr<{ tunarr?: string }>('/api/version')).tunarr ?? '';
    } catch (err) {
      const why = explainFetchError(err);
      const status = err instanceof HttpError ? err.status : 0;
      let fix = `On the Setup page's Tunarr step (or TUNARR_URL), set the address the AI host container can reach. On the same Docker network that is http://<Tunarr container name>:8000 (the port inside the container, not the host port); otherwise http://<server IP>:<host port>.`;
      if (status === 401 || status === 403) fix = 'Tunarr wants a login: set TUNARR_USER and TUNARR_PASSWORD.';
      else if (status === 404) fix = 'Something answered at TUNARR_URL but it is not Tunarr\'s API. Check the address and port.';
      return [
        { id: 'tunarr-reach', area: 'Tunarr', title: 'Tunarr connection', status: 'bad', detail: `Could not reach Tunarr at ${t.url}: ${why}.`, fix },
        ...['Transcode folder', 'Tuners for Plex', 'Clips folder shared with Tunarr', 'Channel logos'].map(
          (title): CheckResult => ({ id: `skip-${title}`, area: 'Tunarr', title, status: 'skip', detail: 'Needs a working Tunarr connection.' }),
        ),
      ];
    }
    const reach: CheckResult = {
      id: 'tunarr-reach',
      area: 'Tunarr',
      title: 'Tunarr connection',
      status: 'ok',
      detail: `Tunarr ${version || '(version unknown)'} answers at ${t.url}.`,
    };
    const rest = await Promise.all([
      this.tunarrOwnHealth(),
      this.transcode(),
      this.tuners(),
      this.clipsShared(),
      this.logos(),
    ]);
    return [reach, ...rest.flat()];
  }

  /** Tunarr's own checks (FFmpeg version, hardware acceleration, ...). */
  async tunarrOwnHealth(): Promise<CheckResult[]> {
    let results: Record<string, { type: string; context?: string }>;
    try {
      results = await this.tunarr('/api/system/health');
    } catch {
      return []; // Older Tunarr without the endpoint: nothing to add.
    }
    const pretty = (id: string) => id.replace(/HealthCheck$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
    const bad = Object.entries(results).filter(([, r]) => r && r.type !== 'healthy');
    if (!bad.length) {
      return [{ id: 'tunarr-own', area: 'Tunarr', title: "Tunarr's own checks", status: 'ok', detail: `All ${Object.keys(results).length} pass.` }];
    }
    return bad.map(([id, r]) => ({
      id: `tunarr-own-${id}`,
      area: 'Tunarr' as const,
      title: `Tunarr: ${pretty(id)}`,
      status: r.type === 'error' ? 'bad' : r.type === 'warning' ? 'warn' : 'info',
      detail: r.context || r.type,
      fix: 'Tunarr reports this itself; see Tunarr → Settings and its System page.',
    }));
  }

  /**
   * Tunarr can't be asked whether its transcode folder is writable, so read its
   * log for permission and disk-full errors on stream folders.
   */
  async transcode(): Promise<CheckResult[]> {
    const base = { id: 'transcode', area: 'Streaming' as const, title: 'Transcode folder' };
    let dir = '';
    try {
      dir = (await this.tunarr<{ transcodeDirectory?: string }>('/api/ffmpeg-settings')).transcodeDirectory ?? '';
    } catch {}
    let log = '';
    try {
      log = await this.tunarrText('/api/system/debug/logs?download=true&lineLimit=4000');
    } catch {}
    const hit = log ? scanTunarrLog(log, this.now()) : null;
    const where = dir || 'Tunarr\'s /config folder (no transcode path set)';
    if (hit?.kind === 'eacces') {
      const recent = hit.ageMs !== null && hit.ageMs < RECENT_MS;
      return [{
        ...base,
        status: recent ? 'bad' : 'warn',
        detail: `Tunarr could not write its stream files ${hit.ageMs !== null ? ago(hit.ageMs) : 'recently'} (permission denied${hit.path ? ` on ${hit.path}` : ''}). Every channel fails to play while this lasts.${recent ? '' : ' It may be fixed already; this clears once the error leaves Tunarr\'s log.'}`,
        fix: TRANSCODE_FIX,
      }];
    }
    if (hit?.kind === 'enospc') {
      return [{
        ...base,
        status: hit.ageMs !== null && hit.ageMs < RECENT_MS ? 'bad' : 'warn',
        detail: `Tunarr ran out of space writing stream files ${hit.ageMs !== null ? ago(hit.ageMs) : 'recently'}${hit.path ? ` (${hit.path})` : ''}.`,
        fix: 'Give the transcode folder more room, e.g. raise tmpfs-size=4G to 6G in the Tunarr container\'s Extra Parameters, or play fewer streams at once.',
      }];
    }
    if (!dir) {
      return [{
        ...base,
        status: 'info',
        detail: `Streams are written to ${where}. That works, but on Unraid it keeps the cache drive busy and hot.`,
        fix: `Optional: add a RAM folder to Tunarr (${TRANSCODE_FIX.split(' Quick fix')[0]}), then set Tunarr → Settings → FFmpeg → Transcode Path to /transcode.`,
      }];
    }
    return [{ ...base, status: 'ok', detail: `Tunarr writes streams to ${dir}${log ? ' and its log shows no permission or disk-full errors' : ' (its log could not be read)'}.` }];
  }

  async tuners(): Promise<CheckResult[]> {
    const base = { id: 'tuners', area: 'Streaming' as const, title: 'Tuners for Plex' };
    try {
      const { tunerCount } = await this.tunarr<{ tunerCount?: number }>('/api/hdhr-settings');
      const n = Number(tunerCount ?? 2);
      const fix = 'Tunarr → Settings → HDHR → Tuner count: set it to 4 or more, then in Plex open Live TV & DVR settings so Plex picks up the new count.';
      if (n < 2) return [{ ...base, status: 'bad', detail: `Tunarr offers ${n} tuner. Plex keeps a tuner busy for a while after you change channel, so the next channel often fails to start.`, fix }];
      if (n < 4) return [{ ...base, status: 'warn', detail: `Tunarr offers ${n} tuners. Quick channel switches, or two TVs at once, can fail with "tuner not available".`, fix }];
      return [{ ...base, status: 'ok', detail: `Tunarr offers ${n} tuners.` }];
    } catch (err) {
      return [{ ...base, status: 'skip', detail: `Could not read Tunarr's HDHR settings: ${explainFetchError(err)}.` }];
    }
  }

  async clipsShared(): Promise<CheckResult[]> {
    const t = this.deps.cfg.tunarr;
    const base = { id: 'clips-shared', area: 'Clips' as const, title: 'Clips folder shared with Tunarr' };
    const counts = this.deps.clipCounts();
    const onDisk = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
    const tunarrBase = t.clipsPath.replace(/\/+$/, '');
    const shareFix =
      `Map the same host folder into both containers: the AI host's ${this.deps.cfg.clips.dir} (read/write) and Tunarr's ${tunarrBase} (read-only), e.g. /mnt/user/appdata/personal-tv/clips. ` +
      `If Tunarr uses another path inside its container, set TUNARR_CLIPS_PATH to it. Then press Make clips now (it rescans).`;
    const out: CheckResult[] = [];
    try {
      type Src = { id: string; type: string; name: string; paths?: string[]; libraries?: { id: string; externalKey?: string; name: string }[] };
      const sources = await this.tunarr<Src[]>('/api/media-sources');
      const src = sources.find((s) => s.type === 'local' && s.name === SOURCE_NAME);
      if (!src) {
        out.push({
          ...base,
          status: this.deps.lastPass() ? 'warn' : 'info',
          detail: `Tunarr has no "${SOURCE_NAME}" media source yet. The AI host creates it on its first sync with Tunarr.`,
          fix: this.deps.lastPass() ? 'Press Make clips now and check the Last clip pass card for the Tunarr error.' : undefined,
        });
      } else {
        let seen = 0;
        const missing: string[] = [];
        for (const [kind, folder] of Object.entries(FOLDERS) as [ClipKind, string][]) {
          const want = `${tunarrBase}/${folder}`;
          const lib = src.libraries?.find((l) => (l.externalKey ?? '').replace(/\/+$/, '') === want);
          if (!lib) continue;
          try {
            const r = await this.tunarr<{ total?: number; result?: unknown[] }>(`/api/media-libraries/${lib.id}/programs?limit=1&offset=0`);
            const n = r.total ?? r.result?.length ?? 0;
            seen += n;
            if (!n && (counts[kind] ?? 0) > 0) missing.push(folder);
          } catch {}
        }
        if (onDisk > 0 && seen === 0) {
          out.push({ ...base, status: 'bad', detail: `The AI host has ${onDisk} clips, but Tunarr finds none in ${tunarrBase}. Tunarr is probably looking at a different (empty) folder.`, fix: shareFix });
        } else if (missing.length) {
          out.push({ ...base, status: 'warn', detail: `Tunarr sees ${seen} clips but none in ${missing.join(', ')}, where the AI host has some. A rescan usually fixes this.`, fix: 'Press Make clips now, or rescan "AI Host Clips" in Tunarr → Settings → Media Sources.' });
        } else {
          out.push({ ...base, status: 'ok', detail: `Tunarr sees ${seen} clips in ${tunarrBase} (${onDisk} on disk here).` });
        }
      }

      // Are the filler lists on any channel?
      const lists = await this.tunarr<{ id: string; name: string }[]>('/api/filler-lists');
      const ours = new Set(lists.filter((l) => Object.values(FILLER_NAMES).includes(l.name)).map((l) => l.id));
      const channels = await this.tunarr<{ name: string; fillerCollections?: { id: string }[] }[]>('/api/channels');
      const known = channels.filter((c) => Array.isArray(c.fillerCollections));
      if (ours.size && known.length) {
        const airing = known.filter((c) => c.fillerCollections!.some((f) => ours.has(f.id)));
        out.push(
          airing.length
            ? { id: 'filler-in-use', area: 'Clips', title: 'Channels airing the clips', status: 'ok', detail: `${airing.length} of ${channels.length} channels use the AI Host filler lists.` }
            : {
                id: 'filler-in-use',
                area: 'Clips',
                title: 'Channels airing the clips',
                status: 'warn',
                detail: 'No channel uses the AI Host filler lists, so the station IDs, ads and promos never air.',
                fix: 'In Tunarr open a channel → Filler, add "AI Host · Station IDs", "AI Host · Fake Commercials" and "AI Host · Promos", and save. Channels the Programmer manages get them automatically.',
              },
        );
      }
    } catch (err) {
      out.push({ ...base, status: 'skip', detail: `Could not read Tunarr's media sources: ${explainFetchError(err)}.` });
    }
    return out;
  }

  /** Logo links Plex and TVs follow must use an address they can reach. */
  async logos(): Promise<CheckResult[]> {
    const base = { id: 'logos', area: 'Logos' as const, title: 'Channel logo links' };
    let channels: { name: string; number: number; icon?: { path?: string } }[];
    try {
      channels = await this.tunarr('/api/channels');
    } catch (err) {
      return [{ ...base, status: 'skip', detail: `Could not read Tunarr's channels: ${explainFetchError(err)}.` }];
    }
    const pub = this.deps.publicUrl();
    const pubHp = pub ? hostPort(pub) : '';
    const withIcon = channels.filter((c) => /^https?:\/\//i.test(c.icon?.path ?? ''));
    if (!withIcon.length) {
      return [{ ...base, status: 'info', detail: 'No channel has a logo yet.', fix: 'The Logos page can make and set them.' }];
    }
    const broken: string[] = [];
    const stale: string[] = [];
    const origins = new Map<string, string[]>();
    for (const c of withIcon) {
      let u: URL;
      try {
        u = new URL(c.icon!.path!);
      } catch {
        continue;
      }
      const label = `${c.number} ${c.name}`;
      if (isLoopback(u.hostname) || isBareName(u.hostname)) broken.push(`${label} (${u.host})`);
      else if (pubHp && hostPort(u.href) !== pubHp) stale.push(`${label} (${u.host})`);
      else origins.set(u.href, [...(origins.get(u.href) ?? []), label]);
    }
    // Fetch one logo per address to make sure it answers.
    const byOrigin = new Map<string, string>();
    for (const href of origins.keys()) byOrigin.set(new URL(href).origin, byOrigin.get(new URL(href).origin) ?? href);
    for (const href of byOrigin.values()) {
      try {
        await this.get(href);
      } catch (err) {
        stale.push(`${origins.get(href)![0]} (${new URL(href).host}: ${explainFetchError(err)})`);
      }
    }
    const fix = `Open the Logos page, set "Tunarr address your TVs use" to ${pub || 'http://<server IP>:<Tunarr host port>'}, and press Apply to re-upload the logos. Hand-made logos: re-upload them in Tunarr.`;
    if (broken.length) {
      return [{ ...base, status: 'bad', detail: `${broken.length} logo links use an address TVs can't open: ${list(broken)}.`, fix }];
    }
    if (stale.length) {
      return [{ ...base, status: 'warn', detail: `${stale.length} logo links point at another address${pub ? ` than ${pub}` : ''} or don't answer: ${list(stale)}. Logos show blank in Plex.`, fix }];
    }
    return [{ ...base, status: 'ok', detail: `${withIcon.length} channel logo${withIcon.length === 1 ? "" : "s"} link${withIcon.length === 1 ? "s" : ""} to ${pub || [...byOrigin.keys()].join(', ')} and load.` }];
  }

  // ---------- Plex ----------

  private async plexServer(): Promise<{ url: string; token: string; from: string } | null> {
    const p = this.deps.cfg.plex;
    if (p.url && p.token) return { url: p.url, token: p.token, from: 'PLEX_URL' };
    if (!this.deps.cfg.tunarr.sync) return null;
    try {
      const sources = await this.tunarr<{ type: string; name: string; uri?: string; accessToken?: string }[]>('/api/media-sources');
      const s = sources.find((x) => x.type === 'plex' && x.uri && x.accessToken);
      if (s) return { url: p.url || s.uri!.replace(/\/+$/, ''), token: p.token || s.accessToken!, from: `Tunarr's Plex source "${s.name}"` };
    } catch {}
    return null;
  }

  async plexChecks(): Promise<CheckResult[]> {
    const plex = await this.plexServer();
    if (!plex) {
      return [{ id: 'plex', area: 'Plex', title: 'Plex Live TV', status: 'skip', detail: 'No Plex server set (PLEX_URL and PLEX_TOKEN), and none found in Tunarr.' }];
    }
    const headers = { Accept: 'application/json', 'X-Plex-Token': plex.token };
    try {
      await this.get(`${plex.url}/identity`, { Accept: 'application/json' });
    } catch (err) {
      return [{
        id: 'plex-reach',
        area: 'Plex',
        title: 'Plex server',
        status: 'warn',
        detail: `Could not reach Plex at ${plex.url} (from ${plex.from}): ${explainFetchError(err)}. Live TV checks skipped.`,
        fix: 'On the Setup page\'s Watching step (or PLEX_URL), set a Plex address the AI host can reach, e.g. http://<server IP>:32400 (a public plex.example.com name may not resolve inside Docker).',
      }];
    }
    type Device = { uri?: string; uuid?: string; make?: string; model?: string; status?: string; state?: string; title?: string };
    type Dvr = { key?: string; title?: string; Device?: Device[] };
    let dvrs: Dvr[];
    try {
      const j = (await (await this.get(`${plex.url}/livetv/dvrs`, headers)).json()) as { MediaContainer?: { Dvr?: Dvr[] } };
      dvrs = j.MediaContainer?.Dvr ?? [];
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 0;
      return [{
        id: 'plex-dvr',
        area: 'Plex',
        title: 'Plex Live TV',
        status: 'warn',
        detail: `Plex refused the Live TV query: ${explainFetchError(err)}.`,
        fix: status === 401 ? 'The Plex token is wrong or expired: set PLEX_TOKEN (or reconnect Plex in Tunarr).' : undefined,
      }];
    }
    const pub = this.deps.publicUrl();
    const addFix = `In Plex → Settings → Live TV & DVR, remove the Tunarr DVR and add it again by typing ${pub || 'http://<server IP>:<Tunarr host port>'} (the server's address, not a container address). Re-pick the guide (XMLTV) afterwards.`;
    const devices = dvrs.flatMap((d) => d.Device ?? []);
    const tunarrDevices = devices.filter((d) => /tunarr/i.test(`${d.uuid} ${d.make} ${d.title}`) || (pub && hostPort(d.uri ?? '') === hostPort(pub)));
    const candidates = tunarrDevices.length ? tunarrDevices : devices;
    if (!candidates.length) {
      return [{ id: 'plex-dvr', area: 'Plex', title: 'Plex Live TV', status: 'warn', detail: 'Plex has no Live TV tuner set up, so Tunarr channels are not in Plex.', fix: addFix }];
    }
    const out: CheckResult[] = [];
    for (const d of candidates) {
      const uri = (d.uri ?? '').replace(/\/+$/, '');
      const base = { id: `plex-dvr-${d.uuid ?? uri}`, area: 'Plex' as const, title: `Plex tuner at ${uri || '(no address)'}` };
      if (!uri) continue;
      const host = new URL(uri).hostname;
      let answers = true;
      let why = '';
      try {
        await this.get(`${uri}/discover.json`, { Accept: 'application/json' });
      } catch (err) {
        answers = false;
        why = explainFetchError(err);
      }
      const dead = /dead|offline|unavailable/i.test(`${d.status ?? ''} ${d.state ?? ''}`);
      if (!answers || dead) {
        out.push({ ...base, status: 'bad', detail: `Plex uses ${uri}, which ${answers ? 'Plex marks as offline' : `doesn't answer (${why})`}. Plex shows "Device not found" or no channels. This happens when Tunarr's container is recreated or its port changes.`, fix: addFix });
      } else if (isDockerIp(host) || isLoopback(host) || isBareName(host)) {
        out.push({ ...base, status: 'warn', detail: `Plex saved a container address (${host}). It works now but changes when Tunarr's container is recreated.`, fix: addFix });
      } else if (pub && hostPort(uri) !== hostPort(pub)) {
        out.push({ ...base, status: 'warn', detail: `Plex uses ${uri}, but TVs are set to use ${pub}. Stream and logo links Plex hands out follow the address Plex saved.`, fix: addFix });
      } else {
        out.push({ ...base, status: 'ok', detail: `Plex's tuner ${uri} answers.` });
      }
    }
    return out;
  }

  // ---------- Local: clips folder, last pass ----------

  async localChecks(): Promise<CheckResult[]> {
    const dir = this.deps.cfg.clips.dir;
    const out: CheckResult[] = [];
    try {
      await access(dir, constants.W_OK);
      let free = '';
      let low = false;
      try {
        const s = await statfs(dir);
        const bytes = s.bavail * s.bsize;
        free = `, ${(bytes / 1e9).toFixed(1)} GB free`;
        low = bytes < 1e9;
      } catch {}
      out.push(
        low
          ? { id: 'clips-dir', area: 'Clips', title: 'Clips folder', status: 'warn', detail: `${dir} is writable but nearly full${free}.`, fix: 'Free some space on that share; clips need a few hundred MB.' }
          : { id: 'clips-dir', area: 'Clips', title: 'Clips folder', status: 'ok', detail: `${dir} is writable${free}.` },
      );
    } catch (err) {
      out.push({
        id: 'clips-dir',
        area: 'Clips',
        title: 'Clips folder',
        status: 'bad',
        detail: `The AI host can't write to ${dir}: ${(err as Error).message}.`,
        fix: 'Map a host folder to /clips read/write in the AI host container (e.g. /mnt/user/appdata/personal-tv/clips) and make sure it is owned by the user the container runs as.',
      });
    }
    const p = this.deps.lastPass();
    if (p) {
      if (this.deps.cfg.tunarr.sync && !p.tunarr.synced && p.tunarr.error) {
        out.push({ id: 'last-sync', area: 'Clips', title: 'Last Tunarr sync', status: 'warn', detail: `The last clip pass could not update Tunarr: ${p.tunarr.error.slice(0, 300)}`, fix: 'It retries every 5 minutes; the checks above usually show why.' });
      }
      if (p.failures.length) {
        out.push({
          id: 'last-pass',
          area: 'Clips',
          title: 'Last clip pass',
          status: p.made.length ? 'info' : 'warn',
          detail: `${p.made.length} made, ${p.failures.length} failed. First failure: ${p.failures[0]!.slice(0, 300)}`,
        });
      }
    }
    return out;
  }

  // ---------- Voice ----------

  async voiceChecks(): Promise<CheckResult[]> {
    const t = this.deps.cfg.tts;
    const base = { id: 'voice', area: 'Voice' as const, title: `Voice (${t.engine})` };
    const exists = async (p: string) => access(p).then(() => true, () => false);
    const piperOk = async () => (await exists(t.piperVoice)) ? null : `Piper voice file ${t.piperVoice} is missing`;
    switch (t.engine) {
      case 'none':
        return [{ ...base, status: 'info', detail: 'TTS_ENGINE=none: clips are silent.' }];
      case 'piper': {
        const p = await piperOk();
        return [p ? { ...base, status: 'bad', detail: `${p}.`, fix: 'Set PIPER_VOICE to a .onnx voice inside the container, or use the image\'s default.' } : { ...base, status: 'ok', detail: 'Piper voice file found.' }];
      }
      case 'kokoro': {
        const missing = [];
        for (const f of [t.kokoroPython, t.kokoroModel, t.kokoroVoicesFile]) if (!(await exists(f))) missing.push(f);
        if (missing.length) {
          return [{ ...base, status: 'warn', detail: `Kokoro is not in this image (missing ${missing.join(', ')}), so the voice falls back to Piper.`, fix: 'Use the all-in-one image (ghcr.io/speedracer19/personal-tv-ai-host:aio) for Kokoro, or set TTS_ENGINE=subwave to use the Kokoro in Sub/Wave.' }];
        }
        return [{ ...base, status: 'ok', detail: 'Built-in Kokoro model and voices found.' }];
      }
      case 'subwave': {
        if (!t.subwaveUser || !t.subwavePassword) {
          return [{ ...base, status: 'bad', detail: 'SUBWAVE_USER and SUBWAVE_PASSWORD are not set, so clips use Piper instead.', fix: 'Enter the Sub/Wave admin login on the Setup page\'s Voice step (or SUBWAVE_USER and SUBWAVE_PASSWORD).' }];
        }
        try {
          const res = await this.fetchImpl(t.subwaveUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
          await res.body?.cancel();
          return [{ ...base, status: 'ok', detail: `Sub/Wave answers at ${t.subwaveUrl} (engine ${t.subwaveEngine}).` }];
        } catch (err) {
          return [{ ...base, status: 'bad', detail: `Sub/Wave at ${t.subwaveUrl} doesn't answer (${explainFetchError(err)}), so clips use Piper.`, fix: 'On the Setup page\'s Voice step (or SUBWAVE_URL), set the Sub/Wave container address, e.g. http://subwave on the same Docker network, or http://<server IP>:<port>.' }];
        }
      }
      case 'openai': {
        if (!t.openaiApiKey) return [{ ...base, status: 'bad', detail: 'TTS_API_KEY is not set, so clips use Piper.', fix: 'Set TTS_API_KEY, or pick another TTS_ENGINE.' }];
        try {
          await this.get(`${t.openaiBaseUrl.replace(/\/+$/, '')}/models`, { Authorization: `Bearer ${t.openaiApiKey}` });
          return [{ ...base, status: 'ok', detail: `${t.openaiBaseUrl} accepts the key.` }];
        } catch (err) {
          return [{ ...base, status: 'bad', detail: `${t.openaiBaseUrl}: ${explainFetchError(err)}. Clips use Piper.`, fix: 'Check TTS_BASE_URL and TTS_API_KEY.' }];
        }
      }
      default:
        return [{ ...base, status: 'warn', detail: `Unknown TTS_ENGINE "${t.engine}".`, fix: 'Use piper, kokoro, subwave, openai or none.' }];
    }
  }

  // ---------- AI writer ----------

  async llmChecks(): Promise<CheckResult[]> {
    const l = this.deps.cfg.llm;
    const base = { id: 'llm', area: 'AI writer' as const, title: `AI writer (${l.provider})` };
    if (l.provider === 'none' || !this.deps.llmActive) {
      return [{
        ...base,
        status: 'info',
        detail: l.provider === 'none' ? 'No AI writer set (LLM_PROVIDER), so clips use built-in scripts and the Programmer its built-in rules.' : 'LLM_PROVIDER is set but incomplete, so built-in scripts are used.',
        fix: l.provider === 'none' ? undefined : 'Ollama needs LLM_MODEL; OpenAI needs LLM_API_KEY (or LLM_BASE_URL for a local server); Anthropic needs LLM_API_KEY.',
      }];
    }
    const out: CheckResult[] = [];
    try {
      let models: string[] = [];
      if (l.provider === 'ollama') {
        const url = (l.baseUrl || 'http://ollama:11434').replace(/\/+$/, '').replace(/\/api$/, '');
        const j = (await (await this.get(`${url}/api/tags`)).json()) as { models?: { name: string }[] };
        models = (j.models ?? []).map((m) => m.name);
      } else if (l.provider === 'openai') {
        const url = (l.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
        const j = (await (await this.get(`${url}/models`, l.apiKey ? { Authorization: `Bearer ${l.apiKey}` } : {})).json()) as { data?: { id: string }[] };
        models = (j.data ?? []).map((m) => m.id);
      } else if (l.provider === 'anthropic') {
        const url = (l.baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
        const j = (await (await this.get(`${url}/models?limit=1000`, { 'x-api-key': l.apiKey, 'anthropic-version': '2023-06-01' })).json()) as { data?: { id: string }[] };
        models = (j.data ?? []).map((m) => m.id);
      }
      const model = l.model;
      const found = !model || !models.length || models.some((m) => m === model || m === `${model}:latest` || m.split(':')[0] === model);
      out.push(
        found
          ? { ...base, status: 'ok', detail: `Reachable${model ? `; model ${model} is available` : ''}.` }
          : { ...base, status: 'bad', detail: `Reachable, but model "${model}" is not in its list (${models.slice(0, 6).join(', ')}${models.length > 6 ? ', ...' : ''}).`, fix: l.provider === 'ollama' ? `Run "ollama pull ${model}" or set LLM_MODEL to one of those.` : 'Set LLM_MODEL to a model the server offers; retired models disappear from the list.' },
      );
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 0;
      out.push({
        ...base,
        status: 'bad',
        detail: `Could not reach the AI writer: ${explainFetchError(err)}. Clips fall back to built-in scripts.`,
        fix: status === 401 || status === 403 ? 'The API key was refused: check LLM_API_KEY.' : 'Check LLM_BASE_URL (for Ollama, e.g. http://<server IP>:11434).',
      });
    }
    const b = this.deps.budget();
    if (b) {
      const pct = (used: number, limit: number) => (limit > 0 ? used / limit : 0);
      const worst = Math.max(pct(b.today.total, b.limits.dailyTokens), pct(b.month.total, b.limits.monthlyTokens));
      if (b.blocked) {
        out.push({ id: 'tokens', area: 'AI writer', title: 'Token limits', status: 'warn', detail: `Paused: ${b.blocked}. Built-in scripts are used until it resets.`, fix: 'Raise the limits in AI token limits below, or wait for the reset.' });
      } else if (worst >= 0.8) {
        out.push({ id: 'tokens', area: 'AI writer', title: 'Token limits', status: 'info', detail: `${Math.round(worst * 100)}% of a token limit used.` });
      } else {
        out.push({ id: 'tokens', area: 'AI writer', title: 'Token limits', status: 'ok', detail: b.limits.dailyTokens || b.limits.monthlyTokens ? 'Within limits.' : 'No limits set.' });
      }
    }
    return out;
  }
}

function list(items: string[]): string {
  return items.length > 4 ? `${items.slice(0, 4).join(', ')} and ${items.length - 4} more` : items.join(', ');
}

function ago(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 2) return 'just now';
  if (m < 120) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`;
}

/**
 * Finds the newest stream-folder permission or disk-full error in Tunarr's
 * log (JSON lines, newest first or last; both work).
 */
export function scanTunarrLog(text: string, now: number): { kind: 'eacces' | 'enospc'; ageMs: number | null; path: string } | null {
  let best: { kind: 'eacces' | 'enospc'; time: number | null; path: string } | null = null;
  for (const line of text.split('\n')) {
    const kind = /EACCES|permission denied/i.test(line) ? 'eacces' : /ENOSPC|no space left/i.test(line) ? 'enospc' : null;
    if (!kind) continue;
    // Only stream/transcode folders; ignore unrelated permission noise.
    if (!/transcode|stream|mkdir|hls|ffmpeg/i.test(line)) continue;
    let time: number | null = null;
    try {
      const j = JSON.parse(line) as { time?: number | string };
      time = typeof j.time === 'number' ? j.time : j.time ? Date.parse(j.time) : null;
    } catch {
      const m = line.match(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/);
      time = m ? Date.parse(m[0]) : null;
    }
    if (time !== null && Number.isNaN(time)) time = null;
    const path = line.match(/'(\/[^']+)'/)?.[1] ?? '';
    if (!best || (time !== null && (best.time === null || time > best.time))) best = { kind, time, path };
  }
  return best ? { kind: best.kind, ageMs: best.time === null ? null : Math.max(0, now - best.time), path: best.path } : null;
}
