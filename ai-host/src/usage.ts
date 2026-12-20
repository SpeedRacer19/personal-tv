// Token budget for the LLM. Some people pay per token or have a monthly
// allowance, so the writer can be held to a daily and/or monthly token limit
// and a cap on each reply's length. Once a limit is reached, LLM calls are
// skipped until the day (or month) rolls over in the station's time zone, and
// the callers fall back as they already do when no LLM is set: clips use the
// built-in templates, the programmer uses its built-in rules.
//
// Limits start from env (LLM_DAILY_TOKEN_LIMIT, LLM_MONTHLY_TOKEN_LIMIT,
// LLM_MAX_OUTPUT_TOKENS) and can be changed on the System page; once saved
// there, the page's values win. Usage and saved limits live in
// llm-usage.json beside the clips state, outside the folders Tunarr scans.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type LlmPurpose = 'clips' | 'programmer' | 'intros';
export const PURPOSES: LlmPurpose[] = ['clips', 'programmer', 'intros'];

export type TokenLimits = {
  /** Most tokens (input + output) per day. 0 = no limit. */
  dailyTokens: number;
  /** Most tokens per calendar month. 0 = no limit. */
  monthlyTokens: number;
  /** Longest reply the model may write, in tokens. 0 = the provider's default. */
  maxOutputTokens: number;
};

type Tally = { input: number; output: number; calls: number; skipped: number };
type DayUsage = Tally & { by: Partial<Record<LlmPurpose, Tally>> };

type Saved = { limits?: Partial<TokenLimits>; days?: Record<string, DayUsage> };

const KEEP_DAYS = 400;

/** Reply length assumed when checking the budget and no reply cap is set. */
export const ASSUMED_REPLY_TOKENS = 800;

export function emptyTally(): Tally {
  return { input: 0, output: 0, calls: 0, skipped: 0 };
}

/** Rough token count for text we are about to send: ~4 characters a token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function cleanLimits(raw: Partial<Record<keyof TokenLimits, unknown>>, base: TokenLimits): TokenLimits {
  const n = (v: unknown, fallback: number) => {
    if (v === undefined || v === null || v === '') return fallback;
    const x = Math.floor(Number(v));
    return Number.isFinite(x) && x >= 0 ? x : fallback;
  };
  return {
    dailyTokens: n(raw.dailyTokens, base.dailyTokens),
    monthlyTokens: n(raw.monthlyTokens, base.monthlyTokens),
    maxOutputTokens: n(raw.maxOutputTokens, base.maxOutputTokens),
  };
}

export class TokenBudget {
  private saved: Saved = {};
  private savedLimits: TokenLimits | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private file: string | null,
    private envLimits: TokenLimits,
    private timezone = 'UTC',
    private now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    if (!this.file) return;
    try {
      this.saved = JSON.parse(await readFile(this.file, 'utf8')) ?? {};
    } catch {
      this.saved = {};
    }
    this.savedLimits = this.saved.limits ? cleanLimits(this.saved.limits, this.envLimits) : null;
  }

  limits(): TokenLimits {
    return this.savedLimits ?? this.envLimits;
  }

  /** True when the limits come from the System page rather than env. */
  get fromPage(): boolean {
    return this.savedLimits !== null;
  }

  async setLimits(raw: Partial<Record<keyof TokenLimits, unknown>>): Promise<TokenLimits> {
    this.savedLimits = cleanLimits(raw, this.limits());
    this.saved.limits = this.savedLimits;
    await this.save();
    return this.savedLimits;
  }

  /** Forget the page's limits and go back to the env values. */
  async resetLimits(): Promise<TokenLimits> {
    this.savedLimits = null;
    delete this.saved.limits;
    await this.save();
    return this.envLimits;
  }

  dayKey(t = this.now()): string {
    // en-CA formats as YYYY-MM-DD.
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: this.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
    } catch {
      return new Date(t).toISOString().slice(0, 10);
    }
  }

  private day(key = this.dayKey()): DayUsage {
    const days = (this.saved.days ??= {});
    return (days[key] ??= { ...emptyTally(), by: {} });
  }

  usedToday(): number {
    const d = this.saved.days?.[this.dayKey()];
    return d ? d.input + d.output : 0;
  }

  usedThisMonth(): number {
    const month = this.dayKey().slice(0, 7);
    let sum = 0;
    for (const [k, d] of Object.entries(this.saved.days ?? {})) if (k.startsWith(month)) sum += d.input + d.output;
    return sum;
  }

  /**
   * Why a call of about `estimate` tokens must not run now, or null if it may.
   * The estimate covers the prompt plus the reply we allow, so one long
   * programmer prompt can't jump far past the limit.
   */
  blockReason(estimate: number): string | null {
    const l = this.limits();
    if (l.dailyTokens > 0 && this.usedToday() + estimate > l.dailyTokens) {
      return `daily token limit reached (${this.usedToday().toLocaleString('en-US')} of ${l.dailyTokens.toLocaleString('en-US')} used)`;
    }
    if (l.monthlyTokens > 0 && this.usedThisMonth() + estimate > l.monthlyTokens) {
      return `monthly token limit reached (${this.usedThisMonth().toLocaleString('en-US')} of ${l.monthlyTokens.toLocaleString('en-US')} used)`;
    }
    return null;
  }

  record(purpose: LlmPurpose, input: number, output: number): void {
    const d = this.day();
    const t = (d.by[purpose] ??= emptyTally());
    for (const x of [d, t]) {
      x.input += input;
      x.output += output;
      x.calls += 1;
    }
    void this.save();
  }

  recordSkip(purpose: LlmPurpose): void {
    const d = this.day();
    d.skipped += 1;
    (d.by[purpose] ??= emptyTally()).skipped += 1;
    void this.save();
  }

  /** Numbers for the System page and /status. */
  summary() {
    const l = this.limits();
    const today = this.saved.days?.[this.dayKey()] ?? { ...emptyTally(), by: {} };
    const month = this.dayKey().slice(0, 7);
    const monthBy: Record<string, Tally> = {};
    const monthTotal = emptyTally();
    for (const [k, d] of Object.entries(this.saved.days ?? {})) {
      if (!k.startsWith(month)) continue;
      for (const key of Object.keys(monthTotal) as (keyof Tally)[]) monthTotal[key] += d[key];
      for (const [p, t] of Object.entries(d.by)) {
        const m = (monthBy[p] ??= emptyTally());
        for (const key of Object.keys(m) as (keyof Tally)[]) m[key] += t![key];
      }
    }
    return {
      limits: l,
      envLimits: this.envLimits,
      fromPage: this.fromPage,
      day: this.dayKey(),
      timezone: this.timezone,
      today: { ...today, total: today.input + today.output },
      month: { ...monthTotal, total: monthTotal.input + monthTotal.output, by: monthBy },
      // Paused when even a short call would no longer fit.
      blocked: this.blockReason(l.maxOutputTokens || ASSUMED_REPLY_TOKENS),
    };
  }

  private save(): Promise<void> {
    if (!this.file) return Promise.resolve();
    const file = this.file;
    // Drop days older than about a year so the file stays small.
    const days = this.saved.days ?? {};
    const keys = Object.keys(days).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete days[k];
    const body = JSON.stringify(this.saved, null, 2);
    this.writing = this.writing.then(async () => {
      try {
        await mkdir(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        await writeFile(tmp, body);
        await rename(tmp, file);
      } catch (err) {
        console.warn(`[llm] could not save token usage: ${(err as Error).message}`);
      }
    });
    return this.writing;
  }
}
