// Clip styles: what kinds of fake commercials (and station IDs and promos)
// the host makes, how each one is written, how it looks and which voice reads
// it. A built-in set ships here; the web page (/styles) edits them, adds new
// ones and turns them on and off. Edits live in clip-styles.json in the clips
// folder, beside programmer.json, so they survive image updates.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ClipKind } from './scripts.js';

/** Visual looks for fake commercials. adrender.ts draws each one. */
export const LOOKS = {
  toy80s: { name: '80s toy / cereal', voice: 'toy80s', about: 'Chrome logo, laser grid, starbursts, VHS tape wobble.' },
  infomercial: { name: 'Late-night infomercial', voice: 'infomercial', about: 'Big yellow type, check marks, flashing price burst, CALL NOW bar.' },
  pharma: { name: 'Pharmaceutical', voice: 'pharma', about: 'Soft pastels, calm thin type, side effects crawl.' },
  luxury: { name: 'Luxury perfume / car', voice: 'luxury', about: 'Black and gold, spaced capitals, letterbox, film grain.' },
  tech: { name: 'Tech launch', voice: 'tech', about: 'White, minimal, one glowing gradient, huge thin type.' },
  local: { name: 'Local business', voice: 'local', about: 'Rainbow WordArt, stars, address banner, camcorder fuzz.' },
  lawyer: { name: 'Injury lawyer', voice: 'lawyer', about: 'Navy and gold, giant phone number, courthouse columns.' },
} as const;
export type LookId = keyof typeof LOOKS;
export const LOOK_IDS = Object.keys(LOOKS) as LookId[];

/** Voice roles the page offers (tts.ts has a voice for each; TTS_VOICES can override). */
export const VOICE_ROLES: Record<string, string> = {
  'station-id': 'Station announcer',
  promo: 'Movie-trailer narrator',
  toy80s: '80s kids-TV announcer',
  infomercial: 'Shouty infomercial host',
  pharma: 'Calm pharma voice',
  luxury: 'Hushed luxury whisper',
  tech: 'Tech keynote',
  local: 'Folksy shop owner',
  lawyer: 'Serious TV lawyer',
  commercial: 'Friendly ad voice',
};

export const KINDS: ClipKind[] = ['commercial', 'station-id', 'promo'];

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const ClipStyleSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,40}$/),
  kind: z.enum(['commercial', 'station-id', 'promo']),
  name: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  /** 1-10: how often this style comes up compared with the other enabled ones. */
  weight: z.number().int().min(1).max(10).default(3),
  /** What to write: the kind of ad, its era, tropes and tone. */
  brief: z.string().trim().max(1500).default(''),
  /** Optional ideas, products or lines to riff on (the writer won't copy them). */
  ideas: z.string().trim().max(1500).default(''),
  /** Commercials: the visual look. */
  look: z.enum(LOOK_IDS as [LookId, ...LookId[]]).optional(),
  /** Voice role (see VOICE_ROLES). Empty = the look's own voice. */
  voice: z.string().max(40).default(''),
  /** Station IDs and promos: accent colour. Empty = the built-in colours. */
  accent: color.or(z.literal('')).default(''),
});
export type ClipStyle = z.infer<typeof ClipStyleSchema>;

export const SettingsSchema = z.object({
  /** Extra rules for every fake commercial ("keep it PG", "lots of dad jokes"...). */
  houseRules: z.string().trim().max(1500).default(''),
  /** How long fake ads aim to run, seconds (MAX_COMMERCIAL_SECONDS is the hard cap). */
  commercialSeconds: z.number().int().min(10).max(60).default(25),
});
export type StyleSettings = z.infer<typeof SettingsSchema>;

const FileSchema = z.object({
  styles: z.array(ClipStyleSchema).default([]),
  settings: SettingsSchema.partial().default({}),
});

const c = (s: Omit<ClipStyle, 'enabled' | 'weight' | 'ideas' | 'voice' | 'accent'> & Partial<ClipStyle>): ClipStyle =>
  ClipStyleSchema.parse(s);

export const DEFAULT_STYLES: ClipStyle[] = [
  c({
    id: 'toy-80s',
    kind: 'commercial',
    name: '80s toy commercial',
    look: 'toy80s',
    weight: 5,
    brief:
      'A 1980s Saturday-morning toy commercial. A wildly over-excited announcer, kids shouting the slogan, a rock-guitar jingle line. ' +
      'Real 80s toy tropes played straight: action figures with a "power" gimmick, playsets and vehicles sold separately, a villain version, ' +
      '"collect them all", "batteries not included", the toy shown doing things it clearly cannot do. ' +
      'The joke: the gimmick is something mundane, grown-up or disappointing sold as totally radical ' +
      '(an action figure whose power is filing taxes, a transforming robot that turns into a slightly bigger minivan, a fashion doll with a dental plan).',
    ideas: 'Tax Return Rangers; Mega Minivan Bot; Mall Cop Commandos; Slime that is mostly just wet; a laser-tag set with one gun',
  }),
  c({
    id: 'cereal',
    kind: 'commercial',
    name: 'Sugary cereal',
    look: 'toy80s',
    weight: 2,
    brief:
      'A sugary breakfast-cereal ad from the 80s or 90s: a cartoon mascot who is desperate about the cereal, kids who love it, ' +
      '"part of this complete breakfast" shot, a prize inside. The joke: the mascot\'s problem or the prize is weirdly specific and real ' +
      '(the prize is a coupon for a different cereal, the mascot is in a custody dispute with the box).',
  }),
  c({
    id: 'infomercial',
    kind: 'commercial',
    name: 'Late-night infomercial',
    look: 'infomercial',
    weight: 4,
    brief:
      'A loud late-night infomercial. Open on someone failing hilariously at an everyday task in black and white ("There has to be a better way!"), ' +
      'then a gadget that solves it in an absurdly over-engineered way. "But wait, there\'s more!", a second free one, a fake price and a fake phone number. ' +
      'Problems must be real and relatable (fitted sheets, the last bit of ketchup, untangling cables).',
  }),
  c({
    id: 'pharma',
    kind: 'commercial',
    name: 'Pharmaceutical',
    look: 'pharma',
    weight: 3,
    brief:
      'A calm pharmaceutical ad for a pill that treats a real, tiny, modern annoyance as a medical condition ' +
      '(reply-all regret, forgetting why you walked into a room, phone-at-2-percent anxiety). People smile in a park. ' +
      'End with a fast list of side effects that gets steadily more specific and alarming but stays family friendly.',
  }),
  c({
    id: 'luxury',
    kind: 'commercial',
    name: 'Luxury perfume or car',
    look: 'luxury',
    weight: 2,
    brief:
      'A hushed, pretentious luxury ad (perfume, watch or car) for something completely ordinary. Breathy one-word sentences, French-sounding brand, ' +
      'meaningless poetry. The joke is how seriously it takes something mundane (a scent called "Tuesday", a watch that only tells you it is late).',
  }),
  c({
    id: 'tech',
    kind: 'commercial',
    name: 'Tech product launch',
    look: 'tech',
    weight: 2,
    brief:
      'A minimalist tech launch for a pointless upgrade to an everyday object (a spoon with a subscription, a door with firmware updates). ' +
      'Dramatic pauses, "we rethought everything", tiny improvements announced like miracles, a ridiculous price.',
  }),
  c({
    id: 'local',
    kind: 'commercial',
    name: 'Local business',
    look: 'local',
    weight: 3,
    brief:
      'A cheap local TV ad read by the owner, who is clearly not an actor. A small-town business that is a little too specific ' +
      '(a mattress store that only sells to insomniacs, a carpet warehouse having a "we sold the building" sale). ' +
      'Over-sharing, a family member who waves, a made-up street address in a made-up town.',
  }),
  c({
    id: 'lawyer',
    kind: 'commercial',
    name: 'Injury lawyer',
    look: 'lawyer',
    weight: 2,
    brief:
      'A daytime-TV injury lawyer ad. Stern face, pointing at the camera, "Have you or a loved one been injured by...", ' +
      'for petty, relatable everyday harms (stubbed toes, a lukewarm coffee, a hug that lasted too long). Ends on a catchy phone number. ' +
      'Never a real lawyer or firm.',
  }),
  c({
    id: 'car-dealer',
    kind: 'commercial',
    name: 'Car dealership blowout',
    look: 'infomercial',
    weight: 2,
    enabled: false,
    brief:
      'A screaming car-dealership weekend sales event. The owner yells, prices are "crazy", there is an inflatable tube man. ' +
      'The cars are oddly specific (used getaway cars, a minivan that has seen things).',
  }),
  c({
    id: 'id-classic',
    kind: 'station-id',
    name: 'Classic announcer',
    brief: 'A warm, confident network station ident with a little wit.',
  }),
  c({
    id: 'id-late-night',
    kind: 'station-id',
    name: 'Cozy late night',
    weight: 2,
    brief: 'A drowsy, cozy late-night ident that gently teases the viewer for still being up.',
    accent: '#7b5cff',
  }),
  c({
    id: 'promo-trailer',
    kind: 'promo',
    name: 'Movie trailer',
    brief: 'A big movie-trailer narrator: "This fall..." energy, but true to what is given.',
  }),
];

/** Built-in fallback scripts for a style, used with no LLM. Keyed by style id. */
export function builtInStyle(id: string): ClipStyle | undefined {
  return DEFAULT_STYLES.find((s) => s.id === id);
}

export class ClipStyleStore {
  private saved: ClipStyle[] = [];
  private savedSettings: Partial<StyleSettings> = {};
  constructor(readonly file: string) {}

  async load(): Promise<void> {
    try {
      const parsed = FileSchema.safeParse(JSON.parse(await readFile(this.file, 'utf8')));
      if (parsed.success) {
        this.saved = parsed.data.styles;
        this.savedSettings = parsed.data.settings;
      } else console.warn(`[styles] ${this.file} is not valid, using the built-in styles: ${parsed.error.issues[0]?.message}`);
    } catch {
      // First run.
    }
  }

  all(): ClipStyle[] {
    const mine = new Map(this.saved.map((x) => [x.id, x]));
    const builtIn = DEFAULT_STYLES.map((d) => mine.get(d.id) ?? d);
    const custom = this.saved.filter((x) => !this.isBuiltIn(x.id));
    return [...builtIn, ...custom];
  }

  get(id: string): ClipStyle | undefined {
    return this.all().find((s) => s.id === id);
  }

  ofKind(kind: ClipKind, enabledOnly = true): ClipStyle[] {
    return this.all().filter((s) => s.kind === kind && (!enabledOnly || s.enabled));
  }

  isBuiltIn(id: string): boolean {
    return DEFAULT_STYLES.some((d) => d.id === id);
  }

  settings(): StyleSettings {
    return SettingsSchema.parse(this.savedSettings);
  }

  /** A weighted random pick among the enabled styles of `kind`, or undefined if none. */
  pick(kind: ClipKind, rand = Math.random): ClipStyle | undefined {
    const list = this.ofKind(kind);
    const total = list.reduce((a, s) => a + s.weight, 0);
    let r = rand() * total;
    for (const s of list) {
      r -= s.weight;
      if (r < 0) return s;
    }
    return list[list.length - 1];
  }

  async put(input: unknown): Promise<ClipStyle> {
    const style = ClipStyleSchema.parse(input);
    if (style.kind === 'commercial' && !style.look) style.look = 'infomercial';
    const existing = this.get(style.id);
    if (existing && existing.kind !== style.kind) throw new Error(`A ${existing.kind} style already uses the id "${style.id}"`);
    this.saved = [...this.saved.filter((x) => x.id !== style.id), style];
    await this.save();
    return style;
  }

  /** Deletes a custom style, or puts a built-in one back to its default. */
  async remove(id: string): Promise<void> {
    this.saved = this.saved.filter((x) => x.id !== id);
    await this.save();
  }

  async setSettings(input: unknown): Promise<StyleSettings> {
    this.savedSettings = SettingsSchema.partial().parse(input);
    await this.save();
    return this.settings();
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ styles: this.saved, settings: this.savedSettings }, null, 2));
    await rename(tmp, this.file);
  }
}

/** A free id for a new style named `name`. */
export function newStyleId(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'style';
  let id = base.length >= 2 ? base : `${base}-style`;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}
