// LLM-guided picking: the heuristic narrows the library to a candidate pool
// that already passes every hard rule, then the model chooses and orders the
// night like a programmer would. Anything it returns is checked against the
// pool, so it can never schedule a title the rules exclude.

import { z } from 'zod';
import type { Llm } from '../llm.js';
import type { Film } from './catalog.js';

const ReplySchema = z.object({
  theme: z.string().optional(),
  picks: z.array(z.object({ n: z.coerce.number().int(), why: z.string().optional() })).min(1),
});

export type AiPick = { film: Film; why?: string };

export type PoolOpts = { timeoutMs?: number; maxCopies?: (f: Film) => number; blockSize?: (f: Film) => number };

export function buildPrompt(channelName: string, mood: string, pool: Film[], targetCount: number, opts: PoolOpts = {}) {
  const system = [
    'You are the programming director of a small personal TV channel.',
    'You choose films from the list you are given and put them in an order that flows:',
    'each film should lead naturally into the next (tone, energy, era, genre), with a gentle arc',
    'rather than random jumps. Never pick anything that is not in the list. Never repeat a film.',
    'Entries marked [TV] are shows: picking one airs its next episodes in order as a block, and a show',
    'may be picked more than once (up to the times shown) to come back later, like a daily slot.',
    'Answer with ONE JSON object only, no markdown fences, no commentary.',
  ].join('\n');
  const lines = pool.map((f, i) => {
    const show = f.kind === 'show';
    const block = show ? (opts.blockSize?.(f) ?? 1) : 1;
    const copies = show ? (opts.maxCopies?.(f) ?? 1) : 1;
    const bits = [
      `${i + 1}. ${show ? '[TV] ' : ''}${f.title}${f.year ? ` (${f.year})` : ''}`,
      f.rating ?? 'NR',
      show
        ? `${block} episode${block > 1 ? 's' : ''} of ${Math.round(f.durationMs / 60_000)}m per block${copies > 1 ? `, up to ${copies} blocks` : ''}`
        : `${Math.round(f.durationMs / 60_000)}m`,
      f.genres.slice(0, 4).join('/'),
      f.tags.length ? `labels: ${f.tags.slice(0, 5).join(', ')}` : '',
      f.summary ? f.summary.replace(/\s+/g, ' ').slice(0, 140) : '',
    ].filter(Boolean);
    return bits.join(' | ');
  });
  const prompt = [
    `Channel: ${channelName}`,
    `Mood: ${mood || '(none given: make it a pleasant, varied mix)'}`,
    `Pick about ${targetCount} entries and order them to air back to back.`,
    'Return {"theme": "<a few words naming the run>", "picks": [{"n": <list number>, "why": "<under 12 words>"}, ...]}',
    '',
    'Films:',
    ...lines,
  ].join('\n');
  return { system, prompt };
}

export function parseReply(
  text: string | null,
  pool: Film[],
  maxCopies: (f: Film) => number = () => 1,
): { theme?: string; picks: AiPick[] } | null {
  if (!text) return null;
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = ReplySchema.safeParse(raw);
  if (!parsed.success) return null;
  const seen = new Map<number, number>();
  const picks: AiPick[] = [];
  for (const p of parsed.data.picks) {
    const film = pool[p.n - 1];
    if (!film || (seen.get(p.n) ?? 0) >= maxCopies(film)) continue;
    seen.set(p.n, (seen.get(p.n) ?? 0) + 1);
    picks.push({ film, why: p.why?.slice(0, 120) });
  }
  return picks.length ? { theme: parsed.data.theme?.slice(0, 80), picks } : null;
}

export async function aiPick(llm: Llm, channelName: string, mood: string, pool: Film[], targetCount: number, opts: PoolOpts = {}) {
  const { system, prompt } = buildPrompt(channelName, mood, pool, targetCount, opts);
  return parseReply(await llm.write(system, prompt, { timeoutMs: opts.timeoutMs, purpose: 'programmer' }), pool, opts.maxCopies);
}
