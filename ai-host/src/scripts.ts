// Writes the words for each clip. The LLM gets the host persona (like a
// Sub/Wave DJ persona) and asks for a small JSON object; anything it gets
// wrong falls back to a template, so a broken or missing model never stops
// the station from having breaks.

import { z } from 'zod';
import type { Config } from './config.js';
import type { Llm } from './llm.js';

export type ClipKind = 'station-id' | 'commercial' | 'promo';

export type CardScript = {
  kind: ClipKind;
  /** Big line on screen. */
  headline: string;
  /** Smaller line under it. */
  subline: string;
  /** Extra lines shown one after another (commercials). */
  cards: string[];
  /** Tiny print at the bottom (commercial disclaimers, promo channel). */
  smallPrint: string;
  /** What the host says. */
  voiceover: string;
  /** For commercials: the fictional brand, kept to avoid repeats. */
  brand?: string;
};

export type PromoSubject = {
  title: string;
  /** e.g. "Tonight at 8:00 PM" */
  when: string;
  channelName: string;
  channelNumber: number;
  summary?: string;
};

const StationIdSchema = z.object({
  slogan: z.string().min(2).max(80),
  voiceover: z.string().min(5).max(220),
});

const CommercialSchema = z.object({
  brand: z.string().min(2).max(40),
  product: z.string().min(2).max(60),
  tagline: z.string().min(2).max(80),
  cards: z.array(z.string().min(1).max(60)).min(1).max(4),
  disclaimer: z.string().max(140).default(''),
  voiceover: z.string().min(10).max(700),
});

const PromoSchema = z.object({
  headline: z.string().min(2).max(80),
  voiceover: z.string().min(5).max(300),
});

function systemPrompt(cfg: Config): string {
  return [
    `You write on-air copy for "${cfg.station.name}", a personal TV station that plays one person's own movie and TV library.`,
    `The host/announcer is ${cfg.host.name}: ${cfg.host.persona}`,
    `Tagline: ${cfg.station.tagline}`,
    'Rules: family-friendly; never name or imitate real companies, brands, products or real people;',
    'every brand and product you invent must be clearly fictional and gently absurd;',
    'write voiceover as natural spoken English with no stage directions, emoji, hashtags or URLs;',
    'answer with ONE JSON object only, no markdown fences, no commentary.',
  ].join('\n');
}

/** Pulls the first JSON object out of a model reply, tolerating fences and chatter. */
export function extractJson(text: string): unknown {
  const fenced = text.replace(/```(?:json)?/gi, '');
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(fenced.slice(start, end + 1));
  } catch {
    return null;
  }
}

function pick<T>(items: readonly T[], rand = Math.random): T {
  return items[Math.floor(rand() * items.length)]!;
}

function wordsFor(seconds: number): number {
  // ~2.4 spoken words per second for an announcer, leaving room for the card.
  return Math.max(12, Math.round(seconds * 2.4));
}

export class ScriptWriter {
  constructor(
    private cfg: Config,
    private llm: Llm,
  ) {}

  async stationId(): Promise<CardScript> {
    const { cfg } = this;
    const reply = await this.llm.write(
      systemPrompt(cfg),
      [
        'Write a 5 to 8 second station ident.',
        `It must say the station name "${cfg.station.name}".`,
        'Return {"slogan": "short on-screen slogan, max 8 words", "voiceover": "max 18 words"}.',
      ].join('\n'),
    );
    const parsed = reply ? StationIdSchema.safeParse(extractJson(reply)) : null;
    if (parsed?.success) {
      return {
        kind: 'station-id',
        headline: cfg.station.name,
        subline: parsed.data.slogan,
        cards: [],
        smallPrint: cfg.station.city,
        voiceover: parsed.data.voiceover,
      };
    }
    return templates.stationId(cfg);
  }

  async commercial(recentBrands: string[]): Promise<CardScript> {
    const { cfg } = this;
    const words = wordsFor(cfg.clips.maxCommercialSeconds - 4);
    const reply = await this.llm.write(
      systemPrompt(cfg),
      [
        `Write a fake TV commercial, about ${cfg.clips.maxCommercialSeconds - 5} seconds long, for an invented product.`,
        'Make it feel like a real retro TV spot: a problem, the product, a punchy call to action.',
        recentBrands.length ? `Do not reuse these brands: ${recentBrands.join(', ')}.` : '',
        'Return {"brand": "...", "product": "...", "tagline": "max 8 words",',
        ' "cards": ["2 to 4 short on-screen lines, max 6 words each"],',
        ' "disclaimer": "one silly line of small print", "voiceover": "max ' + words + ' words"}.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    const parsed = reply ? CommercialSchema.safeParse(extractJson(reply)) : null;
    if (parsed?.success && !recentBrands.some((b) => b.toLowerCase() === parsed.data.brand.toLowerCase())) {
      const d = parsed.data;
      return {
        kind: 'commercial',
        headline: d.brand,
        subline: d.tagline,
        cards: [d.product, ...d.cards].slice(0, 4),
        smallPrint: d.disclaimer,
        voiceover: trimWords(d.voiceover, words),
        brand: d.brand,
      };
    }
    return templates.commercial(cfg, recentBrands);
  }

  async promo(subject: PromoSubject): Promise<CardScript> {
    const { cfg } = this;
    const reply = await this.llm.write(
      systemPrompt(cfg),
      [
        'Write a 10 to 12 second promo for an upcoming programme on this station.',
        `Programme: "${subject.title}". Airs: ${subject.when} on channel ${subject.channelNumber} (${subject.channelName}).`,
        subject.summary ? `About it: ${subject.summary.slice(0, 400)}` : '',
        'Say the title, when it airs and the channel. Do not invent plot details beyond what is given.',
        'Return {"headline": "max 7 words for the screen", "voiceover": "max 28 words"}.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    const parsed = reply ? PromoSchema.safeParse(extractJson(reply)) : null;
    const base = {
      kind: 'promo' as const,
      cards: [`Channel ${subject.channelNumber} · ${subject.channelName}`],
      smallPrint: cfg.station.tagline,
    };
    if (parsed?.success) {
      return { ...base, headline: parsed.data.headline, subline: subject.when, voiceover: parsed.data.voiceover };
    }
    return { ...base, ...templates.promo(subject) };
  }
}

export function trimWords(text: string, max: number): string {
  const words = text.trim().split(/\s+/);
  if (words.length <= max) return text.trim();
  const cut = words.slice(0, max).join(' ');
  const lastStop = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'));
  return lastStop > cut.length / 2 ? cut.slice(0, lastStop + 1) : `${cut}.`;
}

// ---------------------------------------------------------------------------
// Templates: used with LLM_PROVIDER=none, or whenever the model misbehaves.
// ---------------------------------------------------------------------------

const FAKE_PRODUCTS = [
  { brand: 'Couchwell', product: 'The Remote Finder 3000', tagline: 'Never lose the remote again.', cards: ['Beeps when you clap', 'Works under cushions', 'Batteries sold separately'], disclaimer: 'Clapping not included.' },
  { brand: 'Snaxio', product: 'Popcorn Deluxe Bucket', tagline: 'Bottomless. Almost.', cards: ['Holds 40 handfuls', 'Self-butters*', 'Dishwasher curious'], disclaimer: '*Butter may be imaginary.' },
  { brand: 'Glowmatic', product: 'Night Mode Blanket', tagline: 'Cozy, now with a dimmer switch.', cards: ['Three warmth levels', 'Glows softly', 'Hides spoilers'], disclaimer: 'Does not actually hide spoilers.' },
  { brand: 'Pausely', product: 'Snack Break Button', tagline: 'Life, paused. Snacks, unpaused.', cards: ['One big button', 'Pauses everything', 'Except time'], disclaimer: 'Time keeps moving. We checked.' },
  { brand: 'Binge & Co.', product: 'Next Episode Insurance', tagline: 'Peace of mind, one more episode.', cards: ['Covers cliffhangers', 'Low monthly sighs', 'Call now'], disclaimer: 'Not a real insurance product, or a real company.' },
  { brand: 'Volumax', product: 'Whisper-to-Explosion Leveler', tagline: 'Hear the whispers. Survive the explosions.', cards: ['Evens out loud ads', 'Quiet-scene booster', 'Neighbour approved'], disclaimer: 'Neighbours not consulted.' },
];

const STATION_SLOGANS = [
  'Your shows. Your station.',
  'All your favourites, all night long.',
  'Stay tuned. Stay comfy.',
  'Television, the way you like it.',
  'Now showing: everything you love.',
];

export const templates = {
  stationId(cfg: Config, rand = Math.random): CardScript {
    const slogan = cfg.station.tagline || pick(STATION_SLOGANS, rand);
    const lines = [
      `You're watching ${cfg.station.name}. ${slogan}`,
      `This is ${cfg.station.name}. Stay right where you are.`,
      `${cfg.station.name}. ${pick(STATION_SLOGANS, rand)}`,
    ];
    return {
      kind: 'station-id',
      headline: cfg.station.name,
      subline: slogan,
      cards: [],
      smallPrint: cfg.station.city,
      voiceover: pick(lines, rand),
    };
  },

  commercial(cfg: Config, recentBrands: string[], rand = Math.random): CardScript {
    const fresh = FAKE_PRODUCTS.filter((p) => !recentBrands.includes(p.brand));
    const p = pick(fresh.length ? fresh : FAKE_PRODUCTS, rand);
    return {
      kind: 'commercial',
      headline: p.brand,
      subline: p.tagline,
      cards: [p.product, ...p.cards],
      smallPrint: p.disclaimer,
      voiceover: `Tired of the same old couch problems? Introducing ${p.product}, from ${p.brand}. ${p.cards.join('. ')}. ${p.tagline} ${p.brand}. Only on ${cfg.station.name}.`,
      brand: p.brand,
    };
  },

  promo(subject: PromoSubject): Pick<CardScript, 'headline' | 'subline' | 'voiceover'> {
    return {
      headline: subject.title,
      subline: subject.when,
      voiceover: `Coming up ${subject.when.charAt(0).toLowerCase()}${subject.when.slice(1)}: ${subject.title}. Only on channel ${subject.channelNumber}, ${subject.channelName}.`,
    };
  },
};
