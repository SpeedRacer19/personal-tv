// Channel logo artwork: one SVG per channel in the station's look (a
// picture-show marquee tile: theme colours, a ring of bulbs, a big glyph and
// the channel name), rendered to PNG with resvg. Glyphs are drawn here on a
// 100x100 grid; "ACC" in a glyph is replaced by the theme's dark colour.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

export const FONT_FILE = fileURLToPath(new URL('./fonts/BebasNeue-Regular.ttf', import.meta.url));

export type Theme = {
  id: string;
  label: string;
  /** Gradient from (top left) and to (bottom right), and the glyph detail colour. */
  from: string;
  to: string;
  dark: string;
  glyph: string;
};

export const GLYPHS: Record<string, string> = {
  tv: `<path d="M34 14l16 14 16-14" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="6" y="28" width="88" height="62" rx="12" fill="#fff"/>
    <rect x="15" y="37" width="60" height="44" rx="7" fill="ACC"/>
    <circle cx="84" cy="46" r="4.5" fill="ACC"/><circle cx="84" cy="60" r="4.5" fill="ACC"/>`,
  reel: `<circle cx="50" cy="50" r="44" fill="#fff"/>
    <circle cx="50" cy="50" r="7" fill="ACC"/>
    <circle cx="50" cy="24" r="11" fill="ACC"/><circle cx="50" cy="76" r="11" fill="ACC"/>
    <circle cx="24" cy="50" r="11" fill="ACC"/><circle cx="76" cy="50" r="11" fill="ACC"/>
    <circle cx="31.6" cy="31.6" r="5" fill="ACC"/><circle cx="68.4" cy="31.6" r="5" fill="ACC"/>
    <circle cx="31.6" cy="68.4" r="5" fill="ACC"/><circle cx="68.4" cy="68.4" r="5" fill="ACC"/>`,
  clapper: `<path d="M8 40h84v46a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6z" fill="#fff"/>
    <path d="M7 30l80-22 4 14-80 22z" fill="#fff"/>
    <path d="M22 26l14 12M42 20l14 12M62 15l14 12" stroke="ACC" stroke-width="7"/>
    <path d="M8 52h84" stroke="ACC" stroke-width="4"/>`,
  blast: `<path d="M50 2l9 24 22-14-6 25 24 4-20 15 16 19-25-2 2 25-19-16-13 22-6-24-22 12 9-23L1 63l20-14L4 33l25 0-4-25 20 15z" fill="#fff"/>
    <path d="M55 22L36 54h14l-6 26 21-35H51z" fill="ACC"/>`,
  heart: `<path d="M50 90C20 68 4 52 4 32 4 17 15 8 28 8c10 0 17 6 22 14C55 14 62 8 72 8c13 0 24 9 24 24 0 20-16 36-46 58z" fill="#fff"/>
    <path d="M24 26c4-6 10-8 15-6" fill="none" stroke="ACC" stroke-width="5" stroke-linecap="round" opacity=".55"/>`,
  rainbow: `<path d="M6 78a44 44 0 0 1 88 0" fill="none" stroke="#ff6b6b" stroke-width="10"/>
    <path d="M17 78a33 33 0 0 1 66 0" fill="none" stroke="#ffd93d" stroke-width="10"/>
    <path d="M28 78a22 22 0 0 1 44 0" fill="none" stroke="#6bcB77" stroke-width="10"/>
    <path d="M39 78a11 11 0 0 1 22 0" fill="none" stroke="#4d96ff" stroke-width="10"/>
    <circle cx="16" cy="84" r="11" fill="#fff"/><circle cx="28" cy="88" r="9" fill="#fff"/><circle cx="6" cy="90" r="6" fill="#fff"/>
    <circle cx="84" cy="84" r="11" fill="#fff"/><circle cx="72" cy="88" r="9" fill="#fff"/><circle cx="94" cy="90" r="6" fill="#fff"/>`,
  tree: `<path d="M50 4l6 12h-12z" fill="#ffd93d"/>
    <path d="M50 12L22 46h12L14 70h14L6 92h88L72 70h14L66 46h12z" fill="#fff"/>
    <rect x="43" y="90" width="14" height="10" fill="#fff"/>
    <circle cx="40" cy="40" r="4" fill="ACC"/><circle cx="58" cy="56" r="4" fill="ACC"/><circle cx="34" cy="74" r="4" fill="ACC"/>
    <circle cx="66" cy="80" r="4" fill="ACC"/><circle cx="48" cy="66" r="3" fill="ACC"/>`,
  pumpkin: `<path d="M48 18c0-8 4-13 10-14l3 5c-5 2-6 5-6 10z" fill="#fff"/>
    <ellipse cx="50" cy="58" rx="46" ry="38" fill="#fff"/>
    <path d="M26 46l12 6-12 6zM74 46l-12 6 12 6z" fill="ACC"/>
    <path d="M24 66c8 12 44 12 52 0l-8 4-6-4-6 5-6-5-6 5-6-5-6 4z" fill="ACC"/>`,
  egg: `<path d="M50 4C28 4 12 40 12 62c0 22 17 34 38 34s38-12 38-34C88 40 72 4 50 4z" fill="#fff"/>
    <path d="M14 52l12-8 12 8 12-8 12 8 12-8 12 8" fill="none" stroke="ACC" stroke-width="5"/>
    <path d="M14 72l12-8 12 8 12-8 12 8 12-8 12 8" fill="none" stroke="ACC" stroke-width="5"/>`,
  firework: `<g stroke="#fff" stroke-width="6" stroke-linecap="round">
    <path d="M50 50V8M50 50V92M50 50H8M50 50h42M50 50L20 20M50 50l30 30M50 50l30-30M50 50L20 80"/></g>
    <circle cx="50" cy="50" r="10" fill="#fff"/>
    <g fill="#ffd93d"><circle cx="50" cy="6" r="5"/><circle cx="94" cy="50" r="5"/><circle cx="50" cy="94" r="5"/><circle cx="6" cy="50" r="5"/></g>`,
  leaf: `<path d="M50 4C76 18 92 40 86 64 80 86 60 94 50 96 40 94 20 86 14 64 8 40 24 18 50 4z" fill="#fff"/>
    <path d="M50 18v82M50 42l-18-12M50 42l18-12M50 62l-24-14M50 62l24-14M50 80l-20-12M50 80l20-12" fill="none" stroke="ACC" stroke-width="4" stroke-linecap="round"/>`,
  clover: `<circle cx="50" cy="28" r="20" fill="#fff"/><circle cx="28" cy="52" r="20" fill="#fff"/><circle cx="72" cy="52" r="20" fill="#fff"/>
    <path d="M50 52c0 20 4 32 14 44" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round"/>`,
  ghost: `<path d="M14 94V44C14 22 30 6 50 6s36 16 36 38v50l-12-10-12 10-12-10-12 10-12-10z" fill="#fff"/>
    <ellipse cx="38" cy="42" rx="7" ry="10" fill="ACC"/><ellipse cx="62" cy="42" rx="7" ry="10" fill="ACC"/>
    <ellipse cx="50" cy="66" rx="8" ry="10" fill="ACC"/>`,
  planet: `<circle cx="50" cy="50" r="30" fill="#fff"/>
    <path d="M30 44c10 4 30 4 40-4" fill="none" stroke="ACC" stroke-width="4" opacity=".5"/>
    <ellipse cx="50" cy="54" rx="48" ry="13" fill="none" stroke="#fff" stroke-width="6" transform="rotate(-18 50 54)"/>
    <path d="M20 50a30 30 0 0 0 60 0" fill="#fff" transform="rotate(-18 50 54)" opacity="0"/>
    <circle cx="14" cy="16" r="3" fill="#fff"/><circle cx="86" cy="86" r="3" fill="#fff"/><circle cx="88" cy="14" r="2" fill="#fff"/>`,
  smile: `<circle cx="50" cy="50" r="44" fill="#fff"/>
    <path d="M30 34q6-8 12 0M58 34q6-8 12 0" fill="none" stroke="ACC" stroke-width="6" stroke-linecap="round"/>
    <path d="M24 52h52c0 16-12 28-26 28S24 68 24 52z" fill="ACC"/>`,
  masks: `<path d="M8 12h50v28c0 18-11 30-25 30S8 58 8 40z" fill="#fff"/>
    <path d="M18 30q5-5 10 0M38 30q5-5 10 0M20 46q13 12 26 0" fill="none" stroke="ACC" stroke-width="5" stroke-linecap="round"/>
    <path d="M44 32h48v28c0 18-11 30-24 30S44 78 44 60z" fill="#fff" stroke="ACC" stroke-width="3"/>
    <path d="M54 52q5-5 10 0M72 52q5-5 10 0M58 76q10-10 20 0" fill="none" stroke="ACC" stroke-width="5" stroke-linecap="round"/>`,
  hat: `<path d="M30 52c0-22 4-36 10-36 4 0 6 6 10 6s6-6 10-6c6 0 10 14 10 36z" fill="#fff"/>
    <path d="M2 50c10 18 30 24 48 24s38-6 48-24c-6 4-14 6-20 6H22c-6 0-14-2-20-6z" fill="#fff"/>
    <path d="M30 50h40" stroke="ACC" stroke-width="5"/>`,
  globe: `<circle cx="50" cy="50" r="44" fill="#fff"/>
    <g fill="none" stroke="ACC" stroke-width="4"><ellipse cx="50" cy="50" rx="18" ry="44"/><path d="M6 50h88M12 28h76M12 72h76M50 6v88"/></g>`,
  note: `<path d="M38 72V16l50-10v54" fill="none" stroke="#fff" stroke-width="8" stroke-linejoin="round"/>
    <ellipse cx="28" cy="74" rx="16" ry="12" fill="#fff"/><ellipse cx="78" cy="64" rx="16" ry="12" fill="#fff"/>`,
  knife: `<path d="M60 8l8 4-16 56H40z" fill="#fff"/><rect x="34" y="66" width="26" height="8" rx="2" fill="#fff"/>
    <rect x="41" y="74" width="12" height="22" rx="4" fill="#fff"/>
    <path d="M66 18c6 10 10 20 6 30" fill="none" stroke="#ff4d4d" stroke-width="4" stroke-linecap="round"/>`,
  magnifier: `<circle cx="40" cy="40" r="30" fill="none" stroke="#fff" stroke-width="10"/>
    <circle cx="40" cy="40" r="22" fill="#fff" opacity=".25"/>
    <path d="M62 62l28 28" stroke="#fff" stroke-width="14" stroke-linecap="round"/>`,
  ball: `<circle cx="50" cy="50" r="44" fill="#fff"/>
    <path d="M50 30l18 13-7 21H39l-7-21z" fill="ACC"/>
    <path d="M50 30V8M68 43l20-8M61 64l12 18M39 64L27 82M32 43l-20-8" stroke="ACC" stroke-width="4"/>`,
  sword: `<path d="M50 4l7 10v54H43V14z" fill="#fff"/><rect x="26" y="66" width="48" height="8" rx="3" fill="#fff"/>
    <rect x="45" y="74" width="10" height="16" fill="#fff"/><circle cx="50" cy="94" r="6" fill="#fff"/>`,
  star: `<path d="M50 4l13 28 30 4-22 21 6 30-27-15-27 15 6-30L7 36l30-4z" fill="#fff"/>`,
  gift: `<rect x="10" y="40" width="80" height="54" rx="4" fill="#fff"/><rect x="4" y="28" width="92" height="16" rx="3" fill="#fff"/>
    <rect x="44" y="28" width="12" height="66" fill="ACC"/>
    <path d="M50 28C40 8 22 10 26 22c2 6 14 6 24 6zM50 28c10-20 28-18 24-6-2 6-14 6-24 6z" fill="none" stroke="#fff" stroke-width="6"/>`,
  dino: `<path d="M18 90V64c-10-4-14-12-12-20 6 4 12 6 18 4 4-14 14-24 30-24h14c8 0 14 6 14 12v8H70v8c8 0 14 6 14 14v6h-8v-4c0-4-4-8-8-8v24h-10V72H32v18z" fill="#fff"/>
    <circle cx="72" cy="34" r="3.5" fill="ACC"/>`,
  rose: `<circle cx="50" cy="34" r="26" fill="#fff"/>
    <path d="M50 22c-10 0-14 8-10 14 4 6 16 6 18-2" fill="none" stroke="ACC" stroke-width="4" stroke-linecap="round"/>
    <path d="M50 60v36" stroke="#fff" stroke-width="6"/><path d="M50 76c-10-8-22-6-26 0 8 6 18 6 26 0z" fill="#fff"/>`,
};

/** The themes a channel can take. Keywords match the channel name, then its mood. */
export const THEMES: (Theme & { keywords: RegExp })[] = [
  { id: 'christmas', label: 'Christmas', from: '#c62828', to: '#1b5e20', dark: '#7f1010', glyph: 'tree', keywords: /christmas|xmas|noel|yule/ },
  { id: 'halloween', label: 'Halloween', from: '#ff7a00', to: '#3b0a45', dark: '#2a0632', glyph: 'pumpkin', keywords: /hallowe?en|spooky|october/ },
  { id: 'horror', label: 'Horror', from: '#8b0000', to: '#120006', dark: '#3a0008', glyph: 'ghost', keywords: /horror|scary|fright|haunt|zombie|monster|slasher|creature/ },
  { id: 'thriller', label: 'Thriller', from: '#37474f', to: '#0b0f12', dark: '#1a2327', glyph: 'knife', keywords: /thrill|suspense|noir|crime|heist|mystery|whodunit|detective/ },
  { id: 'action', label: 'Action', from: '#ff5722', to: '#7a0d00', dark: '#5c1300', glyph: 'blast', keywords: /action|adrenal|explos|blockbuster|fast|chase|stunt/ },
  { id: 'romance', label: 'Romance', from: '#ff4f8b', to: '#6d0f3a', dark: '#7a1240', glyph: 'heart', keywords: /romance|romantic|love|date night|rom-?com|valentine/ },
  { id: 'children', label: 'Kids', from: '#29b6f6', to: '#5e35b1', dark: '#2b1f78', glyph: 'rainbow', keywords: /child|kid|family|cartoon|animat|toon|junior|pixar|disney/ },
  { id: 'comedy', label: 'Comedy', from: '#ffca28', to: '#ef6c00', dark: '#8a3b00', glyph: 'smile', keywords: /comed|funny|laugh|sitcom|humou?r/ },
  { id: 'scifi', label: 'Sci-fi', from: '#3949ab', to: '#05051a', dark: '#141a4f', glyph: 'planet', keywords: /sci-?fi|science|space|star|galax|alien|future|cyber|robot|jaeger|kaiju/ },
  { id: 'dino', label: 'Dinosaurs', from: '#7cb342', to: '#1b3d0a', dark: '#24400f', glyph: 'dino', keywords: /dino|jurassic|prehistor/ },
  { id: 'western', label: 'Western', from: '#c58b4b', to: '#4a2a10', dark: '#4a2a10', glyph: 'hat', keywords: /western|cowboy|frontier|wild west/ },
  { id: 'fantasy', label: 'Fantasy', from: '#8e24aa', to: '#1a0b3b', dark: '#2b0f4f', glyph: 'sword', keywords: /fantasy|magic|wizard|dragon|knight|epic|myth|martial|kung ?fu|samurai/ },
  { id: 'drama', label: 'Drama', from: '#6a1b9a', to: '#1a0026', dark: '#3d0f5a', glyph: 'masks', keywords: /drama|oscar|award|prestige|classic theat/ },
  { id: 'music', label: 'Music', from: '#ec407a', to: '#283593', dark: '#283593', glyph: 'note', keywords: /music|concert|musical|rock|jazz|mtv|karaoke/ },
  { id: 'docs', label: 'Documentary', from: '#26a69a', to: '#0d3b36', dark: '#0d3b36', glyph: 'globe', keywords: /docu|nature|history|world|news|travel|true story/ },
  { id: 'sports', label: 'Sports', from: '#43a047', to: '#0c2e10', dark: '#0c2e10', glyph: 'ball', keywords: /sport|football|soccer|baseball|basketball|hockey|boxing|racing/ },
  { id: 'mystery', label: 'Mystery', from: '#455a64', to: '#101820', dark: '#101820', glyph: 'magnifier', keywords: /sherlock|investigat|clue/ },
  { id: 'movies', label: 'Movies', from: '#e5a00d', to: '#7a2e00', dark: '#5a2400', glyph: 'reel', keywords: /movie|film|cinema|feature|picture|matinee|theat(er|re)|all day/ },
  { id: 'tv', label: 'TV', from: '#1e88e5', to: '#0b1d3a', dark: '#0b1d3a', glyph: 'tv', keywords: /tv|show|series|sitcom|rerun|episode/ },
];

/** Holiday channel themes, by holiday id from holidays.ts. */
export const HOLIDAY_THEMES: Record<string, Theme> = {
  christmas: THEMES.find((t) => t.id === 'christmas')!,
  halloween: THEMES.find((t) => t.id === 'halloween')!,
  'new-year': { id: 'new-year', label: "New Year's", from: '#283593', to: '#000020', dark: '#0b0f3a', glyph: 'firework' },
  valentines: { id: 'valentines', label: "Valentine's", from: '#ff4f8b', to: '#8b0030', dark: '#7a1240', glyph: 'heart' },
  'st-patricks': { id: 'st-patricks', label: "St. Patrick's", from: '#43a047', to: '#0b3d12', dark: '#0b3d12', glyph: 'clover' },
  easter: { id: 'easter', label: 'Easter', from: '#ba68c8', to: '#4fc3f7', dark: '#6a1b9a', glyph: 'egg' },
  'mothers-day': { id: 'mothers-day', label: "Mother's Day", from: '#f06292', to: '#6a1b4d', dark: '#6a1b4d', glyph: 'rose' },
  'fathers-day': { id: 'fathers-day', label: "Father's Day", from: '#1e88e5', to: '#0b2545', dark: '#0b2545', glyph: 'star' },
  'independence-day': { id: 'independence-day', label: 'Fourth of July', from: '#d32f2f', to: '#0d2a6b', dark: '#0d2a6b', glyph: 'firework' },
  'memorial-day': { id: 'memorial-day', label: 'Memorial Day', from: '#d32f2f', to: '#0d2a6b', dark: '#0d2a6b', glyph: 'star' },
  'veterans-day': { id: 'veterans-day', label: 'Veterans Day', from: '#d32f2f', to: '#0d2a6b', dark: '#0d2a6b', glyph: 'star' },
  thanksgiving: { id: 'thanksgiving', label: 'Thanksgiving', from: '#ef6c00', to: '#4e2a0b', dark: '#4e2a0b', glyph: 'leaf' },
  'lunar-new-year': { id: 'lunar-new-year', label: 'Lunar New Year', from: '#e53935', to: '#5d0000', dark: '#5d0000', glyph: 'firework' },
  'orthodox-christmas': THEMES.find((t) => t.id === 'christmas')!,
  'orthodox-easter': { id: 'orthodox-easter', label: 'Easter', from: '#ba68c8', to: '#4fc3f7', dark: '#6a1b9a', glyph: 'egg' },
  hanukkah: { id: 'hanukkah', label: 'Hanukkah', from: '#1e63d6', to: '#0a1f4d', dark: '#0a1f4d', glyph: 'star' },
  passover: { id: 'passover', label: 'Passover', from: '#5c6bc0', to: '#1a1f4d', dark: '#1a1f4d', glyph: 'star' },
  'rosh-hashanah': { id: 'rosh-hashanah', label: 'Rosh Hashanah', from: '#f9a825', to: '#6d3b00', dark: '#6d3b00', glyph: 'star' },
  ramadan: { id: 'ramadan', label: 'Ramadan', from: '#00897b', to: '#06302b', dark: '#06302b', glyph: 'star' },
  'eid-al-fitr': { id: 'eid-al-fitr', label: 'Eid', from: '#00a86b', to: '#063a28', dark: '#063a28', glyph: 'star' },
  'eid-al-adha': { id: 'eid-al-adha', label: 'Eid', from: '#00a86b', to: '#063a28', dark: '#063a28', glyph: 'star' },
  diwali: { id: 'diwali', label: 'Diwali', from: '#ff9800', to: '#5d1a00', dark: '#5d1a00', glyph: 'firework' },
  holi: { id: 'holi', label: 'Holi', from: '#ec407a', to: '#3949ab', dark: '#3949ab', glyph: 'rainbow' },
  'canada-day': { id: 'canada-day', label: 'Canada Day', from: '#e53935', to: '#7f0000', dark: '#7f0000', glyph: 'leaf' },
  'day-of-the-dead': { id: 'day-of-the-dead', label: 'Día de los Muertos', from: '#ff7a00', to: '#4a148c', dark: '#2a0632', glyph: 'pumpkin' },
  'mid-autumn': { id: 'mid-autumn', label: 'Mid-Autumn', from: '#ffb300', to: '#3e1f00', dark: '#3e1f00', glyph: 'planet' },
  songkran: { id: 'songkran', label: 'Songkran', from: '#29b6f6', to: '#0d3b66', dark: '#0d3b66', glyph: 'rainbow' },
  'loy-krathong': { id: 'loy-krathong', label: 'Loy Krathong', from: '#ffca28', to: '#0b1d3a', dark: '#0b1d3a', glyph: 'star' },
  'thanksgiving-ca': { id: 'thanksgiving-ca', label: 'Thanksgiving', from: '#ef6c00', to: '#4e2a0b', dark: '#4e2a0b', glyph: 'leaf' },
};
export const HOLIDAY_FALLBACK: Theme = { id: 'holiday', label: 'Holiday', from: '#c62828', to: '#1b5e20', dark: '#7f1010', glyph: 'gift' };

export const DEFAULT_THEME = THEMES.find((t) => t.id === 'tv')!;

export function themeById(id: string): Theme | undefined {
  return THEMES.find((t) => t.id === id) ?? HOLIDAY_THEMES[id] ?? (id === 'holiday' ? HOLIDAY_FALLBACK : undefined);
}

/** Picks a theme from the channel name first, then its mood text. */
export function guessTheme(name: string, mood = ''): Theme {
  for (const text of [name, mood]) {
    const t = text.toLowerCase();
    if (/holiday/.test(t)) return HOLIDAY_FALLBACK;
    const hit = THEMES.find((th) => th.keywords.test(t));
    if (hit) return hit;
  }
  return DEFAULT_THEME;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Splits a name into one or two lines, balancing their lengths. */
export function nameLines(name: string): string[] {
  const n = name.trim().replace(/\s+/g, ' ').toUpperCase();
  if (n.length <= 9 || !n.includes(' ')) return [n];
  const words = n.split(' ');
  let best: string[] = [n];
  let score = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const s = Math.max(a.length, b.length);
    if (s < score) {
      score = s;
      best = [a, b];
    }
  }
  return best;
}

// Bebas Neue is narrow: about 0.4 em per capital on average.
const EM = 0.47;

export type LogoInput = { name: string; theme: Theme; label?: string };

/** The logo as an SVG document, 512x512. `label` overrides the name text. */
export function logoSvg({ name, theme, label }: LogoInput): string {
  const S = 512;
  const lines = nameLines(label?.trim() || name).map((l) => l.replace(/\s*-\s*$/, ''));
  const two = lines.length === 2;
  const maxW = 390;
  const longest = Math.max(...lines.map((l) => l.length), 1);
  const size = Math.min(two ? 104 : 132, Math.floor(maxW / (longest * EM)));
  const glyphBox = two ? 190 : 230;
  const glyphY = two ? 70 : 78;
  const textTop = glyphY + glyphBox + (two ? 18 : 28);
  const baselines = two ? [textTop + size * 0.86, textTop + size * 0.86 + size * 0.92] : [textTop + size * 0.86];
  const glyph = (GLYPHS[theme.glyph] ?? GLYPHS.tv!).replaceAll('ACC', theme.dark);

  // Marquee bulbs around the edge, evenly spaced on each side.
  const inset = 26;
  const bulbs: string[] = [];
  const per = 11;
  for (let i = 0; i <= per; i++) {
    const t = +(inset + ((S - 2 * inset) * i) / per).toFixed(1);
    bulbs.push(`<circle cx="${t}" cy="${inset}" r="6"/>`, `<circle cx="${t}" cy="${S - inset}" r="6"/>`);
    if (i > 0 && i < per) bulbs.push(`<circle cx="${inset}" cy="${t}" r="6"/>`, `<circle cx="${S - inset}" cy="${t}" r="6"/>`);
  }

  const text = lines
    .map(
      (l, i) =>
        `<text x="${S / 2}" y="${baselines[i]!.toFixed(0)}" font-family="Bebas Neue" font-size="${size}" text-anchor="middle" letter-spacing="${(size * 0.03).toFixed(1)}">${esc(l)}</text>`,
    )
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${theme.from}"/><stop offset="1" stop-color="${theme.to}"/></linearGradient>
  <radialGradient id="shine" cx=".3" cy=".2" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/></radialGradient>
  <filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="6" stdDeviation="7" flood-color="#000" flood-opacity=".45"/></filter>
  <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
</defs>
<rect width="${S}" height="${S}" rx="78" fill="url(#bg)"/>
<rect width="${S}" height="${S}" rx="78" fill="url(#shine)"/>
<rect x="${inset}" y="${inset}" width="${S - 2 * inset}" height="${S - 2 * inset}" rx="18" fill="none" stroke="#000" stroke-opacity=".22" stroke-width="22"/>
<g fill="#ffe9a8" filter="url(#glow)" opacity=".9">${bulbs.join('')}</g>
<g fill="#fff8df">${bulbs.join('')}</g>
<g filter="url(#sh)">
  <g transform="translate(${(S - glyphBox) / 2} ${glyphY}) scale(${glyphBox / 100})">${glyph}</g>
  <g fill="#fff">${text}</g>
</g>
</svg>`;
}

let fontBuffer: Buffer | null = null;

/** Renders an SVG to PNG at the given size (square). */
export function svgToPng(svg: string, size = 512): Buffer {
  fontBuffer ??= readFileSync(FONT_FILE);
  const r = new Resvg(svg, {
    fitTo: { mode: 'width', value: size },
    font: { fontFiles: [FONT_FILE], loadSystemFonts: false, defaultFontFamily: 'Bebas Neue' },
  });
  return Buffer.from(r.render().asPng());
}
