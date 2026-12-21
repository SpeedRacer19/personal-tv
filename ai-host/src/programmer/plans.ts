// Per-channel programming plans (the mood and rules for each Tunarr channel)
// plus what the programmer remembers between runs. Both live in one JSON file
// beside the clips state, edited from the web page on the status port.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { MarathonSchema, type Marathon } from './marathons.js';

export const ORDERS = ['flow', 'release', 'title', 'random'] as const;
export const REFRESHES = ['daily', 'weekly', 'manual'] as const;
export const CONTENTS = ['movies', 'shows', 'both'] as const;
export const PAD_MINUTES = [0, 5, 10, 15, 30, 60] as const;

const list = z.array(z.string().trim().min(1)).default([]);
const optNum = z.number().int().nullable().default(null);

export const PlanSchema = z.object({
  enabled: z.boolean().default(false),
  /** Free text, e.g. "cozy Sunday: warm comedies, nothing grim". */
  mood: z.string().max(1000).default(''),
  /** What the channel airs. TV shows air in episode order, a block at a time. */
  content: z.enum(CONTENTS).default('movies'),
  /** Roughly how long one sitting of a show runs, e.g. 60 = two half-hour sitcom episodes. */
  blockMinutes: z.number().int().min(10).max(480).default(60),
  order: z.enum(ORDERS).default('flow'),
  refresh: z.enum(REFRESHES).default('daily'),
  /** Local hour the daily/weekly rebuild runs. */
  refreshHour: z.number().int().min(0).max(23).default(4),
  /** Weekly rebuild day, 0 = Sunday. */
  refreshDay: z.number().int().min(0).max(6).default(0),
  /** Hours of programming per build. null = refresh period plus a day. */
  lineupHours: z.number().min(2).max(24 * 30).nullable().default(null),
  /** Movies start on these clock boundaries; the gap is a break Tunarr fills with filler. 0 = back to back. */
  padMinutes: z.number().int().refine((n) => (PAD_MINUTES as readonly number[]).includes(n)).default(30),
  /** Decades and genres named in the mood ("80s comedy") are rules, not just hints. */
  moodRules: z.boolean().default(true),
  /**
   * Holiday channel: plays whatever holiday is current from the holiday list,
   * moving straight on to the next one when it ends.
   */
  holiday: z.boolean().default(false),
  /** Holiday channel resting between holidays: holidays only in their lead-in windows, the mood above otherwise. */
  holidayGaps: z.boolean().default(false),
  /** A holiday with fewer matching titles than this is skipped (the next one plays instead). */
  holidayMinTitles: z.number().int().min(1).max(50).default(3),
  /** The AI host introduces each feature in the break just before it. */
  intros: z.boolean().default(true),
  /** An "Up next" lower-third airs as each feature ends, naming the next one and its time. */
  upNext: z.boolean().default(true),
  // ---- hard rules: a title failing any of these never airs ----
  /** Highest content rating allowed, e.g. "PG-13". Empty = no limit. */
  maxRating: z.string().default(''),
  /** With a rating limit, also allow titles with no rating. */
  allowUnrated: z.boolean().default(false),
  /** At least one of these genres. Empty = any. */
  includeGenres: list,
  excludeGenres: list,
  /** At least one of these Plex/Jellyfin labels or collections (e.g. from Kometa). Empty = any. */
  requireTags: list,
  excludeTags: list,
  /** Tunarr library ids. Empty = every movie library. */
  libraries: list,
  yearFrom: optNum,
  yearTo: optNum,
  minMinutes: optNum,
  maxMinutes: optNum,
  /** Try not to repeat a title aired on this channel within this many days. */
  cooldownDays: z.number().int().min(0).max(365).default(7),
});

export type Plan = z.infer<typeof PlanSchema>;

export type PlannedItem = {
  programId: string;
  kind?: 'movie' | 'episode' | 'intro' | 'upnext';
  showId?: string;
  title: string;
  year: number | null;
  rating: string | null;
  start: number;
  minutes: number;
  why?: string;
  /** Marathon features: which marathon, and which part. */
  marathon?: { id: string; name: string; part: number; of: number };
};

export type ChannelState = {
  lastRunAt?: number;
  /** Holiday channels: the holiday id the last build played ('' = the mood). */
  holiday?: string;
  lastError?: string;
  /** programId -> planned air time (epoch ms) of its latest booking. */
  history: Record<string, number>;
  /** Per show: the last episode known to have aired, and this build's bookings. */
  shows?: Record<string, { resumeAfter?: string; booked: { e: string; at: number }[] }>;
  /** Marathons in the written lineup: scheduled rebuilds wait until they end. */
  holds?: [number, number][];
  lastLineup?: { builtAt: number; method: string; theme?: string; items: PlannedItem[]; note?: string };
};

type FileShape = { plans: Record<string, Plan>; state: Record<string, ChannelState>; marathons: Marathon[] };

export class PlanStore {
  private data: FileShape = { plans: {}, state: {}, marathons: [] };
  constructor(readonly file: string) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as Partial<FileShape>;
      const plans: Record<string, Plan> = {};
      for (const [id, p] of Object.entries(raw.plans ?? {})) {
        const parsed = PlanSchema.safeParse(p);
        if (parsed.success) plans[id] = parsed.data;
        else console.warn(`[programmer] ignoring bad plan for channel ${id}: ${parsed.error.message}`);
      }
      const marathons: Marathon[] = [];
      for (const m of raw.marathons ?? []) {
        const parsed = MarathonSchema.safeParse(m);
        if (parsed.success) marathons.push(parsed.data);
        else console.warn(`[programmer] ignoring bad marathon: ${parsed.error.message}`);
      }
      this.data = { plans, state: raw.state ?? {}, marathons };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[programmer] could not read ${this.file}: ${(err as Error).message}`);
    }
  }

  async save(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2));
    await rename(tmp, this.file);
  }

  plan(channelId: string): Plan {
    return this.data.plans[channelId] ?? PlanSchema.parse({});
  }

  hasPlan(channelId: string): boolean {
    return channelId in this.data.plans;
  }

  plans(): Record<string, Plan> {
    return this.data.plans;
  }

  async setPlan(channelId: string, input: unknown): Promise<Plan> {
    const plan = PlanSchema.parse(input);
    this.data.plans[channelId] = plan;
    await this.save();
    return plan;
  }

  marathons(): Marathon[] {
    return this.data.marathons;
  }

  async setMarathon(input: unknown): Promise<Marathon> {
    const m = MarathonSchema.parse(input);
    const i = this.data.marathons.findIndex((x) => x.id === m.id);
    if (i >= 0) this.data.marathons[i] = m;
    else this.data.marathons.push(m);
    await this.save();
    return m;
  }

  async removeMarathon(id: string): Promise<boolean> {
    const before = this.data.marathons.length;
    this.data.marathons = this.data.marathons.filter((m) => m.id !== id);
    if (this.data.marathons.length === before) return false;
    await this.save();
    return true;
  }

  state(channelId: string): ChannelState {
    return (this.data.state[channelId] ??= { history: {} });
  }
}
