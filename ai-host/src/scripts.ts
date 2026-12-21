// Writes the words for each clip. The LLM gets the host persona (like a
// Sub/Wave DJ persona) plus the clip style picked for this clip (see
// clipstyles.ts, editable on the /styles page), and asks for a small JSON
// object; anything it gets wrong falls back to a template, so a broken or
// missing model never stops the station from having breaks.

import { z } from 'zod';
import type { Config } from './config.js';
import type { Llm } from './llm.js';
import { builtInStyle, LOOKS, type ClipStyle, type LookId, type StyleSettings } from './clipstyles.js';

export type ClipKind = 'station-id' | 'commercial' | 'promo';

/** The old six ad formats; render.ts still has a look for each (fallback renderer). */
export type AdFormat = 'infomercial' | 'luxury' | 'retro' | 'pharma' | 'tech' | 'local';

const LEGACY_FORMAT: Record<LookId, AdFormat> = {
  toy80s: 'retro',
  infomercial: 'infomercial',
  pharma: 'pharma',
  luxury: 'luxury',
  tech: 'tech',
  local: 'local',
  lawyer: 'local',
};

/** One spoken line of a commercial and the words on screen while it plays. */
export type Beat = { say: string; caption: string };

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
  /** Commercials: the product's name. */
  product?: string;
  /** Commercials: what the ad is about ("fitted sheets"), kept so later ads pick other subjects. */
  topic?: string;
  /** Commercials: the area of life the writer was steered to (AD_AREAS). */
  area?: string;
  /** Commercials: the spoken beats with their captions, in order (the last is the call to action). */
  beats?: Beat[];
  /** Commercials: the visual look (adrender.ts). */
  look?: LookId;
  /** Commercials: the old format name, for the fallback renderer. */
  format?: AdFormat;
  /** Voice role for tts.ts. */
  voice?: string;
  /** The clip style that made it. */
  styleId?: string;
  styleName?: string;
  /** Station IDs and promos: accent colour from the style ("#rrggbb"). */
  accent?: string;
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
  premises: z.array(z.string()).optional(),
  topic: z.string().trim().max(80).default(''),
  brand: z.string().trim().min(2).max(40),
  product: z.string().trim().min(2).max(60),
  tagline: z.string().trim().min(2).max(80),
  beats: z
    .array(z.object({ say: z.string().trim().min(2).max(400), caption: z.string().trim().max(70).default('') }))
    .min(2)
    .max(6),
  offer: z.string().max(40).default(''),
  contact: z.string().max(60).default(''),
  disclaimer: z.string().max(220).default(''),
});

/** Accepts the older reply shape ({cards, voiceover}) by turning it into beats. */
export function beatsFromCards(obj: unknown): unknown {
  if (!obj || typeof obj !== 'object') return obj;
  const o = obj as Record<string, unknown>;
  if (Array.isArray(o.beats) || typeof o.voiceover !== 'string') return obj;
  const cards = Array.isArray(o.cards) ? o.cards.map(String) : [];
  const sentences = o.voiceover.match(/[^.!?]+[.!?]*\s*/g)?.map((x) => x.trim()).filter(Boolean) ?? [o.voiceover];
  const n = Math.max(2, Math.min(cards.length + 1, sentences.length));
  const per = Math.ceil(sentences.length / n);
  const beats = Array.from({ length: n }, (_, i) => ({
    say: sentences.slice(i * per, (i + 1) * per).join(' '),
    caption: i === 0 ? String(o.tagline ?? '') : cards[i - 1] ?? '',
  })).filter((b) => b.say);
  return beats.length >= 2 ? { ...o, beats } : obj;
}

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
    'every brand and product you invent must be fictional;',
    'write spoken lines as natural spoken English with no stage directions, emoji, hashtags or URLs;',
    'answer with ONE JSON object only, no markdown fences, no commentary.',
  ].join('\n');
}

/** What makes a fake ad land. Sent with every commercial request. */
export const COMEDY_RULES = [
  'How to make it funny (this matters most):',
  '- Start from something TRUE: a real, specific, everyday annoyance, or a real ad cliche everyone recognises. The viewer should nod before they laugh.',
  '- Add ONE absurd twist and follow it with total commitment and its own logic. Silly enough that nobody could believe it, true enough to sting a little.',
  '- Play it completely straight, in the exact rhythm, catchphrases and cliches of the real genre. Never wink at the viewer or call it a parody.',
  '- Be concrete and specific ("4 out of 5 dads", "seats seven action figures or five and a cooler", "now with 12 percent less beeping"). Specific is funny; random is not.',
  '- Escalate: each beat a little more ridiculous than the last. Save the biggest laugh for the end or slip it into the small print.',
  '- The brand and product names must sound like believable names for that genre, not joke names. No pun as the whole joke. No filler like "amazing" or "revolutionary".',
].join('\n');

/**
 * Parts of everyday life an ad's subject can come from. Each request gets one
 * the recent ads haven't used, so a batch spreads across many subjects instead
 * of the model's favourite (it once wrote three fitted-sheet ads out of eight).
 */
export const AD_AREAS = [
  'the kitchen and cooking', 'commuting and traffic', 'the office and meetings', 'pets', 'the garden and yard',
  'the bathroom', "kids' homework and school runs", 'the weather', 'phones and chargers', 'the grocery store',
  'parking', 'the gym and exercise', 'neighbours', 'sleep and mornings', 'birthday parties', 'road trips',
  'passwords and computers', 'the dentist and the doctor', 'flat-pack furniture', 'the TV remote and streaming',
  'leftovers and the fridge', 'airports and flying', 'house plants', 'small talk and awkward social moments',
  'hobbies and crafts', 'camping and the outdoors', 'shoes and socks', 'the car', 'holidays and relatives',
  'money and bills', 'cleaning and dust', 'restaurants and takeout', 'hair and haircuts', 'the mail and parcels',
  'getting older', 'board games and family game night', 'snacks', 'music and noise', 'sports fans', 'moving house',
] as const;

/** An ad already on air: what the writer must not repeat. */
export type RecentAd = { brand?: string; product?: string; topic?: string; area?: string };

const STOP = new Set(
  'that this with your from have just they them their there what when will into than then very more most much some only also over about like make made does doing done thing things stuff every everyday real really other ones while where which still being been were each such the and for are but not you all any can had her was one our out day get has him his how man new now old see two way who boy did its let put say she too use time home house people kids family life work problem problems annoying annoyance trying getting forgetting little tiny'.split(' '),
);

/** The words that say what a topic is about ("fitted sheets" -> sheet, fitted). */
export function topicWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return new Set(
    words
      .filter((w) => w.length >= 4 && !STOP.has(w))
      .map((w) => (w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)),
  );
}

/** The recent ad whose subject `topic` repeats, if any (they share a content word). */
export function repeatedTopic(topic: string, recent: RecentAd[]): RecentAd | undefined {
  const mine = topicWords(topic);
  if (!mine.size) return undefined;
  return recent.find((r) => {
    const theirs = topicWords([r.topic, r.product].filter(Boolean).join(' '));
    for (const w of mine) if (theirs.has(w)) return true;
    return false;
  });
}

/** Picks an area of life the last few ads haven't touched. */
export function pickArea(recent: RecentAd[], rand = Math.random): string {
  const used = new Set(recent.slice(-Math.floor(AD_AREAS.length / 2)).map((r) => r.area));
  const fresh = AD_AREAS.filter((a) => !used.has(a));
  return pick(fresh.length ? fresh : AD_AREAS, rand);
}

const asRecent = (list: (string | RecentAd)[]): RecentAd[] => list.map((r) => (typeof r === 'string' ? { brand: r } : r));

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

const countWords = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** Drops middle beats (never the first or the call to action) until the words fit. */
export function fitBeats(beats: Beat[], maxWords: number): Beat[] {
  const out = beats.map((b) => ({ say: b.say.trim(), caption: b.caption.trim() }));
  const total = () => out.reduce((a, b) => a + countWords(b.say), 0);
  while (out.length > 2 && total() > maxWords) out.splice(out.length - 2, 1);
  if (total() > maxWords) {
    // Still long: trim the first beat, keep the call to action whole.
    const room = Math.max(6, maxWords - countWords(out[out.length - 1]!.say));
    out[0] = { ...out[0]!, say: trimWords(out[0]!.say, room) };
  }
  return out;
}

/** Seconds a commercial aims for: the style page's setting within MAX_COMMERCIAL_SECONDS. */
export function commercialTarget(cfg: Config, settings?: StyleSettings): number {
  return Math.max(10, Math.min(cfg.clips.maxCommercialSeconds, settings?.commercialSeconds ?? cfg.clips.maxCommercialSeconds) - 2);
}

export class ScriptWriter {
  constructor(
    private cfg: Config,
    private llm: Llm,
    private rand: () => number = Math.random,
  ) {}

  /** `greeting`: a holiday's day-of greeting, e.g. "Happy Veterans Day". */
  async stationId(upNext: string[] = [], greeting = '', style?: ClipStyle): Promise<CardScript> {
    const { cfg } = this;
    const reply = await this.llm.write(
      systemPrompt(cfg),
      [
        'Write a 6 to 9 second station ident.',
        style?.brief ? `Tone: ${style.brief}` : '',
        `It must say the station name "${cfg.station.name}".`,
        greeting ? `It airs today only, so it must open with "${greeting} from ${cfg.station.name}!"` : '',
        upNext.length ? `You may tease one of these coming up: ${upNext.slice(0, 3).join('; ')}.` : '',
        'Return {"slogan": "short on-screen slogan, max 8 words", "voiceover": "max 22 words"}.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    const parsed = reply ? StationIdSchema.safeParse(extractJson(reply)) : null;
    const base = withStyle(templates.stationId(cfg, upNext, this.rand, greeting), style);
    if (parsed?.success) {
      const said = !greeting || parsed.data.voiceover.toLowerCase().includes(greeting.toLowerCase());
      return { ...base, subline: parsed.data.slogan, voiceover: said ? parsed.data.voiceover : `${greeting} from ${cfg.station.name}! ${parsed.data.voiceover}` };
    }
    return base;
  }

  /**
   * A fake commercial in `style` (default: the built-in infomercial).
   * `recent`: ads already on air (or just brand names). The new ad avoids
   * their brands and their subjects, and is steered to a fresh area of life.
   */
  async commercial(recent: (string | RecentAd)[], style?: ClipStyle, settings?: StyleSettings): Promise<CardScript> {
    const { cfg } = this;
    const ads = asRecent(recent);
    const brands = ads.map((a) => a.brand).filter((b): b is string => !!b);
    const subjects = ads
      .map((a) => [a.topic, a.product].filter(Boolean).join(' / '))
      .filter(Boolean)
      .slice(-30);
    const st = style ?? builtInStyle('infomercial')!;
    const seconds = commercialTarget(cfg, settings);
    const words = wordsFor(seconds - 2);
    const area = pickArea(ads, this.rand);
    const prompt = (retry: string) =>
      [
        `Write a fake TV commercial, about ${seconds} seconds read aloud, in this style: ${st.name}.`,
        st.brief ? `The style: ${st.brief}` : '',
        st.ideas ? `Ideas you may riff on or ignore (never copy them word for word, and prefer a fresh idea of your own): ${st.ideas}` : '',
        settings?.houseRules ? `House rules from the station owner, follow them: ${settings.houseRules}` : '',
        '',
        COMEDY_RULES,
        '',
        `For variety, find this ad's subject in this part of everyday life: ${area}. Bend it to fit the style; if it truly cannot fit, pick any other subject.`,
        subjects.length
          ? `These ads already air on this station. Your subject must have nothing to do with any of them (not the same object, chore or annoyance, even under another name): ${subjects.join('; ')}.`
          : '',
        brands.length ? `Do not reuse these brands: ${brands.join(', ')}.` : '',
        retry,
        'First jot down three premises about quite different subjects, then write the ad for the funniest one.',
        'Return {"premises": ["three one-line premises"], "topic": "the everyday thing or annoyance the ad is about, 2 to 5 words", "brand": "...", "product": "the product name", "tagline": "max 8 words",',
        ' "beats": [{"say": "what the voice says in this beat", "caption": "on-screen words for this beat, max 6 words"}],',
        ' "offer": "short price or deal line, or empty", "contact": "fake phone number or address, or empty",',
        ' "disclaimer": "one line of small print with a quiet joke in it"}.',
        `Use 3 to 5 beats: the hook, the product, one or two escalating details, and a last call-to-action beat that says the brand. All "say" lines together: at most ${words} words.`,
      ]
        .filter((l, i, a) => l || (a[i - 1] ?? '') !== '')
        .join('\n');

    let retry = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await this.llm.write(systemPrompt(cfg), prompt(retry));
      const parsed = reply ? CommercialSchema.safeParse(beatsFromCards(extractJson(reply))) : null;
      if (!parsed?.success) {
        if (reply && parsed) console.warn(`[scripts] commercial reply not usable: ${parsed.error.issues[0]?.message}`);
        break;
      }
      const d = parsed.data;
      const topic = d.topic || d.product;
      const sameBrand = brands.some((b) => b.toLowerCase() === d.brand.toLowerCase());
      const twin = repeatedTopic(topic, ads);
      if (sameBrand || twin) {
        const why = sameBrand ? `the brand "${d.brand}" is already taken` : `"${topic}" is too close to an ad already on air (${[twin!.topic, twin!.product].filter(Boolean).join(' / ')})`;
        console.warn(`[scripts] commercial rejected: ${why}`);
        retry = `Your last attempt was rejected: ${why}. Choose a completely different subject and brand.`;
        continue;
      }
      const beats = fitBeats(
        d.beats.map((b) => ({ say: b.say, caption: b.caption || '' })),
        words,
      );
      return {
        ...commercialScript(st, {
          brand: d.brand,
          product: d.product,
          tagline: d.tagline,
          beats,
          offer: d.offer,
          contact: d.contact,
          disclaimer: d.disclaimer,
        }),
        topic,
        area,
      };
    }
    return templates.commercial(cfg, ads, this.rand, st, words);
  }

  async promo(subject: PromoSubject, style?: ClipStyle): Promise<CardScript> {
    const { cfg } = this;
    const reply = await this.llm.write(
      systemPrompt(cfg),
      [
        'Write a 10 to 14 second promo for an upcoming programme on this station, like a real network trailer voiceover.',
        style?.brief ? `Tone: ${style.brief}` : '',
        `Programme: "${subject.title}"${subject.year ? ` (${subject.year})` : ''}. Airs: ${subject.when} on channel ${subject.channelNumber} (${subject.channelName}).`,
        subject.summary ? `About it: ${subject.summary.slice(0, 400)}` : '',
        'Say the title, when it airs and the channel. Do not invent plot details beyond what is given.',
        'Return {"headline": "max 7 words for the screen", "voiceover": "max 32 words"}.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    const parsed = reply ? PromoSchema.safeParse(extractJson(reply)) : null;
    const base = withStyle(templates.promoCard(cfg, subject), style);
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

/** Stamps a station ID or promo with its style (name, accent, voice). */
function withStyle(script: CardScript, style?: ClipStyle): CardScript {
  if (!style) return script;
  return { ...script, styleId: style.id, styleName: style.name, accent: style.accent || undefined, voice: style.voice || undefined };
}

type AdCopy = {
  brand: string;
  product: string;
  tagline: string;
  beats: Beat[];
  offer?: string;
  contact?: string;
  disclaimer: string;
};

/** Builds the CardScript for a commercial in `style`. */
export function commercialScript(style: ClipStyle, ad: AdCopy): CardScript {
  const look = style.look ?? 'infomercial';
  const captions = ad.beats.map((b) => b.caption).filter(Boolean);
  return {
    kind: 'commercial',
    look,
    format: LEGACY_FORMAT[look],
    voice: style.voice || LOOKS[look].voice,
    styleId: style.id,
    styleName: style.name,
    tag: 'SPONSORED',
    headline: ad.brand,
    subline: ad.tagline,
    product: ad.product,
    cards: [ad.product, ...captions].slice(0, 5),
    beats: ad.beats,
    offer: ad.offer || undefined,
    contact: ad.contact || undefined,
    smallPrint: ad.disclaimer,
    voiceover: ad.beats.map((b) => b.say).join(' '),
    brand: ad.brand,
  };
}

// ---------------------------------------------------------------------------
// Templates: used with LLM_PROVIDER=none, or whenever the model misbehaves.
// Keyed by the built-in style they belong to.
// ---------------------------------------------------------------------------

const b = (say: string, caption: string): Beat => ({ say, caption });

export const FAKE_ADS: Record<string, AdCopy[]> = {
  'toy-80s': [
    {
      brand: 'Tax Return Rangers', product: 'Tax Return Rangers Action Figures', tagline: 'Deductions... ACTIVATE!',
      beats: [
        b('The evil Captain Audit is attacking Rangertown!', 'CAPTAIN AUDIT ATTACKS!'),
        b('But the Tax Return Rangers have the power of itemized deductions!', 'ITEMIZED DEDUCTION POWER!'),
        b("Press Gary's back for real calculator action! Every Ranger comes with a tiny filing cabinet and a vague sense of dread!", 'REAL CALCULATOR ACTION!'),
        b('Tax Return Rangers! Collect all four quarterly estimates!', 'COLLECT ALL 4 QUARTERLIES!'),
      ],
      offer: 'Collect all 4!', disclaimer: 'Each sold separately. Refund not included. Figures do not actually file.',
    },
    {
      brand: 'Mega Minivan Bot', product: 'Mega Minivan Bot', tagline: 'More than meets the cul-de-sac!',
      beats: [
        b("It's a minivan! But wait... it's a robot!", "IT'S A ROBOT!"),
        b('A robot that transforms into... a slightly bigger minivan!', 'EVEN MORE MINIVAN!'),
        b('Seats seven action figures, or five and a cooler! Real sliding door sound! Real dad sigh sound!', 'REAL DAD SIGH SOUND!'),
        b('Mega Minivan Bot! More than meets the cul-de-sac!', 'MORE THAN MEETS THE CUL-DE-SAC'),
      ],
      offer: 'Booster seat sold separately', disclaimer: 'Robot does not transform. It is a minivan. Batteries not included.',
    },
    {
      brand: 'Glamour Gail', product: "Glamour Gail's Dream Dental Plan", tagline: "She's got it all. Now she's covered.",
      beats: [
        b("It's Glamour Gail! She's got the dream house! The dream car!", 'THE DREAM HOUSE!'),
        b('And now... the Dream Dental Plan!', 'THE DREAM DENTAL PLAN!'),
        b('Comes with a teeny tiny deductible and a real waiting room with real old magazines!', 'REAL WAITING ROOM!'),
        b("Glamour Gail's Dream Dental Plan! Gail's covered. Are you?", "GAIL'S COVERED!"),
      ],
      offer: 'Collect the whole network!', disclaimer: 'Pre-existing conditions sold separately. Ken-style boyfriend not covered.',
    },
    {
      brand: 'Ooze-O', product: 'Ooze-O Mystery Slime', tagline: "It's gross! It's green! It's mostly wet!",
      beats: [
        b("It's green! It's gooey! It's Ooze-O!", "IT'S OOZE-O!"),
        b('Squish it! Stretch it! Watch it slowly soak into the carpet forever!', 'SOAKS IN FOREVER!'),
        b('New Ooze-O comes in a real trash can, so Mom knows exactly where to put it!', 'REAL TRASH CAN!'),
        b("Ooze-O! It's mostly just wet!", "IT'S MOSTLY WET!"),
      ],
      offer: 'Now in Lime and Other Lime', disclaimer: 'Not for carpets, hair, dogs or Grandma. Contents may already be dry.',
    },
  ],
  cereal: [
    {
      brand: 'Sugar Blasters', product: 'Frosted Sugar Blasters', tagline: 'Part of this complete breakfast!',
      beats: [
        b("Hey kids! It's Sugar Blasters! Now with forty percent more blast!", '40% MORE BLAST!'),
        b("And there's a prize inside every box!", 'PRIZE INSIDE!'),
        b("It's a coupon... for a different cereal!", "IT'S A COUPON!"),
        b('Sugar Blasters! Part of this complete breakfast. The rest of the breakfast is doing most of the work.', 'PART OF THIS COMPLETE BREAKFAST'),
      ],
      disclaimer: 'Blast not measured. Breakfast shown is mostly the orange juice.',
    },
    {
      brand: 'Wizard Whirls', product: 'Marshmallow Wizard Whirls', tagline: 'They\'re magically delicious-ish!',
      beats: [
        b("Barry the Breakfast Wizard has guarded his Wizard Whirls for eight hundred years.", '800 YEARS!'),
        b("He's very tired, kids. Please stop chasing him.", 'PLEASE STOP CHASING BARRY'),
        b('Now with marshmallow stars, moons, and a little marshmallow lawyer!', 'NEW MARSHMALLOW LAWYER!'),
        b('Wizard Whirls! Barry wants to retire!', 'BARRY WANTS TO RETIRE'),
      ],
      disclaimer: 'Barry is under a non-chase order in four states.',
    },
  ],
  infomercial: [
    {
      brand: 'Remote Leash', product: 'The Remote Leash', tagline: 'Never lose the remote. Ever. Again.',
      beats: [
        b('Has this ever happened to you? You sit down, and the remote... is gone. Forever.', 'THERE HAS TO BE A BETTER WAY!'),
        b('Introducing the Remote Leash! A six-foot bungee cord that ties your remote to your wrist!', 'TIES RIGHT TO YOUR WRIST!'),
        b("Now you'll never lose it again. Or leave the couch. Or shower alone.", 'NEVER LOSE IT AGAIN!'),
        b("But wait, there's more! Order now and get a second leash for the TV! Only nineteen ninety-nine!", "BUT WAIT, THERE'S MORE!"),
      ],
      offer: 'Only $19.99!', contact: '1-800-LEASH-ME', disclaimer: 'Remote Leash is not a medical device. Please shower separately.',
    },
    {
      brand: 'Sheet Wrangler', product: 'The Sheet Wrangler', tagline: 'Fitted sheets, finally defeated.',
      beats: [
        b("Can't fold a fitted sheet? Nobody can. Scientists have tried.", "NOBODY CAN FOLD THESE!"),
        b('Introducing the Sheet Wrangler! Just stuff your sheet inside and close the lid.', 'JUST STUFF AND CLOSE!'),
        b("Now it's a box! Your problem is the box's problem now!", "NOW IT'S A BOX!"),
        b('The Sheet Wrangler! Three easy payments of twenty-nine ninety-five! Call now!', 'CALL NOW!'),
      ],
      offer: '3 payments of $29.95', contact: '1-888-WRANGLE', disclaimer: 'Sheet remains unfolded inside box. Do not open box.',
    },
    {
      brand: 'Bottle Bopper', product: 'The Bottle Bopper', tagline: 'Get every last drop. Violently.',
      beats: [
        b("Tired of smacking the ketchup bottle like it owes you money?", 'SMACK SMACK SMACK!'),
        b('The Bottle Bopper does the smacking for you, at four hundred smacks per minute!', '400 SMACKS PER MINUTE!'),
        b("It gets every last drop. On your fries, your table, your ceiling, and your neighbour's car.", 'EVERY LAST DROP!'),
        b("Bottle Bopper! Only fourteen ninety-nine! Safety goggles included!", 'GOGGLES INCLUDED!'),
      ],
      offer: 'Only $14.99!', contact: '1-800-BOP-BOPS', disclaimer: 'Not for use near walls, people or mustard.',
    },
  ],
  pharma: [
    {
      brand: 'Remembera', product: 'Remembera', tagline: 'For doorway amnesia.',
      beats: [
        b('You walk into a room. And you forget why.', 'DOORWAY AMNESIA'),
        b("If you suffer from doorway amnesia, ask your doctor about Remembera.", 'ASK YOUR DOCTOR'),
        b("Side effects may include remembering why you came in, remembering everything else, and suddenly recalling every embarrassing thing you said in two thousand and nine.", 'REMEMBER WHY YOU CAME IN'),
        b('Remembera. Wait, what was I saying?', 'Remembera'),
      ],
      disclaimer: 'Side effects may include remembering why you came in, remembering everything else, recalling every embarrassing thing you said in 2009, and knowing where the scissors are.',
    },
    {
      brand: 'Replyzac', product: 'Replyzac', tagline: 'Relief from reply-all regret.',
      beats: [
        b('That feeling, when you hit reply all.', 'THAT FEELING.'),
        b('Replyzac may help with the symptoms of reply-all regret, so you can face the office kitchen again.', 'FACE THE KITCHEN AGAIN'),
        b('Do not take Replyzac if you are the person who started the thread. Side effects may include unsubscribing, moving to a cabin, and typing a message and never sending it.', 'TALK TO YOUR DOCTOR'),
        b('Replyzac. Talk to your doctor. Just your doctor.', 'Replyzac'),
      ],
      disclaimer: 'Side effects may include unsubscribing from everything, moving to a cabin, drafting messages you never send, and a strong urge to use BCC.',
    },
    {
      brand: 'Chargitol', product: 'Chargitol', tagline: 'For low-battery anxiety.',
      beats: [
        b('Two percent. No charger. Your heart begins to race.', '2% REMAINING'),
        b('Chargitol treats the symptoms of low-battery anxiety, so you can live a little.', 'LIVE A LITTLE'),
        b("Side effects may include leaving the house without a cable, looking at a sunset, and briefly not knowing what time it is.", 'ASK YOUR DOCTOR'),
        b('Chargitol. Because life is more than a percentage.', 'Chargitol'),
      ],
      disclaimer: 'Side effects may include leaving the house without a cable, looking at a sunset, eye contact, and not knowing what time it is.',
    },
  ],
  luxury: [
    {
      brand: 'Mardi', product: 'Mardi, by Maison Leveque', tagline: 'The fragrance of the middle of the week.',
      beats: [
        b('Tuesday.', 'Tuesday.'),
        b('Notes of fluorescent light. A printer, warming up. A sandwich you are saving for later.', 'A sandwich, saved for later.'),
        b('It is not the weekend. It will never be the weekend.', 'It is not the weekend.'),
        b('Mardi. By Maison Leveque.', 'MARDI'),
      ],
      disclaimer: 'Mardi is available every day of the week, except Tuesday.',
    },
    {
      brand: 'Velour', product: 'The Velour Slipper GT', tagline: 'Engineered for the hallway.',
      beats: [
        b('Precision. Comfort. Velocity.', 'Precision.'),
        b('Zero to fridge in four seconds.', 'Zero to fridge in 4 seconds.'),
        b('Because the walk to the kitchen deserves more.', 'The kitchen deserves more.'),
        b('The Velour Slipper GT.', 'VELOUR GT'),
      ],
      disclaimer: 'Closed course. Professional shuffler. Do not attempt on stairs.',
    },
    {
      brand: 'Le Retard', product: 'Le Retard Chronographe', tagline: 'It only tells you that you are late.',
      beats: [
        b('Time. We cannot hold it.', 'Time.'),
        b('Le Retard does not tell you the hour. It tells you only one thing.', 'Only one thing.'),
        b('You are late.', 'You are late.'),
        b('Le Retard. Since whenever.', 'LE RETARD'),
      ],
      disclaimer: 'Watch is always correct. You are always late.',
    },
  ],
  tech: [
    {
      brand: 'Spoon', product: 'Spoon Pro', tagline: 'Soup. Reimagined.',
      beats: [
        b('We asked ourselves. What if a spoon... could do more?', 'What if a spoon could do more?'),
        b('Spoon Pro. It holds soup. Like before. But now it has an app.', 'Now it has an app.'),
        b('Firmware updates every night. Soup holding, now three percent deeper.', '3% deeper.'),
        b('Spoon Pro. Nine ninety-nine a month. Soup sold separately.', 'Spoon Pro'),
      ],
      offer: '$9.99/month', disclaimer: 'Spoon Pro requires an internet connection to spoon.',
    },
    {
      brand: 'Portal', product: 'Portal Door OS', tagline: 'Your door. Now with updates.',
      beats: [
        b('For centuries, doors have done two things. Open. And close.', 'Open. Close.'),
        b('Portal Door OS does both. With notifications.', 'With notifications.'),
        b('Please do not close your door while it is updating.', 'Do not close while updating.'),
        b('Portal. The door, rethought.', 'Portal'),
      ],
      offer: 'Available whenever', disclaimer: 'Update may take up to 40 minutes. Use a window.',
    },
  ],
  local: [
    {
      brand: "Big Earl's", product: "Big Earl's Recliner Barn", tagline: 'We recline so you can recline.',
      beats: [
        b("Hi, I'm Big Earl, and at Big Earl's Recliner Barn we've got over six recliners!", 'OVER 6 RECLINERS!'),
        b("That's my wife Doreen. She's in recliner number four. She's been there since March.", 'SAY HI DOREEN!'),
        b('Every recliner comes with a free cup holder, and a free second cup holder if you ask nicely.', 'FREE CUP HOLDER!'),
        b("Come on down to twelve Cushion Lane in Sofaville! We recline, so you can recline!", 'COME ON DOWN!'),
      ],
      contact: '12 Cushion Lane, Sofaville', disclaimer: 'Earl is of average size. Doreen is not for sale.',
    },
    {
      brand: 'Carpet Kingdom', product: "Carpet Kingdom's We Sold The Building Sale", tagline: 'Everything must go. Including us.',
      beats: [
        b("Hi, I'm Debbie from Carpet Kingdom, and we accidentally sold the building.", 'WE SOLD THE BUILDING!'),
        b('Everything must go by Friday. Every rug, every runner, and my brother Steve.', 'EVERYTHING MUST GO!'),
        b("If it's on the floor, it's on sale. If it's not on the floor, Steve will put it there.", "IF IT'S ON THE FLOOR, IT'S ON SALE"),
        b('Carpet Kingdom, forty-four Pile Road, Shagton. Bring a truck!', 'BRING A TRUCK!'),
      ],
      contact: '44 Pile Road, Shagton', disclaimer: 'Steve is not technically for sale.',
    },
    {
      brand: "Sleepless Sam's", product: "Sleepless Sam's Mattress Outlet", tagline: 'Open 24 hours. I can\'t sleep either.',
      beats: [
        b("Hi, I'm Sleepless Sam. My mattress outlet is open twenty-four hours, because I can't sleep either.", 'OPEN 24 HOURS!'),
        b("I've tested every mattress in this store. Personally. Last night. All of them.", 'PERSONALLY TESTED!'),
        b("Come in at three in the morning and we'll talk about it. I'll make coffee.", "I'LL MAKE COFFEE"),
        b("Sleepless Sam's! Nine Yawn Street, Dozeville!", 'COME ON DOWN!'),
      ],
      contact: '9 Yawn Street, Dozeville', disclaimer: 'Sam has not slept since the grand opening.',
    },
  ],
  lawyer: [
    {
      brand: 'Gary Pell', product: 'Gary Pell, Attorney at Law', tagline: 'I fight for the toe.',
      beats: [
        b('Have you or a loved one stubbed a toe on furniture that was exactly where you left it?', 'STUBBED A TOE?'),
        b("You may be entitled to compensation. Or at least a hug. I'm Gary Pell, and I fight for the toe.", 'I FIGHT FOR THE TOE'),
        b("Coffee tables. Bed frames. That one step in the garage. They think they can get away with it. Not on my watch.", 'NOT ON MY WATCH'),
        b('Call Gary Pell. One eight hundred, O W, my toe.', 'CALL NOW'),
      ],
      contact: '1-800-OW-MY-TOE', disclaimer: 'Gary Pell has never won a case against a coffee table.',
    },
    {
      brand: 'Hartley & Hartley', product: 'Hartley & Hartley, Coffee Injury Lawyers', tagline: 'Lukewarm is a crime.',
      beats: [
        b('Did you order a hot coffee, and receive a merely warm coffee?', 'MERELY WARM COFFEE?'),
        b('You may be entitled to a hotter coffee. At Hartley and Hartley, we believe lukewarm is a crime.', 'LUKEWARM IS A CRIME'),
        b("We've recovered millions of degrees for people just like you.", 'MILLIONS OF DEGREES RECOVERED'),
        b('Hartley and Hartley. We take it personally. Call now.', 'CALL NOW'),
      ],
      contact: '1-888-TOO-COOL', disclaimer: 'The other Hartley does not drink coffee.',
    },
  ],
  'car-dealer': [
    {
      brand: "Mad Marty's", product: "Mad Marty's Minivan Madness", tagline: 'Every van has a story.',
      beats: [
        b("It's Mad Marty's Minivan Madness, and Marty has lost his mind!", 'MARTY HAS LOST HIS MIND!'),
        b('Every van has a story. Most of the stories are about juice boxes.', 'EVERY VAN HAS A STORY!'),
        b('Low miles, high snacks! Some of these vans have seen things! Marty will not tell you what!', 'LOW MILES! HIGH SNACKS!'),
        b("Mad Marty's! Out on Route Nine! Look for the tube man! He's also mad!", 'LOOK FOR THE TUBE MAN!'),
      ],
      offer: '$0 down, $0 sense', contact: 'Route 9, Exit Whatever', disclaimer: 'Crumbs included at no extra charge.',
    },
  ],
};

/** All template ads with their style's look, for styles that have none of their own. */
function adsFor(style: ClipStyle): AdCopy[] {
  if (FAKE_ADS[style.id]) return FAKE_ADS[style.id]!;
  const sameLook = Object.entries(FAKE_ADS)
    .filter(([id]) => builtInStyle(id)?.look === style.look)
    .flatMap(([, ads]) => ads);
  return sameLook.length ? sameLook : Object.values(FAKE_ADS).flat();
}

/** Every template ad (smoke tests and the old renderer's tests use these). */
export const FAKE_PRODUCTS = Object.entries(FAKE_ADS).flatMap(([id, ads]) => ads.map((ad) => ({ styleId: id, ...ad })));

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

  commercial(cfg: Config, recent: (string | RecentAd)[], rand = Math.random, style?: ClipStyle, maxWords?: number): CardScript {
    const st = style ?? builtInStyle('infomercial')!;
    const ads = asRecent(recent);
    const all = adsFor(st);
    const fresh = all.filter((p) => !ads.some((a) => a.brand === p.brand) && !repeatedTopic(`${p.product} ${p.tagline}`, ads));
    const ad = pick(fresh.length ? fresh : all, rand);
    const words = maxWords ?? wordsFor(commercialTarget(cfg) - 2);
    return commercialScript(st, { ...ad, beats: fitBeats(ad.beats, words) });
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
