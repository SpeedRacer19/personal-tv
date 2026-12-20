// Chooses which upcoming programmes get a promo. Promos name a real air time,
// so they only cover programmes far enough ahead that a promo aired any time
// before then is still true, and the store deletes them once the show starts.

import type { PromoSubject } from './scripts.js';
import type { GuideChannel } from './tunarr.js';

export type PromoCandidate = PromoSubject & { key: string; start: number; programId?: string };

const MIN_PROGRAM_MS = 15 * 60_000;

export function promoCandidates(
  channels: GuideChannel[],
  opts: { now: number; minLeadMs: number; maxLeadMs: number; timeZone: string; locale: string; onlyChannels?: number[] },
): PromoCandidate[] {
  const perChannel: PromoCandidate[][] = [];
  for (const ch of channels) {
    if (opts.onlyChannels?.length && !opts.onlyChannels.includes(ch.number)) continue;
    const seen = new Set<string>();
    const list: PromoCandidate[] = [];
    for (const p of ch.programs) {
      if (p.type !== 'content') continue;
      const kind = p.program?.type;
      if (kind !== 'movie' && kind !== 'episode') continue;
      if (p.stop - p.start < MIN_PROGRAM_MS) continue;
      const lead = p.start - opts.now;
      if (lead < opts.minLeadMs || lead > opts.maxLeadMs) continue;
      const title = (kind === 'episode' ? p.program?.show?.title : undefined) || p.program?.title || p.title;
      if (!title || seen.has(title)) continue;
      seen.add(title);
      list.push({
        key: `${ch.id}|${p.start}|${title}`,
        start: p.start,
        title,
        when: describeAirTime(p.start, opts.now, opts.timeZone, opts.locale),
        channelName: ch.name,
        channelNumber: ch.number,
        summary: kind === 'movie' ? p.program?.summary ?? undefined : undefined,
        year: kind === 'movie' && p.program?.year ? p.program.year : undefined,
        programId: p.id,
      });
    }
    if (list.length) perChannel.push(list.sort((a, b) => a.start - b.start));
  }
  // Round-robin across channels so one busy channel doesn't take every promo.
  const out: PromoCandidate[] = [];
  for (let i = 0; perChannel.some((l) => i < l.length); i++) {
    for (const l of perChannel) if (l[i]) out.push(l[i]!);
  }
  return out;
}

/** "Tonight at 8:00 PM", "Today at 2:30 PM", "Tomorrow at 9:00 AM", "Saturday at 7:00 PM". */
export function describeAirTime(at: number, now: number, timeZone: string, locale = 'en-US'): string {
  const dayKey = (t: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(at);
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(at));
  const days = Math.round((Date.parse(dayKey(at)) - Date.parse(dayKey(now))) / 86_400_000);
  if (days === 0) return `${hour >= 17 ? 'Tonight' : 'Today'} at ${time}`;
  if (days === 1) return `Tomorrow at ${time}`;
  const weekday = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long' }).format(at);
  return `${weekday} at ${time}`;
}
