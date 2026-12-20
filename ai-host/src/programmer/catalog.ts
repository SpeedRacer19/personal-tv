// The movie catalog as Tunarr knows it from Plex/Jellyfin/Emby: titles,
// years, content ratings, genres, labels/collections (where Kometa's work
// shows up) and summaries. Plus the hard rules every pick must pass.

import type { LibraryProgram, TunarrClient } from '../tunarr.js';
import { SOURCE_NAME } from '../tunarr.js';
import type { Plan } from './plans.js';

export type Episode = {
  id: string;
  title: string;
  season: number;
  episode: number;
  durationMs: number;
  summary: string;
};

/**
 * One schedulable thing: a movie, or a TV show (whose episodes air in order,
 * a block at a time). Shows carry the show's own metadata, which is where
 * Plex/Jellyfin keep the rating, genres and collections for TV.
 */
export type Film = {
  kind: 'movie' | 'show';
  id: string;
  title: string;
  year: number | null;
  rating: string | null;
  durationMs: number;
  genres: string[];
  tags: string[];
  summary: string;
  libraryId: string;
  directors: string[];
  actors: string[];
  studios: string[];
  /** Shows only: episodes in air order (season, then episode), specials left out. */
  episodes?: Episode[];
};

export type Library = { id: string; name: string; source: string; mediaType: string };

export type Catalog = { libraries: Library[]; films: Film[]; skippedNoDuration: number; loadedAt: number };

export async function loadCatalog(tunarr: TunarrClient): Promise<Catalog> {
  const sources = await tunarr.mediaSources();
  const libraries: Library[] = [];
  for (const s of sources) {
    if (s.type === 'local' && s.name === SOURCE_NAME) continue; // our own clips
    for (const l of s.libraries ?? []) {
      if ((l.mediaType !== 'movies' && l.mediaType !== 'shows') || l.enabled === false) continue;
      libraries.push({ id: l.id, name: l.name, source: s.name, mediaType: l.mediaType });
    }
  }
  const films: Film[] = [];
  let skippedNoDuration = 0;
  for (const lib of libraries) {
    let programs: LibraryProgram[] = [];
    try {
      programs = await tunarr.allLibraryPrograms(lib.id);
    } catch (err) {
      console.warn(`[programmer] could not read library "${lib.name}": ${(err as Error).message}`);
      continue;
    }
    const shows = new Map<string, Film>();
    for (const p of programs) {
      // Unanalysed Plex items report no length and would not play anyway.
      if ((p.duration || 0) < 60_000) {
        if (p.program?.type === 'movie' || p.program?.type === 'episode') skippedNoDuration++;
        continue;
      }
      if (p.program?.type === 'episode') {
        addEpisode(shows, p, lib.id);
        continue;
      }
      const film = toFilm(p, lib.id);
      if (film) films.push(film);
    }
    for (const show of shows.values()) {
      show.episodes!.sort((a, b) => a.season - b.season || a.episode - b.episode);
      const lens = show.episodes!.map((e) => e.durationMs).sort((a, b) => a - b);
      show.durationMs = lens[Math.floor(lens.length / 2)] ?? 0;
      films.push(show);
    }
  }
  return { libraries, films, skippedNoDuration, loadedAt: Date.now() };
}

export function toFilm(p: LibraryProgram, libraryId: string): Film | null {
  const m = p.program;
  if (!m || (m.type && m.type !== 'movie') || m.state === 'missing') return null;
  return {
    kind: 'movie',
    id: p.id,
    title: m.title ?? 'Untitled',
    year: m.year ?? null,
    rating: m.rating ?? null,
    durationMs: p.duration || 0,
    genres: (m.genres ?? []).map((g) => g.name).filter(Boolean),
    tags: (m.tags ?? []).filter(Boolean),
    summary: [m.tagline, m.summary].filter(Boolean).join(' '),
    libraryId,
    directors: names(m.directors),
    actors: names(m.actors).slice(0, 6),
    studios: names(m.studios),
  };
}

const names = (xs?: { name: string }[]) => (xs ?? []).map((x) => x.name).filter(Boolean);

/** Files an episode under its show, creating the show from its metadata. Specials (season 0) are skipped. */
export function addEpisode(shows: Map<string, Film>, p: LibraryProgram, libraryId: string): void {
  const m = p.program!;
  if (m.state === 'missing') return;
  const season = m.season?.index ?? 1;
  if (season === 0) return;
  const sh = m.show ?? {};
  const key = sh.uuid ?? sh.id ?? m.showId ?? sh.title ?? 'unknown';
  let show = shows.get(key);
  if (!show) {
    show = {
      kind: 'show',
      id: `show:${key}`,
      title: sh.title ?? 'Unknown show',
      year: sh.year ?? m.year ?? null,
      rating: sh.rating ?? null,
      durationMs: 0,
      genres: names(sh.genres).length ? names(sh.genres) : names(m.genres),
      tags: [...(sh.tags ?? [])],
      summary: sh.summary ?? '',
      libraryId,
      directors: [],
      actors: names(m.actors).slice(0, 6),
      studios: names(m.studios),
      episodes: [],
    };
    shows.set(key, show);
  }
  for (const t of m.tags ?? []) if (!show.tags.includes(t)) show.tags.push(t);
  show.episodes!.push({
    id: p.id,
    title: m.title ?? '',
    season,
    episode: m.episodeNumber ?? 0,
    durationMs: p.duration,
    summary: m.summary ?? '',
  });
}

// ---- content ratings ---------------------------------------------------------

// US film and TV ratings on one ladder. Plex sometimes prefixes a country
// ("gb/15"); common UK/AU certificates are mapped too.
const RATING_LEVEL: Record<string, number> = {
  G: 0, 'TV-Y': 0, 'TV-G': 0, U: 0, E: 0,
  'TV-Y7': 1, 'TV-Y7-FV': 1, PG: 1, 'TV-PG': 1,
  'PG-13': 2, 'TV-14': 2, '12': 2, '12A': 2, M: 2,
  R: 3, 'TV-MA': 3, '15': 3, MA15: 3, 'MA15+': 3,
  'NC-17': 4, '18': 4, R18: 4, 'R18+': 4, X: 4,
};

export const RATING_CHOICES = ['G', 'PG', 'PG-13', 'R', 'NC-17'];

export function ratingLevel(rating: string | null | undefined): number | null {
  if (!rating) return null;
  const key = rating.trim().toUpperCase().replace(/^[A-Z]{2}\//, '').replace(/\s+/g, '');
  if (['NR', 'UNRATED', 'NOTRATED', 'APPROVED', 'PASSED'].includes(key)) return null;
  return RATING_LEVEL[key] ?? null;
}

const norm = (s: string) => s.trim().toLowerCase();

function hasAny(have: string[], want: string[]): boolean {
  if (!want.length) return false;
  const set = new Set(have.map(norm));
  return want.some((w) => set.has(norm(w)));
}

/** Why a film breaks the plan's hard rules, or null when it may air. */
export function ruleBreak(f: Film, plan: Plan): string | null {
  if (plan.content === 'movies' && f.kind !== 'movie') return 'TV show';
  if (plan.content === 'shows' && f.kind !== 'show') return 'movie';
  if (plan.libraries.length && !plan.libraries.includes(f.libraryId)) return 'library';
  if (plan.maxRating) {
    const max = ratingLevel(plan.maxRating);
    const lvl = ratingLevel(f.rating);
    if (lvl === null) {
      if (!plan.allowUnrated) return 'unrated';
    } else if (max !== null && lvl > max) return 'rating';
  }
  if (plan.includeGenres.length && !hasAny(f.genres, plan.includeGenres)) return 'genre';
  if (hasAny(f.genres, plan.excludeGenres)) return 'excluded genre';
  if (plan.requireTags.length && !hasAny(f.tags, plan.requireTags)) return 'label';
  if (hasAny(f.tags, plan.excludeTags)) return 'excluded label';
  if (plan.yearFrom !== null && (f.year === null || f.year < plan.yearFrom)) return 'year';
  if (plan.yearTo !== null && (f.year === null || f.year > plan.yearTo)) return 'year';
  const min = f.durationMs / 60_000;
  if (f.kind === 'show') return null; // length limits are for movies
  if (plan.minMinutes !== null && min < plan.minMinutes) return 'length';
  if (plan.maxMinutes !== null && min > plan.maxMinutes) return 'length';
  return null;
}

/** Genre and tag names with counts, for the web page's suggestions. */
export function facets(films: Film[]) {
  const count = (pick: (f: Film) => string[]) => {
    const m = new Map<string, number>();
    for (const f of films) for (const v of new Set(pick(f))) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
  };
  return { genres: count((f) => f.genres), tags: count((f) => f.tags).slice(0, 300) };
}
