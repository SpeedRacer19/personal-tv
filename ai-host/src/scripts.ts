// Writes the words for each clip. The LLM gets the host persona (like a
// Sub/Wave DJ persona) plus a randomly chosen ad format, and asks for a small
// JSON object; anything it gets wrong falls back to a template, so a broken or
// missing model never stops the station from having breaks.

import { z } from 'zod';
import type { Config } from './config.js';
import type { Llm } from './llm.js';

export type ClipKind = 'station-id' | 'commercial' | 'promo';

/** Visual + writing style of a fake commercial. render.ts has the matching look. */
export type AdFormat = 'infomercial' | 'luxury' | 'retro' | 'pharma' | 'tech' | 'local';

export const AD_FORMATS: Record<AdFormat, { brief: string }> = {
  infomercial: { brief: 'a loud late-night infomercial: "But wait, there\'s more!", a fake price and a silly fake phone number' },
  luxury: { brief: 'a hushed, over-serious luxury perfume or car ad, slow and breathy, for something mundane' },
  retro: { brief: 'a cheesy 1980s toy or cereal ad with a jingle-like slogan' },
  pharma: { brief: 'a calm pharmaceutical-style ad for an imaginary remedy for a TV-watching problem, with comically long side effects read fast at the end' },
  tech: { brief: 'a minimalist tech product launch, dramatic pauses, for a pointless gadget' },
  local: { brief: 'a folksy local business ad, the owner talking, with a fake address in a made-up town' },
};

export type CardScript = {
  kind: ClipKind;
  /** Big line on screen. */
  headline: string;
  /** Smaller line under it. */
  subline: string;
  /** Extra lines shown one after another (commercials). */
  cards: string[];
  /** Tiny print at the bottom (disclaimers, taglines). */
  smallPrint: string;
  /** What the host says. */
  voiceover: string;
  /** For commercials: the fictional brand, kept to avoid repeats. */
  brand?: string;
  /** Commercials: which look to use. */
  format?: AdFormat;
  /** Commercials: e.g. "Only $19.99!" */
  offer?: string;
  /** Commercials: e.g. "1-800-NOT-REAL" or a fake address. */
  contact?: string;
  /** Small label above the headline: "COMING UP", "SPONSORED"... */
  tag?: string;
  /** Promos: e.g. "CH 5 · ACTION MOVIES" */
  channelBug?: string;
  /** Station IDs: upcoming titles for the bottom ticker. */
  ticker?: string[];
};

export type PromoSubject = {
  title: string;
  /** e.g. "Tonight at 8:00 PM" */
  when: string;
  channelName: string;
  channelNumber: number;
  summary?: string;
  year?: number;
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
  offer: z.string().max(40).default(''),
  contact: z.string().max(60).default(''),
  disclaimer: z.string().max(200).default(''),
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
    private rand: () => number = Math.random,
  ) {}

  /** `greeting`: a holiday's day-of greeting, e.g. "Happy Veterans Day". */
  async stationId(upNext: string[] = [], greeting = ''): Promise<CardScript> {
    const { cfg } = this;
    const reply = await this.llm.write(
      systemPrompt(cfg),
      [
        'Write a 6 to 9 second station ident.',
        `It must say the station name "${cfg.station.name}".`,
        greeting ? `It airs today only, so it must open with "${greeting} from ${cfg.station.name}!"` : '',
        upNext.length ? `You may tease one of these coming up: ${upNext.slice(0, 3).join('; ')}.` : '',
        'Return {"slogan": "short on-screen slogan, max 8 words", "voiceover": "max 22 words"}.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    const parsed = reply ? StationIdSchema.safeParse(extractJson(reply)) : null;
    const base = templates.stationId(cfg, upNext, this.rand, greeting);
    if (parsed?.success) {
      const said = !greeting || parsed.data.voiceover.toLowerCase().includes(greeting.toLowerCase());
      return { ...base, subline: parsed.data.slogan, voiceover: said ? parsed.data.voiceover : `${greeting} from ${cfg.station.name}! ${parsed.data.voiceover}` };
    }
    return base;
  }

  async commercial(recentBrands: string[]): Promise<CardScript> {
    const { cfg } = this;
    const format = pick(Object.keys(AD_FORMATS) as AdFormat[], this.rand);
    const words = wordsFor(cfg.clips.maxCommercialSeconds - 4);
    const reply = await this.llm.write(
      systemPrompt(cfg),
      [
        `Write a fake TV commercial, about ${cfg.clips.maxCommercialSeconds - 5} seconds long, for an invented product.`,
        `Style: ${AD_FORMATS[format].brief}.`,
        'Give it a hook, the product, and a punchy call to action.',
        recentBrands.length ? `Do not reuse these brands: ${recentBrands.join(', ')}.` : '',
        'Return {"brand": "...", "product": "...", "tagline": "max 8 words",',
        ' "cards": ["2 to 4 short on-screen lines, max 6 words each"],',
        ' "offer": "short price or deal line, or empty", "contact": "fake phone number or address, or empty",',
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
        format,
        tag: 'SPONSORED',
        headline: d.brand,
        subline: d.tagline,
        cards: [d.product, ...d.cards].slice(0, 4),
        offer: d.offer || undefined,
        contact: d.contact || undefined,
        smallPrint: d.disclaimer,
        voiceover: trimWords(d.voiceover, words),
        brand: d.brand,
      };
    }
    return templates.commercial(cfg, recentBrands, this.rand);
  }

  async promo(subject: PromoSubject): Promise<CardScript> {
    const { cfg } = this;
    const reply = await this.llm.write(
      systemPrompt(cfg),
      [
        'Write a 10 to 14 second promo for an upcoming programme on this station, like a real network trailer voiceover.',
        `Programme: "${subject.title}"${subject.year ? ` (${subject.year})` : ''}. Airs: ${subject.when} on channel ${subject.channelNumber} (${subject.channelName}).`,
        subject.summary ? `About it: ${subject.summary.slice(0, 400)}` : '',
        'Say the title, when it airs and the channel. Do not invent plot details beyond what is given.',
        'Return {"headline": "max 7 words for the screen", "voiceover": "max 32 words"}.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    const parsed = reply ? PromoSchema.safeParse(extractJson(reply)) : null;
    const base = templates.promoCard(cfg, subject);
    if (parsed?.success) {
      return { ...base, voiceover: parsed.data.voiceover };
    }
    return base;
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

type FakeProduct = {
  format: AdFormat;
  brand: string;
  product: string;
  tagline: string;
  cards: string[];
  offer?: string;
  contact?: string;
  disclaimer: string;
  voiceover: string;
};

export const FAKE_PRODUCTS: FakeProduct[] = [
  { format: 'infomercial', brand: 'Couchwell', product: 'The Remote Finder 3000', tagline: 'Never lose the remote again.', cards: ['Beeps when you clap', 'Works under cushions', 'Batteries sold separately'], offer: 'Only $19.99!', contact: '1-800-NOT-REAL', disclaimer: 'Clapping not included.', voiceover: "Lost the remote again? Not anymore! The Remote Finder 3000 beeps the moment you clap. Under cushions, behind the couch, even in the fridge. But wait, there's more! Order now and get a second one, for the second remote you also lost. Only nineteen ninety-nine!" },
  { format: 'infomercial', brand: 'Snaxio', product: 'Bottomless Popcorn Bucket', tagline: 'Bottomless. Almost.', cards: ['Holds 40 handfuls', 'Self-butters*', 'Dishwasher curious'], offer: '3 easy payments of $9.99', contact: '1-888-POP-POPS', disclaimer: '*Butter may be imaginary.', voiceover: 'Are you tired of reaching the bottom of the popcorn before the movie ends? Introducing the Snaxio Bottomless Bucket. It holds forty handfuls and it self-butters. Probably. Call now!' },
  { format: 'luxury', brand: 'Maison Duvet', product: 'Eau de Couch', tagline: 'Smell like you never left.', cards: ['A whisper of cushion', 'Notes of crumbs', 'Undertones of Sunday'], disclaimer: 'Do not apply to actual couches.', voiceover: 'Some fragrances capture a place. This one captures a couch. Eau de Couch, by Maison Duvet. A whisper of cushion. A hint of crumbs. For the person who has nowhere to be.' },
  { format: 'luxury', brand: 'Velour', product: 'The Velour Slipper GT', tagline: 'Engineered for the hallway.', cards: ['Zero to fridge in 4 seconds', 'Hand-stitched', 'All-weather indoors'], disclaimer: 'Closed course. Professional shuffler.', voiceover: 'Precision. Comfort. Velocity. The Velour Slipper GT. Zero to fridge in four seconds. Because the walk to the kitchen deserves better.' },
  { format: 'retro', brand: 'Crunchonauts', product: 'Crunchonauts Cereal', tagline: 'Blast off to breakfast!', cards: ['Now with more crunch', 'Glows a little', 'Part of a complete couch'], disclaimer: 'Glowing is normal. Probably.', voiceover: "Hey kids! It's Crunchonauts, the cereal that blasts off! Now with more crunch and a little bit of glow. Crunchonauts! Part of a complete couch breakfast!" },
  { format: 'retro', brand: 'Rad Remote', product: 'Turbo Clicker', tagline: 'Change channels at the speed of rad!', cards: ['Two whole buttons', 'Neon edition', 'Batteries not included'], offer: 'Collect all 4 colours!', disclaimer: 'Speed of rad not measured.', voiceover: "Totally awesome! It's the Turbo Clicker from Rad Remote! Change channels at the speed of rad! Two whole buttons! Collect all four neon colours!" },
  { format: 'pharma', brand: 'Snoozalin', product: 'Snoozalin', tagline: 'For couch-related drowsiness.', cards: ['Ask your sofa', 'If Snoozalin is right for you', 'Results may vary'], disclaimer: 'Side effects may include napping, more napping, and missing the ending.', voiceover: 'Do you fall asleep twenty minutes into every movie? Ask your sofa about Snoozalin. Side effects may include napping, more napping, drooling on cushions, and missing the ending of every film you start. Snoozalin.' },
  { format: 'pharma', brand: 'Bingexa', product: 'Bingexa', tagline: 'Relief from just one more episode.', cards: ['Clinically imagined', 'Taken once nightly', 'Or eight times'], disclaimer: 'Do not take Bingexa if you have work tomorrow.', voiceover: 'Living with just-one-more-episode syndrome? Bingexa may help. Side effects include sudden sunrise, confusion about what day it is, and strong opinions about fictional people. Talk to your couch about Bingexa.' },
  { format: 'tech', brand: 'Pausely', product: 'Pausely One', tagline: 'Life, paused.', cards: ['One button', 'Pauses everything', 'Except time'], offer: 'Available never', disclaimer: 'Time keeps moving. We checked.', voiceover: 'We asked ourselves one question. What if you could pause? Everything? Introducing Pausely One. One button. Pauses everything. Except time. Pausely One.' },
  { format: 'tech', brand: 'Lumen', product: 'Lumen Lamp Air', tagline: 'Light. Reimagined. Again.', cards: ['Now 3% brighter', 'Thinner than before', 'Still a lamp'], disclaimer: 'Lamp sold separately from light.', voiceover: 'This is Lumen Lamp Air. It is thinner. It is brighter. By three percent. It is, still, a lamp. And we think you are going to love it.' },
  { format: 'local', brand: "Big Earl's", product: "Big Earl's Recliner Barn", tagline: 'We recline so you can recline.', cards: ['Over 6 recliners', 'Free cup holder', 'Open most days'], contact: '12 Cushion Lane, Sofaville', disclaimer: 'Earl is average sized.', voiceover: "Hi, I'm Big Earl, and at Big Earl's Recliner Barn we've got over six recliners! Come on down to twelve Cushion Lane in Sofaville. We recline, so you can recline." },
  { format: 'local', brand: "Dot's Pizza", product: 'The Commercial Break Pizza', tagline: 'Ready before the show comes back.', cards: ['Delivered in 3 minutes', "Or it's still coming", 'Extra cheese, extra fast'], contact: 'Call DOT-PIZZA', disclaimer: 'Delivery times are hopeful.', voiceover: "Hungry during the break? Dot's Pizza delivers the Commercial Break Pizza before your show comes back. Or at least we try. Call Dot's!" },
];

const STATION_SLOGANS = [
  'Your shows. Your station.',
  'All your favourites, all night long.',
  'Stay tuned. Stay comfy.',
  'Television, the way you like it.',
  'Now showing: everything you love.',
];

export const templates = {
  stationId(cfg: Config, upNext: string[] = [], rand = Math.random, greeting = ''): CardScript {
    const slogan = cfg.station.tagline || pick(STATION_SLOGANS, rand);
    const tease = upNext[0] ? ` Coming up: ${upNext[0]}.` : '';
    const lines = greeting
      ? [`${greeting} from ${cfg.station.name}!${tease} ${slogan}`, `${greeting} from all of us at ${cfg.station.name}. Stay right where you are.${tease}`]
      : [
          `You're watching ${cfg.station.name}.${tease} ${slogan}`,
          `This is ${cfg.station.name}. Stay right where you are.${tease}`,
          `${cfg.station.name}. ${pick(STATION_SLOGANS, rand)}${tease}`,
        ];
    return {
      kind: 'station-id',
      tag: greeting ? greeting.toUpperCase() : "YOU'RE WATCHING",
      headline: cfg.station.name,
      subline: slogan,
      cards: [],
      smallPrint: cfg.station.city,
      voiceover: pick(lines, rand),
      ticker: upNext.length ? upNext : undefined,
    };
  },

  commercial(cfg: Config, recentBrands: string[], rand = Math.random): CardScript {
    const fresh = FAKE_PRODUCTS.filter((p) => !recentBrands.includes(p.brand));
    const p = pick(fresh.length ? fresh : FAKE_PRODUCTS, rand);
    return {
      kind: 'commercial',
      format: p.format,
      tag: 'SPONSORED',
      headline: p.brand,
      subline: p.tagline,
      cards: [p.product, ...p.cards],
      offer: p.offer,
      contact: p.contact,
      smallPrint: p.disclaimer,
      voiceover: trimWords(p.voiceover, wordsFor(cfg.clips.maxCommercialSeconds - 4)),
      brand: p.brand,
    };
  },

  promoCard(cfg: Config, subject: PromoSubject): CardScript {
    return {
      kind: 'promo',
      tag: 'COMING UP',
      headline: subject.title,
      subline: subject.when,
      cards: [],
      smallPrint: [cfg.station.name, cfg.station.tagline].filter(Boolean).join(' · '),
      channelBug: `CH ${subject.channelNumber} · ${subject.channelName.toUpperCase()}`,
      voiceover: templates.promo(subject).voiceover,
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
