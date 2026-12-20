// Channel logos: makes a logo for each Tunarr channel (art.ts) and sets it as
// the channel's icon, which Tunarr hands to Plex/Jellyfin in the guide.
//
// - A channel with no icon of its own gets one automatically ("auto").
// - A channel with an icon someone uploaded in Tunarr is left alone ("off")
//   until a logo is applied to it from the Logos page.
// - Auto logos follow changes: a new name, a theme picked on the page, or, on
//   a holiday channel, the next holiday (a tree now, a heart in February).
// - Changing a channel's icon in Tunarr by hand switches it back to "off".
//
// Settings live in logos.json in the clips folder.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { TunarrClient, TunarrChannel } from '../tunarr.js';
import type { Programmer } from '../programmer/index.js';
import { holidayAt } from '../holidays.js';
import { ruleBreak } from '../programmer/catalog.js';
import {
  GLYPHS,
  HOLIDAY_FALLBACK,
  HOLIDAY_THEMES,
  THEMES,
  guessTheme,
  logoSvg,
  svgToPng,
  themeById,
  type Theme,
} from './art.js';

/** Bump when the artwork changes so auto logos are redrawn. */
export const ART_VERSION = 1;

const EntrySchema = z.object({
  mode: z.enum(['auto', 'off']).optional(),
  /** A theme id from art.ts; empty = pick from the name/mood. */
  theme: z.string().max(40).optional(),
  /** Text on the logo instead of the channel name. */
  label: z.string().max(40).optional(),
  pushed: z.object({ key: z.string(), url: z.string(), at: z.number() }).optional(),
});
type Entry = z.infer<typeof EntrySchema>;

const FileSchema = z.object({
  publicUrl: z.string().optional(),
  channels: z.record(z.string(), EntrySchema).default({}),
});

export type LogoChannel = {
  id: string;
  name: string;
  number: number;
  icon: string;
  mode: 'auto' | 'off';
  theme: string;
  themeLabel: string;
  pickedTheme: string;
  label: string;
  ours: boolean;
  current: boolean;
  pushedAt: number | null;
  holiday: string | null;
};

function iconPath(ch: TunarrChannel): string {
  const icon = ch.icon as { path?: string } | undefined;
  const p = (icon?.path ?? '').trim();
  return /\/images\/tunarr\.png$/.test(p) ? '' : p;
}

export class LogoService {
  private data: z.infer<typeof FileSchema> = { channels: {} };
  readonly file: string;
  readonly dir: string;
  lastError: string | null = null;
  lastRunAt: number | null = null;

  constructor(
    clipsDir: string,
    private tunarr: TunarrClient,
    private programmer: Programmer | null,
    private envPublicUrl = '',
    private tunarrUrl = '',
  ) {
    this.file = path.join(clipsDir, 'logos.json');
    this.dir = path.join(clipsDir, 'logos');
  }

  async load(): Promise<void> {
    try {
      this.data = FileSchema.parse(JSON.parse(await readFile(this.file, 'utf8')));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[logos] ${this.file} unreadable, starting fresh: ${(err as Error).message}`);
    }
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2));
    await rename(tmp, this.file);
  }

  /**
   * The Tunarr address TVs and Plex can open. Set on the page, else
   * TUNARR_PUBLIC_URL, else TUNARR_URL when it is a plain IP address.
   */
  publicUrl(): string {
    const set = (this.data.publicUrl ?? '').trim() || this.envPublicUrl.trim();
    if (set) return set.replace(/\/+$/, '');
    try {
      const u = new URL(this.tunarrUrl);
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname)) return u.origin;
    } catch {}
    return '';
  }

  async setPublicUrl(url: string): Promise<void> {
    const v = url.trim().replace(/\/+$/, '');
    if (v && !/^https?:\/\/[^\s/]+$/.test(v)) throw new Error('Use an address like http://192.168.1.10:8000');
    this.data.publicUrl = v;
    await this.save();
  }

  /** The holiday a holiday channel plays now, if it is one. */
  private holidayId(channelId: string): string | null {
    const prog = this.programmer;
    if (!prog) return null;
    const plan = prog.plans.plan(channelId);
    if (!plan.holiday) return null;
    const now = Date.now();
    const cat = prog.peekCatalog().catalog;
    if (cat) {
      const info = prog.holidayFor(plan, cat.films.filter((f) => !ruleBreak(f, plan)), now).info;
      return info.id ?? '';
    }
    return holidayAt(prog.holidays.all(), now, { gaps: plan.holidayGaps }).current?.holiday.id ?? '';
  }

  /** The theme a channel's logo uses now. */
  themeFor(ch: TunarrChannel, e: Entry = this.entry(ch.id)): { theme: Theme; holiday: string | null } {
    const holiday = this.holidayId(ch.id);
    if (e.theme) {
      const t = themeById(e.theme);
      if (t) return { theme: t, holiday };
    }
    if (holiday !== null) return { theme: (holiday && HOLIDAY_THEMES[holiday]) || HOLIDAY_FALLBACK, holiday };
    const mood = this.programmer?.plans.plan(ch.id).mood ?? '';
    const guess = guessTheme(ch.name, mood);
    // A channel called "Holiday" that the programmer doesn't run as one still
    // gets the season's look.
    if (guess === HOLIDAY_FALLBACK && this.programmer) {
      const id = holidayAt(this.programmer.holidays.all(), Date.now()).current?.holiday.id;
      if (id && HOLIDAY_THEMES[id]) return { theme: HOLIDAY_THEMES[id], holiday };
    }
    return { theme: guess, holiday };
  }

  private entry(id: string): Entry {
    return this.data.channels[id] ?? {};
  }

  private modeOf(ch: TunarrChannel, e: Entry): 'auto' | 'off' {
    if (e.mode) return e.mode;
    return iconPath(ch) ? 'off' : 'auto';
  }

  private keyFor(ch: TunarrChannel, theme: Theme, e: Entry): string {
    return `${ART_VERSION}|${theme.id}|${theme.glyph}|${(e.label || ch.name).trim()}`;
  }

  render(ch: { name: string }, theme: Theme, label?: string, size = 512): Buffer {
    return svgToPng(logoSvg({ name: ch.name, theme, label }), size);
  }

  private known = new Map<string, TunarrChannel>();

  /** A channel by id, from the last list Tunarr gave us (or a fresh one). */
  async channel(id: string): Promise<TunarrChannel | undefined> {
    if (!this.known.has(id)) for (const c of await this.tunarr.channels()) this.known.set(c.id, c);
    return this.known.get(id);
  }

  /** PNG of a channel's logo with optional unsaved choices, for the page. */
  async preview(id: string, opts: { theme?: string; label?: string }, size = 256): Promise<Buffer> {
    const ch = await this.channel(id);
    if (!ch) throw new Error('No such channel in Tunarr');
    const e = { ...this.entry(id), theme: opts.theme ?? this.entry(id).theme, label: opts.label ?? this.entry(id).label };
    return this.render(ch, this.themeFor(ch, e).theme, e.label, size);
  }

  async list(): Promise<{ publicUrl: string; publicUrlSet: boolean; channels: LogoChannel[] }> {
    const channels = await this.tunarr.channels();
    for (const c of channels) this.known.set(c.id, c);
    return {
      publicUrl: this.publicUrl(),
      publicUrlSet: Boolean((this.data.publicUrl ?? '').trim() || this.envPublicUrl.trim()),
      channels: channels.map((ch) => {
        const e = this.entry(ch.id);
        const { theme, holiday } = this.themeFor(ch, e);
        const icon = iconPath(ch);
        const ours = Boolean(e.pushed && icon && icon === e.pushed.url);
        return {
          id: ch.id,
          name: ch.name,
          number: ch.number,
          icon,
          mode: this.modeOf(ch, e),
          theme: theme.id,
          themeLabel: theme.label,
          pickedTheme: e.theme ?? '',
          label: e.label ?? '',
          ours,
          current: ours && e.pushed!.key === this.keyFor(ch, theme, e),
          pushedAt: e.pushed?.at ?? null,
          holiday,
        };
      }),
    };
  }

  async update(id: string, body: unknown): Promise<void> {
    const patch = EntrySchema.pick({ mode: true, theme: true, label: true }).parse(body);
    if (patch.theme && !themeById(patch.theme)) throw new Error(`Unknown theme "${patch.theme}"`);
    this.data.channels[id] = { ...this.entry(id), ...patch };
    await this.save();
  }

  /** Draws the channel's logo, uploads it to Tunarr and sets it as the icon. */
  async apply(id: string): Promise<{ url: string }> {
    const ch = (await this.tunarr.channels()).find((c) => c.id === id);
    if (!ch) throw new Error('No such channel in Tunarr');
    const e = this.entry(id);
    const { theme } = this.themeFor(ch, e);
    const png = this.render(ch, theme, e.label);
    await mkdir(this.dir, { recursive: true });
    await writeFile(path.join(this.dir, `${ch.number}-${slug(ch.name)}.png`), png);
    let url = await this.tunarr.uploadImage(`logo-${ch.number}-${slug(ch.name)}-${Date.now().toString(36)}.png`, png);
    const pub = this.publicUrl();
    if (pub) url = pub + new URL(url).pathname;
    await this.tunarr.setChannelIcon(id, url);
    this.data.channels[id] = { ...e, mode: 'auto', pushed: { key: this.keyFor(ch, theme, e), url, at: Date.now() } };
    await this.save();
    console.log(`[logos] channel ${ch.number} "${ch.name}" → ${theme.label} logo`);
    return { url };
  }

  /**
   * Gives every "auto" channel its logo and redraws ones that are out of date
   * (renamed, new theme, next holiday). Run on a timer and from the page.
   */
  async tick(): Promise<{ applied: string[]; errors: string[] }> {
    const applied: string[] = [];
    const errors: string[] = [];
    if (!this.publicUrl()) {
      this.lastError = 'Set the Tunarr address your TVs use on the Logos page first.';
      return { applied, errors: [this.lastError] };
    }
    let channels: TunarrChannel[];
    try {
      channels = await this.tunarr.channels();
    } catch (err) {
      this.lastError = (err as Error).message;
      return { applied, errors: [this.lastError] };
    }
    for (const ch of channels) {
      const e = this.entry(ch.id);
      if (this.modeOf(ch, e) !== 'auto') continue;
      const icon = iconPath(ch);
      if (e.pushed && icon && icon !== e.pushed.url) {
        // Someone set a different icon in Tunarr: theirs wins.
        this.data.channels[ch.id] = { ...e, mode: 'off' };
        await this.save();
        continue;
      }
      const { theme } = this.themeFor(ch, e);
      if (icon && e.pushed?.key === this.keyFor(ch, theme, e)) continue;
      try {
        await this.apply(ch.id);
        applied.push(ch.name);
      } catch (err) {
        errors.push(`${ch.name}: ${(err as Error).message}`);
      }
    }
    this.lastRunAt = Date.now();
    this.lastError = errors[0] ?? null;
    return { applied, errors };
  }
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'channel';
}

/** Theme choices for the page's picker. */
export function themeChoices() {
  const seen = new Set<string>();
  return [...THEMES, ...Object.values(HOLIDAY_THEMES), HOLIDAY_FALLBACK]
    .filter((t) => !seen.has(t.id) && seen.add(t.id))
    .map((t) => ({ id: t.id, label: t.label, glyph: t.glyph in GLYPHS ? t.glyph : 'tv' }));
}
