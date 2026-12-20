// The no-AI programmer: reads a mood description with a small built-in
// vocabulary, scores each film against it, and orders picks so neighbours
// share genres, era and labels. Sub/Wave's music flow does the same job with
// tags and tempo; here genres, years and Kometa labels play that part.

import type { Film } from './catalog.js';

type Hint = { genres?: string[]; terms?: string[]; years?: [number, number] };

// Mood words → genres (as Plex/TMDb name them) and words to look for in
// titles, summaries and labels. Deliberately small and easy to extend.
const VOCAB: Record<string, Hint> = {
  cozy: { genres: ['Comedy', 'Family', 'Romance', 'Animation'], terms: ['heartwarming', 'friendship', 'small town', 'home'] },
  cosy: { genres: ['Comedy', 'Family', 'Romance', 'Animation'], terms: ['heartwarming', 'friendship', 'home'] },
  warm: { genres: ['Comedy', 'Family', 'Romance'], terms: ['heartwarming', 'friendship'] },
  gentle: { genres: ['Family', 'Animation', 'Comedy'] },
  feelgood: { genres: ['Comedy', 'Family', 'Music'], terms: ['heartwarming', 'uplifting'] },
  uplifting: { genres: ['Drama', 'Family', 'Music'], terms: ['inspiring', 'true story', 'triumph'] },
  funny: { genres: ['Comedy'] },
  comedy: { genres: ['Comedy'] },
  laughs: { genres: ['Comedy'] },
  sunday: { genres: ['Family', 'Comedy', 'Adventure'] },
  family: { genres: ['Family', 'Animation'] },
  kids: { genres: ['Family', 'Animation'] },
  cartoon: { genres: ['Animation'] },
  animated: { genres: ['Animation'] },
  romance: { genres: ['Romance'], terms: ['love'] },
  romantic: { genres: ['Romance'], terms: ['love'] },
  date: { genres: ['Romance', 'Comedy'] },
  dread: { genres: ['Horror', 'Thriller', 'Mystery'], terms: ['haunted', 'terror', 'nightmare'] },
  scary: { genres: ['Horror', 'Thriller'], terms: ['haunted', 'terror'] },
  horror: { genres: ['Horror'] },
  creepy: { genres: ['Horror', 'Mystery'], terms: ['haunted', 'curse', 'ghost'] },
  spooky: { genres: ['Horror', 'Fantasy', 'Mystery'], terms: ['halloween', 'ghost', 'witch'] },
  halloween: { genres: ['Horror'], terms: ['halloween', 'witch', 'ghost', 'pumpkin'] },
  slasher: { genres: ['Horror'], terms: ['killer', 'masked'] },
  dark: { genres: ['Thriller', 'Crime', 'Horror', 'Drama'] },
  gritty: { genres: ['Crime', 'Thriller', 'War'] },
  tense: { genres: ['Thriller', 'Mystery'] },
  suspense: { genres: ['Thriller', 'Mystery'] },
  mystery: { genres: ['Mystery'], terms: ['detective', 'murder'] },
  noir: { genres: ['Crime', 'Mystery'], terms: ['detective'] },
  crime: { genres: ['Crime'] },
  heist: { genres: ['Crime', 'Thriller'], terms: ['heist', 'robbery'] },
  late: { genres: ['Horror', 'Thriller', 'Science Fiction'] },
  night: { genres: ['Horror', 'Thriller', 'Crime'] },
  midnight: { genres: ['Horror', 'Science Fiction', 'Fantasy'], terms: ['cult'] },
  cult: { terms: ['cult'] },
  action: { genres: ['Action', 'Adventure'] },
  explosive: { genres: ['Action'], terms: ['explosion'] },
  adrenaline: { genres: ['Action', 'Thriller'] },
  adventure: { genres: ['Adventure', 'Fantasy'] },
  epic: { genres: ['Adventure', 'Fantasy', 'War', 'History'] },
  war: { genres: ['War', 'History'] },
  western: { genres: ['Western'] },
  space: { genres: ['Science Fiction'], terms: ['space', 'galaxy', 'planet'] },
  scifi: { genres: ['Science Fiction'] },
  'sci-fi': { genres: ['Science Fiction'] },
  future: { genres: ['Science Fiction'] },
  fantasy: { genres: ['Fantasy'] },
  magic: { genres: ['Fantasy'], terms: ['magic', 'wizard'] },
  superhero: { genres: ['Action', 'Science Fiction'], terms: ['superhero', 'marvel', 'dc'] },
  drama: { genres: ['Drama'] },
  serious: { genres: ['Drama', 'History'] },
  sad: { genres: ['Drama'] },
  music: { genres: ['Music'] },
  musical: { genres: ['Music'], terms: ['musical'] },
  documentary: { genres: ['Documentary'] },
  true: { genres: ['Documentary', 'History'], terms: ['true story'] },
  christmas: { terms: ['christmas', 'santa', 'holiday', 'xmas'] },
  holiday: { terms: ['christmas', 'holiday', 'santa', 'thanksgiving'] },
  xmas: { terms: ['christmas', 'santa', 'xmas'] },
  summer: { terms: ['summer', 'beach', 'vacation', 'camp'] },
  classic: { years: [1930, 1979] },
  old: { years: [1930, 1979] },
  vintage: { years: [1930, 1969] },
  retro: { years: [1970, 1999] },
  modern: { years: [2010, 2100] },
  recent: { years: [2015, 2100] },
  new: { years: [2018, 2100] },
};

const NEGATORS = new Set(['no', 'not', 'nothing', 'without', 'avoid', 'never', 'skip', 'except']);

export type MoodProfile = {
  want: Map<string, number>; // genre (lowercase) -> weight
  avoid: Set<string>; // genre (lowercase)
  terms: string[];
  avoidTerms: string[];
  years: [number, number][];
  words: string[];
  /** Genres the mood names outright ("comedy", "westerns"): canonical lowercase names. */
  namedGenres: string[];
  /** Genres the mood rules out ("no horror"). */
  negatedGenres: string[];
};

// Words that name a genre outright, mapped to a canonical name. Unlike the
// vocabulary above (moods that lean towards genres), these are taken as the
// channel's genre when "mood words as rules" is on.
const GENRE_WORDS: Record<string, string> = {
  comedy: 'comedy', comedies: 'comedy',
  horror: 'horror',
  thriller: 'thriller', thrillers: 'thriller',
  western: 'western', westerns: 'western',
  documentary: 'documentary', documentaries: 'documentary',
  animation: 'animation', animated: 'animation', cartoon: 'animation', cartoons: 'animation',
  'sci-fi': 'science fiction', scifi: 'science fiction',
  romance: 'romance', romances: 'romance', 'rom-com': 'romance', 'rom-coms': 'romance',
  action: 'action',
  drama: 'drama', dramas: 'drama',
  musical: 'music', musicals: 'music',
  war: 'war',
  crime: 'crime',
  mystery: 'mystery', mysteries: 'mystery',
  fantasy: 'fantasy',
  family: 'family',
  adventure: 'adventure', adventures: 'adventure',
  noir: 'crime',
};

// What each canonical genre matches in Plex/Jellyfin/TMDb genre names.
const GENRE_ALIASES: Record<string, string[]> = {
  'science fiction': ['science fiction', 'sci-fi'],
  music: ['music', 'musical'],
  animation: ['animation', 'anime'],
  war: ['war'],
};

export function genreMatches(filmGenres: string[], canonical: string): boolean {
  const aliases = GENRE_ALIASES[canonical] ?? [canonical];
  return filmGenres.some((g) => {
    const low = g.toLowerCase();
    // "War" must not match "Star Wars"-style words, so compare whole words.
    return aliases.some((a) => low === a || new RegExp(`(^|[^a-z])${a.replace(/[-]/g, '\\-')}([^a-z]|$)`).test(low));
  });
}

const DECADE_WORDS: Record<string, number> = {
  twenties: 1920, thirties: 1930, forties: 1940, fifties: 1950,
  sixties: 1960, seventies: 1970, eighties: 1980, nineties: 1990,
};

export function readMood(mood: string): MoodProfile {
  const p: MoodProfile = { want: new Map(), avoid: new Set(), terms: [], avoidTerms: [], years: [], words: [], namedGenres: [], negatedGenres: [] };
  const text = mood.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const addYears = (from: number) => {
    if (!p.years.some(([a]) => a === from)) p.years.push([from, from + 9]);
  };
  // Decades: "80s", "80's", "'80s", "1980s", "1980's", "eighties".
  for (const m of text.matchAll(/(?:^|[^0-9])(19|20)?(\d)0'?s\b/g)) {
    const d = Number(m[2]);
    const century = m[1] ? Number(m[1]) * 100 : d <= 2 ? 2000 : 1900;
    addYears(century + d * 10);
  }
  for (const [w, from] of Object.entries(DECADE_WORDS)) if (new RegExp(`\\b${w}\\b`).test(text)) addYears(from);

  const named = (g: string, negated: boolean) => {
    const list = negated ? p.negatedGenres : p.namedGenres;
    if (!list.includes(g)) list.push(g);
  };
  if (/science[ -]fiction/.test(text)) named('science fiction', /\b(no|not|without|nothing)\s+science[ -]fiction/.test(text));

  const tokens = text.replace(/[^a-z0-9\-\s']/g, ' ').split(/\s+/).filter(Boolean);
  let negate = 0; // words left in the current "no ..." phrase
  for (const raw of tokens) {
    const w = raw.replace(/^'|'s?$/g, '');
    if (NEGATORS.has(w)) {
      negate = 3;
      continue;
    }
    const genre = GENRE_WORDS[w];
    if (genre) named(genre, negate > 0);
    const hint = VOCAB[w] ?? VOCAB[w.replace(/s$/, '')];
    if (negate > 0) {
      negate--;
      if (hint || genre) {
        hint?.genres?.forEach((g) => p.avoid.add(g.toLowerCase()));
        if (genre) p.avoid.add(genre);
        p.avoidTerms.push(...(hint?.terms ?? []));
        negate = 0;
      } else if (w.length > 3) p.avoidTerms.push(w);
      continue;
    }
    if (!hint) {
      if (w.length > 3) p.words.push(w);
      continue;
    }
    hint.genres?.forEach((g, i) => {
      const k = g.toLowerCase();
      p.want.set(k, (p.want.get(k) ?? 0) + (i === 0 ? 3 : 2));
    });
    p.terms.push(...(hint.terms ?? []));
    if (hint.years) p.years.push(hint.years);
  }
  return p;
}

export type MoodRules = { years: [number, number][]; genres: string[]; notGenres: string[] };

/**
 * The parts of a mood that are firm enough to be rules: decades it names
 * ("80s") and genres it names outright ("comedy", "no horror"). Soft words
 * like "cozy" or "classic" only steer the ranking.
 */
export function moodRules(p: MoodProfile, opts: { yearsSetByPlan: boolean }): MoodRules {
  // "classic"/"modern" also add year ranges, but only decades count as rules.
  const decades = p.years.filter(([a, b]) => b - a === 9);
  return {
    years: opts.yearsSetByPlan ? [] : decades,
    genres: p.namedGenres.filter((g) => !p.negatedGenres.includes(g)),
    notGenres: p.negatedGenres,
  };
}

/** Why a film breaks the mood's rules, or null. */
export function moodBreak(f: Film, r: MoodRules): string | null {
  if (r.years.length && (f.year === null || !r.years.some(([a, b]) => f.year! >= a && f.year! <= b))) return 'mood era';
  if (r.genres.length && !r.genres.some((g) => genreMatches(f.genres, g))) return 'mood genre';
  if (r.notGenres.some((g) => genreMatches(f.genres, g))) return 'mood genre';
  return null;
}

export function describeMoodRules(r: MoodRules): string[] {
  const out: string[] = [];
  if (r.years.length) out.push(r.years.map(([a, b]) => `${a}\u2013${b}`).join(' or '));
  if (r.genres.length) out.push(r.genres.map(cap).join(' or '));
  if (r.notGenres.length) out.push(`no ${r.notGenres.map(cap).join(', ')}`);
  return out;
}

const cap = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** How well a film fits the mood. 0 = no signal either way. */
export function moodScore(f: Film, p: MoodProfile): number {
  let s = 0;
  const genres = f.genres.map((g) => g.toLowerCase());
  for (const g of p.namedGenres) if (genreMatches(f.genres, g)) s += 3;
  for (const g of genres) {
    s += p.want.get(g) ?? 0;
    // A genre the mood names directly ("horror") counts even without the vocabulary.
    if (p.words.includes(g)) s += 3;
    if (p.avoid.has(g)) s -= 6;
  }
  const hay = `${f.title} ${f.summary} ${f.tags.join(' ')}`.toLowerCase();
  const tags = f.tags.map((t) => t.toLowerCase());
  let termHits = 0;
  for (const t of p.terms) if (hay.includes(t)) termHits++;
  // Free words from the mood that match a label/collection are strong hints (Kometa writes these).
  for (const w of p.words) {
    if (tags.some((t) => t.includes(w))) s += 4;
    else if (hay.includes(w)) termHits += 0.5;
  }
  s += Math.min(termHits, 4) * 1.5;
  for (const t of p.avoidTerms) if (hay.includes(t)) s -= 4;
  if (p.years.length && f.year !== null) {
    s += p.years.some(([a, b]) => f.year! >= a && f.year! <= b) ? 3 : -2;
  }
  return s;
}

/** 0..1, how naturally b follows a. */
export function similarity(a: Film, b: Film): number {
  const jac = (x: string[], y: string[]) => {
    if (!x.length || !y.length) return 0;
    const sx = new Set(x.map((v) => v.toLowerCase()));
    const inter = y.filter((v) => sx.has(v.toLowerCase())).length;
    return inter / (sx.size + y.length - inter);
  };
  const era = a.year && b.year ? Math.max(0, 1 - Math.abs(a.year - b.year) / 25) : 0.3;
  return 0.5 * jac(a.genres, b.genres) + 0.25 * jac(a.tags, b.tags) + 0.25 * era;
}

/**
 * Orders picks so the channel flows: start from the best mood fit, then keep
 * choosing the closest unplayed neighbour, with a little randomness so two
 * builds of the same mood differ. Avoids the same director twice in a row.
 */
export function flowOrder(films: Film[], score: (f: Film) => number, rand = Math.random): Film[] {
  if (films.length < 2) return [...films];
  const left = [...films];
  left.sort((a, b) => score(b) - score(a));
  // Open with one of the best fits (anything within a point of the top score).
  const top = score(left[0]!);
  const openers = left.filter((f) => score(f) >= top - 1).length;
  const out: Film[] = [left.splice(Math.floor(rand() * Math.min(3, openers)), 1)[0]!];
  while (left.length) {
    const prev = out[out.length - 1]!;
    let best = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < left.length; i++) {
      const f = left[i]!;
      let v = similarity(prev, f) + 0.05 * score(f) + 0.15 * rand();
      if (f.directors.length && f.directors.some((d) => prev.directors.includes(d))) v -= 0.3;
      if (f.id === prev.id) v -= 2; // the same show twice in a row
      if (v > bestVal) {
        bestVal = v;
        best = i;
      }
    }
    out.push(left.splice(best, 1)[0]!);
  }
  return out;
}
