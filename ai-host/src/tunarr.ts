// Talks to Tunarr's REST API (checked against chrisbenincasa/tunarr @8895cb4):
//   - keeps one local media source whose libraries are our clip folders,
//   - rescans it after new clips land,
//   - mirrors each folder into a filler list Tunarr channels can use,
//   - reads the guide so promos can name real upcoming programmes.

import { writeFile } from 'node:fs/promises';
import type { Config } from './config.js';
import type { ClipKind } from './scripts.js';

export const SOURCE_NAME = 'AI Host Clips';

export const FOLDERS: Record<ClipKind, string> = {
  'station-id': 'station-ids',
  commercial: 'commercials',
  promo: 'promos',
};

export const FILLER_NAMES: Record<ClipKind, string> = {
  'station-id': 'AI Host · Station IDs',
  commercial: 'AI Host · Fake Commercials',
  promo: 'AI Host · Promos',
};

type LocalSource = {
  id: string;
  type: 'local';
  name: string;
  mediaType: string;
  paths: string[];
  libraries: { id: string; externalKey: string; name: string }[];
};

type ContentProgram = {
  type: 'content';
  id: string;
  duration: number;
  program?: { externalId?: string; title?: string };
  [k: string]: unknown;
};

export type GuideProgram = {
  type: string;
  /** Tunarr's program id, used for artwork. */
  id?: string;
  start: number;
  stop: number;
  title?: string;
  program?: {
    type?: string;
    title?: string;
    summary?: string | null;
    year?: number | null;
    show?: { title?: string };
  };
};

export type GuideChannel = { id: string; name: string; number: number; programs: GuideProgram[] };

export class TunarrClient {
  constructor(
    private cfg: Config['tunarr'],
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cfg.user && this.cfg.password) {
      headers.Authorization = `Basic ${Buffer.from(`${this.cfg.user}:${this.cfg.password}`).toString('base64')}`;
    }
    const res = await this.fetchImpl(`${this.cfg.url}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Tunarr ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async version(): Promise<{ tunarr: string }> {
    return this.req('GET', '/version');
  }

  /** Paths of our clip folders as Tunarr sees them. */
  folderPaths(): Record<ClipKind, string> {
    const base = this.cfg.clipsPath.replace(/\/+$/, '');
    return {
      'station-id': `${base}/${FOLDERS['station-id']}`,
      commercial: `${base}/${FOLDERS.commercial}`,
      promo: `${base}/${FOLDERS.promo}`,
    };
  }

  /** `extraPaths`: more folders to keep in the source (e.g. the programmer's intros). */
  async ensureSource(extraPaths: string[] = []): Promise<LocalSource> {
    const wanted = [...Object.values(this.folderPaths()), ...extraPaths];
    const find = async () =>
      (await this.req<LocalSource[]>('GET', '/media-sources')).find((s) => s.type === 'local' && s.name === SOURCE_NAME);
    let source = await find();
    if (!source) {
      await this.req('POST', '/media-sources', {
        type: 'local',
        name: SOURCE_NAME,
        mediaType: 'other_videos',
        paths: wanted,
        pathReplacements: [],
      });
      source = await find();
      if (!source) throw new Error('Created the clips media source but Tunarr does not list it');
      console.log(`[tunarr] created local media source "${SOURCE_NAME}"`);
    } else if (wanted.some((p) => !source!.paths.includes(p))) {
      await this.req('PUT', `/media-sources/${source.id}`, {
        id: source.id,
        type: 'local',
        name: SOURCE_NAME,
        mediaType: 'other_videos',
        paths: Array.from(new Set([...source.paths, ...wanted])),
        pathReplacements: [],
      });
      source = (await find())!;
      console.log('[tunarr] added missing clip folders to the media source');
    }
    return source;
  }

  /** Starts a scan and waits (up to timeoutMs) for it to finish. */
  async scanAndWait(sourceId: string, timeoutMs = 5 * 60_000, pollMs = 3000): Promise<void> {
    await this.req('POST', `/media-sources/${sourceId}/scan?forceScan=true`);
    const deadline = Date.now() + timeoutMs;
    let sawActivity = false;
    for (let polls = 1; Date.now() < deadline; polls++) {
      await sleep(pollMs);
      const status = await this.req<{ state: string }>('GET', `/media-sources/${sourceId}/all/status`).catch(() => null);
      if (!status) continue;
      if (status.state === 'queued' || status.state === 'in_progress') sawActivity = true;
      // A small scan can finish between polls, so after a few idle polls
      // count it as done even if we never saw it running.
      if (status.state === 'not_scanning' && (sawActivity || polls >= 3)) return;
    }
    console.warn('[tunarr] scan still running after timeout; continuing');
  }

  async libraryPrograms(libraryId: string): Promise<ContentProgram[]> {
    // The first page says how many there are; the rest are fetched a few at a
    // time, so a big library takes seconds rather than minutes.
    const PAGE = 100;
    const url = (offset: number) => `/media-libraries/${libraryId}/programs?limit=${PAGE}&offset=${offset}`;
    const first = await this.req<{ result: ContentProgram[]; total: number }>('GET', url(0));
    const out: ContentProgram[][] = [first.result];
    if (first.result.length < PAGE || first.result.length >= first.total) return first.result;
    const offsets: number[] = [];
    for (let o = PAGE; o < first.total; o += PAGE) offsets.push(o);
    let next = 0;
    const worker = async () => {
      while (next < offsets.length) {
        const i = next++;
        const page = await this.req<{ result: ContentProgram[]; total: number }>('GET', url(offsets[i]!));
        out[i + 1] = page.result;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, offsets.length) }, worker));
    return out.flat();
  }

  /**
   * Makes each kind's filler list hold exactly the clips that exist on disk
   * now (`present` holds Tunarr-side file paths). Lists are created on first
   * run; Tunarr refuses empty lists, so a kind with no clips is left alone.
   */
  async syncFillerLists(source: LocalSource, present: Set<string>): Promise<Record<ClipKind, number>> {
    const lists = await this.req<{ id: string; name: string }[]>('GET', '/filler-lists');
    const paths = this.folderPaths();
    const counts = { 'station-id': 0, commercial: 0, promo: 0 } as Record<ClipKind, number>;
    for (const kind of Object.keys(FOLDERS) as ClipKind[]) {
      const library = source.libraries.find((l) => trimSlash(l.externalKey) === trimSlash(paths[kind]));
      if (!library) continue;
      const programs = (await this.libraryPrograms(library.id)).filter(
        (p) => p.program?.externalId && present.has(p.program.externalId),
      );
      counts[kind] = programs.length;
      if (!programs.length) continue;
      const name = FILLER_NAMES[kind];
      const existing = lists.find((l) => l.name === name);
      if (existing) {
        await this.req('PUT', `/filler-lists/${existing.id}`, { name, programs });
      } else {
        await this.req('POST', '/filler-lists', { name, programs });
        console.log(`[tunarr] created filler list "${name}"`);
      }
    }
    return counts;
  }

  /**
   * Downloads a program's artwork (poster, fanart...) to outPath. Tunarr serves
   * it from Plex/Jellyfin. Returns null when there is none or it isn't an image.
   */
  async artwork(programId: string, type: string, fallbacks: string[], outPath: string): Promise<string | null> {
    const q = fallbacks.length ? `?fallbackArtworkTypes=${fallbacks.map(encodeURIComponent).join(',')}` : '';
    const headers: Record<string, string> = {};
    if (this.cfg.user && this.cfg.password) {
      headers.Authorization = `Basic ${Buffer.from(`${this.cfg.user}:${this.cfg.password}`).toString('base64')}`;
    }
    try {
      const res = await this.fetchImpl(
        `${this.cfg.url}/api/programs/${encodeURIComponent(programId)}/artwork/${encodeURIComponent(type)}${q}`,
        { headers, redirect: 'follow', signal: AbortSignal.timeout(20_000) },
      );
      const ctype = res.headers.get('content-type') ?? '';
      if (!res.ok || !ctype.startsWith('image/')) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1024 || buf.length > 25 * 1024 * 1024) return null;
      await writeFile(outPath, buf);
      return outPath;
    } catch {
      return null;
    }
  }

  async guide(from: Date, to: Date): Promise<GuideChannel[]> {
    const q = `dateFrom=${encodeURIComponent(from.toISOString())}&dateTo=${encodeURIComponent(to.toISOString())}`;
    const byId = await this.req<Record<string, GuideChannel>>('GET', `/guide/channels?${q}`);
    return Object.values(byId).sort((a, b) => a.number - b.number);
  }

  async channels(): Promise<TunarrChannel[]> {
    return (await this.req<TunarrChannel[]>('GET', '/channels')).sort((a, b) => a.number - b.number);
  }

  async mediaSources(): Promise<MediaSourceSummary[]> {
    return this.req('GET', '/media-sources');
  }

  /** Every program in a library, paged. */
  async allLibraryPrograms(libraryId: string): Promise<LibraryProgram[]> {
    return (await this.libraryPrograms(libraryId)) as unknown as LibraryProgram[];
  }

  /** Replaces a channel's whole lineup with these items (Tunarr loops it). */
  async setManualLineup(channelId: string, lineup: ManualLineupItem[]): Promise<void> {
    await this.req('POST', `/channels/${channelId}/programming`, { type: 'manual', lineup, append: false });
  }

  /**
   * Moves the point the channel's lineup counts from. Tunarr has no call for
   * just this, so the channel is read and saved back whole, minus the
   * read-only fields, which is what Tunarr's own settings page does.
   */
  async setChannelStartTime(channelId: string, startTime: number): Promise<void> {
    const ch = await this.req<Record<string, unknown>>('GET', `/channels/${channelId}`);
    const { programCount: _p, transcoding: _t, sessions: _s, fallbackProgramId: _f, ...rest } = ch;
    await this.req('PUT', `/channels/${channelId}`, { ...rest, startTime });
  }

  /** Uploads an image the way Tunarr's channel page does; returns its URL on Tunarr. */
  async uploadImage(name: string, png: Buffer): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), name);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.cfg.user && this.cfg.password) {
      headers.Authorization = `Basic ${Buffer.from(`${this.cfg.user}:${this.cfg.password}`).toString('base64')}`;
    }
    const res = await this.fetchImpl(`${this.cfg.url}/api/upload/image`, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Tunarr POST /upload/image → ${res.status}: ${text.slice(0, 300)}`);
    const body = JSON.parse(text) as { fileUrl?: string };
    if (!body.fileUrl) throw new Error('Tunarr did not return the uploaded image URL');
    return body.fileUrl;
  }

  /** Sets a channel's guide logo (the same field as Tunarr's channel icon upload). */
  async setChannelIcon(channelId: string, url: string): Promise<void> {
    const ch = await this.req<Record<string, unknown>>('GET', `/channels/${channelId}`);
    const { programCount: _p, transcoding: _t, sessions: _s, fallbackProgramId: _f, ...rest } = ch;
    const icon = { width: 0, duration: 0, position: 'bottom-right', ...((ch.icon as object | undefined) ?? {}), path: url };
    await this.req('PUT', `/channels/${channelId}`, { ...rest, icon });
  }
}


// ---- Channel programming (used by the AI programmer) ------------------------

export type TunarrChannel = {
  id: string;
  name: string;
  number: number;
  startTime: number;
  duration: number;
  [k: string]: unknown;
};

export type MediaSourceSummary = {
  id: string;
  type: string;
  name: string;
  libraries: { id: string; name: string; mediaType: string; enabled?: boolean; externalKey?: string }[];
};

/** A movie or episode as /media-libraries/:id/programs returns it. */
export type LibraryProgram = {
  type: 'content';
  id: string;
  duration: number;
  program?: {
    type?: string;
    title?: string;
    year?: number | null;
    rating?: string | null;
    summary?: string | null;
    tagline?: string | null;
    genres?: { name: string }[];
    tags?: string[];
    state?: string;
    directors?: { name: string }[];
    actors?: { name: string }[];
    studios?: { name: string }[];
    libraryId?: string;
    // Episodes only.
    episodeNumber?: number;
    showId?: string | null;
    season?: { id?: string; index?: number; title?: string };
    show?: {
      id?: string;
      uuid?: string;
      title?: string;
      year?: number | null;
      rating?: string | null;
      summary?: string | null;
      genres?: { name: string }[];
      tags?: string[];
    };
    [k: string]: unknown;
  };
};

export type ManualLineupItem =
  | { type: 'content'; id: string; duration: number }
  | { type: 'flex'; duration: number };

function trimSlash(p: string): string {
  return p.replace(/\/+$/, '');
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
