// The artwork of a fake commercial: each beat of the ad becomes one designed
// full-frame scene (an SVG rasterised with resvg), plus a few animated
// overlays (price bursts that wobble, CALL NOW that blinks). adrender.ts puts
// the scenes on a timeline with FFmpeg. Fonts are bundled in src/adfonts
// (SIL Open Font License), so every machine draws the same thing.
//
// All drawing is in a 1920x1080 design space; rasterize() scales to the
// output size. Text from the LLM is XML-escaped and measured with resvg itself
// so it is wrapped and sized to fit its box.

import { readdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import type { LookId } from './clipstyles.js';

export const W = 1920;
export const H = 1080;

const FONT_DIR = fileURLToPath(new URL('./adfonts/', import.meta.url));
const FONT_FILES = readdirSync(FONT_DIR)
  .filter((f) => f.endsWith('.ttf'))
  .map((f) => path.join(FONT_DIR, f));
const FONT = { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Poppins' };
/** Font files by family, for FFmpeg drawtext. */
export const FONT_FILE = {
  poppinsLight: path.join(FONT_DIR, 'Poppins-Light.ttf'),
  poppinsSemi: path.join(FONT_DIR, 'Poppins-SemiBold.ttf'),
  anton: path.join(FONT_DIR, 'Anton-Regular.ttf'),
};

type Family = 'Bungee' | 'Anton' | 'Bangers' | 'Pacifico' | 'Righteous' | 'Poppins' | 'Cinzel' | 'Abril Fatface' | 'Press Start 2P';

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

export async function rasterize(svg: string, width: number, out: string): Promise<void> {
  const png = new Resvg(svg, { font: FONT, fitTo: { mode: 'width', value: width } }).render().asPng();
  await writeFile(out, png);
}

// ---- text measuring and fitting --------------------------------------------

type FontSpec = { family: Family; weight?: number; ls?: number };
const widths = new Map<string, number>();

/** Width of `text` at font size 100 (letter spacing scales with it). */
function width100(text: string, f: FontSpec): number {
  const key = `${f.family}|${f.weight ?? 400}|${f.ls ?? 0}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="200"><text x="0" y="150" font-family="${f.family}" ` +
      `font-weight="${f.weight ?? 400}" font-size="100" letter-spacing="${(f.ls ?? 0) * 100}">${esc(text)}</text></svg>`;
    const box = new Resvg(svg, { font: FONT }).getBBox();
    w = box ? box.width : text.length * 60;
    if (widths.size > 5000) widths.clear();
    widths.set(key, w);
  }
  return w;
}

export function measure(text: string, f: FontSpec, size: number): number {
  return (width100(text, f) * size) / 100;
}

export type Fitted = { lines: string[]; size: number };

/**
 * Wraps `text` into at most `maxLines` lines no wider than `maxW`, at the
 * largest size from `max` down to `min` that fits. Never splits words.
 */
export function fit(text: string, f: FontSpec, maxW: number, max: number, min: number, maxLines: number): Fitted {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { lines: [], size: max };
  const wrapAt = (size: number): string[] | null => {
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (measure(next, f, size) <= maxW) line = next;
      else {
        if (!line) return null; // one word too wide
        lines.push(line);
        line = word;
        if (measure(line, f, size) > maxW) return null;
      }
    }
    if (line) lines.push(line);
    return lines.length <= maxLines ? lines : null;
  };
  for (let size = max; size >= min; size = Math.floor(size * 0.94)) {
    const lines = wrapAt(size);
    if (lines) return { lines, size };
  }
  // Too long even at the minimum: keep what fits and shrink the rest.
  let size = min;
  let lines = wrapAt(size);
  while (!lines && size > 12) lines = wrapAt((size = Math.floor(size * 0.9)));
  return { lines: lines ?? [words.join(' ')], size };
}

type TextOpts = FontSpec & {
  fitted: Fitted;
  x: number;
  /** Vertical centre of the block. */
  cy: number;
  anchor?: 'start' | 'middle' | 'end';
  lh?: number;
  fill: string;
  stroke?: string;
  /** Stroke width as a fraction of the font size. */
  sw?: number;
  /** Extra attributes for the <text>. */
  attrs?: string;
  /** Cap height as a fraction of size, for centring. */
  cap?: number;
  upper?: boolean;
};

/** A centred multi-line text block. */
export function text(o: TextOpts): string {
  const { lines, size } = o.fitted;
  if (!lines.length) return '';
  const lh = o.lh ?? 1.08;
  const cap = o.cap ?? 0.72;
  const blockH = size * lh * (lines.length - 1) + size * cap;
  const y0 = o.cy - blockH / 2 + size * cap;
  const stroke = o.stroke
    ? ` stroke="${o.stroke}" stroke-width="${(size * (o.sw ?? 0.08)).toFixed(1)}" stroke-linejoin="round" paint-order="stroke"`
    : '';
  const spans = lines
    .map((l, i) => `<tspan x="${o.x}" y="${(y0 + i * size * lh).toFixed(1)}">${esc(o.upper ? l.toUpperCase() : l)}</tspan>`)
    .join('');
  return (
    `<text font-family="${o.family}" font-weight="${o.weight ?? 400}" font-size="${size}" ` +
    `letter-spacing="${((o.ls ?? 0) * size).toFixed(1)}" text-anchor="${o.anchor ?? 'middle'}" fill="${o.fill}"${stroke} ${o.attrs ?? ''}>${spans}</text>`
  );
}

/** Height of a fitted block, for stacking. */
export function blockHeight(f: Fitted, lh = 1.08, cap = 0.72): number {
  return f.lines.length ? f.size * lh * (f.lines.length - 1) + f.size * cap : 0;
}

// ---- shapes -----------------------------------------------------------------

export function starburst(cx: number, cy: number, r1: number, r2: number, n: number, rot = 0): string {
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? r2 : r1;
    const a = (Math.PI * i) / n + (rot * Math.PI) / 180;
    pts.push(`${(cx + r * Math.sin(a)).toFixed(1)},${(cy - r * Math.cos(a)).toFixed(1)}`);
  }
  return pts.join(' ');
}

function rays(cx: number, cy: number, n: number, fill: string, opacity: number, rot = 0): string {
  const R = 2600;
  let out = '';
  for (let i = 0; i < n; i += 2) {
    const a0 = (2 * Math.PI * i) / n + rot;
    const a1 = (2 * Math.PI * (i + 1)) / n + rot;
    out += `<polygon points="${cx},${cy} ${(cx + R * Math.cos(a0)).toFixed(0)},${(cy + R * Math.sin(a0)).toFixed(0)} ${(cx + R * Math.cos(a1)).toFixed(0)},${(cy + R * Math.sin(a1)).toFixed(0)}"/>`;
  }
  return `<g fill="${fill}" opacity="${opacity}">${out}</g>`;
}

function sparkle(x: number, y: number, r: number, fill: string): string {
  const k = r * 0.22;
  return `<path d="M${x} ${y - r} Q${x + k} ${y - k} ${x + r} ${y} Q${x + k} ${y + k} ${x} ${y + r} Q${x - k} ${y + k} ${x - r} ${y} Q${x - k} ${y - k} ${x} ${y - r}Z" fill="${fill}"/>`;
}

function star5(cx: number, cy: number, r: number, rot = 0): string {
  return starburst(cx, cy, r, r * 0.45, 5, rot);
}

const doc = (defs: string, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${defs}</defs>${body}</svg>`;

// ---- looks ------------------------------------------------------------------

export type AdArt = {
  brand: string;
  tagline: string;
  product: string;
  offer?: string;
  contact?: string;
  smallPrint: string;
  /** One caption per beat, in order (may be empty strings). */
  captions: string[];
};

export type Overlay = { svg: string; anim: 'wiggle' | 'blink' | 'drop' };
export type Scene = { svg: string; overlays: Overlay[] };

export type Effect = 'vhs' | 'camcorder' | 'film' | 'grain' | 'clean';

export type LookArt = {
  effect: Effect;
  /** xfade transition names, picked in turn. */
  transitions: string[];
  /** Music bed mood (music.ts). */
  music: string;
  /** Pharma: race the small print along the bottom of the last scene. */
  crawl?: boolean;
  scenes(a: AdArt, rand: () => number): Scene[];
};

const pickOf = <T,>(xs: readonly T[], rand: () => number): T => xs[Math.floor(rand() * xs.length)]!;

/** Caption for beat i, or a sensible stand-in. */
const cap = (a: AdArt, i: number) => a.captions[i] || (i === 0 ? a.tagline : a.product);

/** "ASK YOUR DOCTOR" -> "Ask your doctor", for looks that whisper. */
const calm = (t: string) => (/[a-z]/.test(t) ? t : t.charAt(0) + t.slice(1).toLowerCase());

// 80s toy / cereal --------------------------------------------------------------

const TOY_PALETTES = [
  { sky1: '#2b0a5e', sky2: '#ff2ea6', grid: '#22e7ff', floor: '#14002e', ribbon: '#ffe600', ribbonInk: '#1a0033', ink: '#1a0033', burst: '#ff1744', burstInk: '#ffe600', alt: '#ffe600' },
  { sky1: '#0050d8', sky2: '#22c8ff', grid: '#ffe600', floor: '#002a7a', ribbon: '#ff3d00', ribbonInk: '#ffffff', ink: '#001640', burst: '#ffe600', burstInk: '#d50000', alt: '#ffe600' },
  { sky1: '#190033', sky2: '#ff6a00', grid: '#ff2ea6', floor: '#0d001f', ribbon: '#22e7ff', ribbonInk: '#1a0033', ink: '#1a0033', burst: '#ffe600', burstInk: '#e0006b', alt: '#22e7ff' },
];

const toy80s: LookArt = {
  effect: 'vhs',
  transitions: ['circleopen', 'wipeleft', 'slideup', 'radial', 'wiperight'],
  music: 'synth80s',
  scenes(a, rand) {
    const p = pickOf(TOY_PALETTES, rand);
    const sparkles = Array.from({ length: 7 }, () => sparkle(80 + rand() * 1760, 60 + rand() * 520, 14 + rand() * 26, '#ffffff')).join('');
    const defs =
      `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.sky1}"/><stop offset="1" stop-color="${p.sky2}"/></linearGradient>` +
      `<linearGradient id="chrome" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="0.42" stop-color="#b9f6ff"/><stop offset="0.5" stop-color="#3b1a7a"/><stop offset="0.54" stop-color="#ff9ad5"/><stop offset="0.78" stop-color="#ffe3f4"/><stop offset="1" stop-color="#ffffff"/></linearGradient>` +
      `<radialGradient id="sun" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffffff" stop-opacity="0.75"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>` +
      `<filter id="glow" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="6"/></filter>`;
    const horizon = 720;
    let grid = '';
    for (let i = 1; i <= 9; i++) {
      const y = horizon + (H - horizon) * Math.pow(i / 9, 1.9);
      grid += `<line x1="0" y1="${y.toFixed(0)}" x2="${W}" y2="${y.toFixed(0)}"/>`;
    }
    for (let x = -2400; x <= W + 2400; x += 200) grid += `<line x1="${(960 + (x - 960) * 0.06).toFixed(0)}" y1="${horizon}" x2="${x}" y2="${H}"/>`;
    const bg =
      `<rect width="${W}" height="${H}" fill="url(#sky)"/>` +
      rays(960, horizon - 40, 36, '#ffffff', 0.09) +
      `<ellipse cx="960" cy="${horizon}" rx="1000" ry="220" fill="url(#sun)"/>` +
      sparkles +
      `<rect y="${horizon}" width="${W}" height="${H - horizon}" fill="${p.floor}"/>` +
      `<g stroke="${p.grid}" stroke-width="9" opacity="0.55" filter="url(#glow)">${grid}</g>` +
      `<g stroke="${p.grid}" stroke-width="3">${grid}</g>` +
      `<line x1="0" y1="${horizon}" x2="${W}" y2="${horizon}" stroke="#ffffff" stroke-width="5"/>`;
    const legal = a.smallPrint
      ? text({ family: 'Poppins', weight: 600, fitted: fit(a.smallPrint, { family: 'Poppins', weight: 600 }, 1600, 28, 18, 2), x: 960, cy: 1028, fill: '#ffffff', stroke: p.ink, sw: 0.18, lh: 1.2 })
      : '';
    const chromeText = (t: string, cx: number, cy: number, maxW: number, max: number, lines = 2) => {
      const f = fit(t, { family: 'Bungee' }, maxW, max, 60, lines);
      const skew = `transform="translate(${cx} ${cy}) skewX(-9) translate(${-cx} ${-cy})"`;
      return {
        h: blockHeight(f, 1.0),
        svg:
          `<g ${skew}>` +
          text({ family: 'Bungee', fitted: f, x: cx + 14, cy: cy + 16, fill: p.ink, lh: 1.0 }) +
          text({ family: 'Bungee', fitted: f, x: cx, cy, fill: 'url(#chrome)', stroke: p.ink, sw: 0.1, lh: 1.0 }) +
          `</g>`,
      };
    };
    const ribbon = (t: string, cy: number, maxW = 1300) => {
      const f = fit(t.toUpperCase(), { family: 'Bangers', ls: 0.03 }, maxW, 92, 44, 1);
      const w = measure(f.lines[0] ?? '', { family: 'Bangers', ls: 0.03 }, f.size) + 120;
      const h = f.size * 1.25;
      return (
        `<g transform="rotate(-3 960 ${cy})"><polygon points="${960 - w / 2 + 30},${cy - h / 2} ${960 + w / 2 + 30},${cy - h / 2} ${960 + w / 2 - 30},${cy + h / 2} ${960 - w / 2 - 30},${cy + h / 2}" fill="${p.ribbon}" stroke="${p.ink}" stroke-width="7"/>` +
        text({ family: 'Bangers', ls: 0.03, fitted: f, x: 960, cy, fill: p.ribbonInk }) +
        `</g>`
      );
    };
    const burst = (t: string, cx: number, cy: number, r: number, rot: number) => {
      const f = fit(t.toUpperCase(), { family: 'Bangers' }, r * 1.25, r * 0.55, 30, 3);
      return doc(
        '',
        `<g transform="rotate(${rot} ${cx} ${cy})"><polygon points="${starburst(cx + 10, cy + 12, r, r * 0.74, 18)}" fill="${p.ink}"/>` +
          `<polygon points="${starburst(cx, cy, r, r * 0.74, 18)}" fill="${p.burst}" stroke="${p.ink}" stroke-width="8"/>` +
          text({ family: 'Bangers', fitted: f, x: cx, cy, fill: p.burstInk, stroke: p.ink, sw: 0.06, lh: 0.95 }) +
          `</g>`,
      );
    };

    const n = a.captions.length;
    return a.captions.map((_, i): Scene => {
      if (i === 0) {
        const logo = chromeText(a.brand, 960, 380, 1250, 210);
        return {
          svg: doc(defs, bg + logo.svg + ribbon(cap(a, 0), Math.min(650, 380 + logo.h / 2 + 130)) + legal),
          overlays: [{ svg: burst('New!', 1730, 150, 115, 12), anim: 'wiggle' }],
        };
      }
      if (i === n - 1) {
        const logo = chromeText(a.product || a.brand, a.offer ? 760 : 960, 320, a.offer ? 1080 : 1500, 190);
        const lower = a.contact || cap(a, i);
        return {
          svg: doc(defs, bg + logo.svg + ribbon(lower, 620) + legal),
          overlays: a.offer ? [{ svg: burst(a.offer, 1580, 330, 230, 10), anim: 'wiggle' }] : [],
        };
      }
      const f = fit(cap(a, i).toUpperCase(), { family: 'Bangers', ls: 0.02 }, 1600, 200, 80, 3);
      const fill = i % 2 ? p.alt : '#ffffff';
      const small = fit(a.brand, { family: 'Bungee' }, 700, 56, 30, 1);
      return {
        svg: doc(
          defs,
          bg +
            `<g transform="translate(960 440) skewX(-6) rotate(-3) translate(-960 -440)">` +
            text({ family: 'Bangers', ls: 0.02, fitted: f, x: 972, cy: 452, fill: p.ink, lh: 1.0 }) +
            text({ family: 'Bangers', ls: 0.02, fitted: f, x: 960, cy: 440, fill, stroke: p.ink, sw: 0.09, lh: 1.0 }) +
            `</g>` +
            text({ family: 'Bungee', fitted: small, x: 110, cy: 100, anchor: 'start', fill: 'url(#chrome)', stroke: p.ink, sw: 0.1 }) +
            legal,
        ),
        overlays: [],
      };
    });
  },
};

// Infomercial --------------------------------------------------------------------

const infomercial: LookArt = {
  effect: 'grain',
  transitions: ['slideleft', 'wipeup', 'slideright', 'zoomin'],
  music: 'hype',
  scenes(a, rand) {
    const yellow = '#ffd400';
    const red = '#e10600';
    const defs =
      `<radialGradient id="bg" cx="0.5" cy="0.4" r="0.8"><stop offset="0" stop-color="#1f56e0"/><stop offset="1" stop-color="#05124d"/></radialGradient>` +
      `<radialGradient id="grey" cx="0.5" cy="0.4" r="0.8"><stop offset="0" stop-color="#8a8a8a"/><stop offset="1" stop-color="#2a2a2a"/></radialGradient>` +
      `<pattern id="stripes" width="80" height="80" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="40" height="80" fill="#ffffff" opacity="0.05"/></pattern>` +
      `<filter id="ds" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="8" dy="10" stdDeviation="4" flood-color="#000000" flood-opacity="0.6"/></filter>` +
      `<path id="sealPath" d="M 1660 210 m -108 0 a 108 108 0 1 1 216 0 a 108 108 0 1 1 -216 0"/>`;
    const bg = `<rect width="${W}" height="${H}" fill="url(#bg)"/><rect width="${W}" height="${H}" fill="url(#stripes)"/>`;
    const contact = a.contact ?? '';
    const bar = (blinkChip: boolean) => {
      if (!contact) return { svg: '', chip: '' };
      const f = fit(contact, { family: 'Anton', ls: 0.02 }, 1180, 92, 40, 1);
      const chip =
        `<rect x="120" y="962" width="420" height="96" rx="12" fill="${yellow}" stroke="#000000" stroke-width="5"/>` +
        text({ family: 'Anton', ls: 0.04, fitted: { lines: ['CALL NOW!'], size: 66 }, x: 330, cy: 1010, fill: red });
      return {
        svg:
          `<rect y="940" width="${W}" height="${H - 940}" fill="${red}"/><rect y="940" width="${W}" height="10" fill="${yellow}"/>` +
          (blinkChip ? '' : chip) +
          text({ family: 'Anton', ls: 0.02, fitted: f, x: 1180, cy: 1010, fill: '#ffffff', stroke: '#5a0000', sw: 0.06 }),
        chip: blinkChip ? doc('', chip) : '',
      };
    };
    const seal =
      `<g filter="url(#ds)"><circle cx="1660" cy="210" r="150" fill="${yellow}"/><circle cx="1660" cy="210" r="132" fill="none" stroke="${red}" stroke-width="6"/>` +
      `<text font-family="Anton" font-size="34" letter-spacing="5" fill="${red}"><textPath xlink:href="#sealPath" href="#sealPath">AS SEEN ON TV · AS SEEN ON TV ·</textPath></text>` +
      `<polygon points="${star5(1660, 214, 54)}" fill="${red}"/></g>`;
    const small = a.smallPrint
      ? text({ family: 'Poppins', weight: 600, fitted: fit(a.smallPrint, { family: 'Poppins', weight: 600 }, 1700, 26, 16, 2), x: 960, cy: contact ? 900 : 1030, fill: '#ffffff', attrs: 'opacity="0.85"', lh: 1.2 })
      : '';
    const brandSmall = text({ family: 'Anton', fitted: fit(a.brand.toUpperCase(), { family: 'Anton' }, 800, 64, 30, 1), x: 120, cy: 105, anchor: 'start', fill: yellow, stroke: '#000000', sw: 0.06 });
    const n = a.captions.length;
    return a.captions.map((_, i): Scene => {
      const b = bar(i === n - 1);
      if (i === 0 && n > 2) {
        // "There has to be a better way!": the black-and-white problem shot.
        const f = fit(cap(a, 0).toUpperCase(), { family: 'Anton', ls: 0.01 }, 1500, 170, 70, 3);
        return {
          svg: doc(
            defs,
            `<rect width="${W}" height="${H}" fill="url(#grey)"/>` +
              `<g transform="rotate(-2 960 470)">` +
              text({ family: 'Anton', ls: 0.01, fitted: f, x: 960, cy: 470, fill: '#ffffff', stroke: '#111111', sw: 0.07, attrs: 'filter="url(#ds)"' }) +
              `</g>` + small,
          ),
          overlays: [],
        };
      }
      if (i === n - 1) {
        const prod = fit((a.product || a.brand).toUpperCase(), { family: 'Anton', ls: 0.01 }, a.offer ? 1000 : 1600, 150, 60, 2);
        const tag = fit(a.tagline, { family: 'Anton', ls: 0.01 }, 760, 70, 36, 2);
        const offerSvg = a.offer
          ? (() => {
              const cx = 1420;
              const cy = 520;
              const r = 270;
              const f = fit(a.offer!.toUpperCase(), { family: 'Anton' }, r * 1.3, r * 0.42, 30, 3);
              return doc(
                '',
                `<g transform="rotate(-8 ${cx} ${cy})"><polygon points="${starburst(cx + 12, cy + 14, r, r * 0.8, 22)}" fill="#000000" opacity="0.5"/>` +
                  `<polygon points="${starburst(cx, cy, r, r * 0.8, 22)}" fill="${red}" stroke="${yellow}" stroke-width="10"/>` +
                  text({ family: 'Anton', fitted: f, x: cx, cy, fill: yellow, stroke: '#5a0000', sw: 0.05, lh: 1.02 }) +
                  `</g>`,
              );
            })()
          : '';
        const left = a.offer ? 560 : 960;
        return {
          svg: doc(
            defs,
            bg +
              text({ family: 'Anton', ls: 0.01, fitted: prod, x: left, cy: 320, fill: yellow, stroke: '#000000', sw: 0.06, attrs: 'filter="url(#ds)"' }) +
              text({ family: 'Anton', ls: 0.01, fitted: tag, x: left, cy: 320 + blockHeight(prod) / 2 + 120, fill: '#ffffff', stroke: '#000000', sw: 0.05 }) +
              small + b.svg,
          ),
          overlays: [
            ...(offerSvg ? [{ svg: offerSvg, anim: 'wiggle' as const }] : []),
            ...(b.chip ? [{ svg: b.chip, anim: 'blink' as const }] : []),
          ],
        };
      }
      if (i === 1 || (i === 0 && n <= 2)) {
        // The product reveal.
        const f = fit(a.brand.toUpperCase(), { family: 'Anton', ls: 0.01 }, 1350, 230, 80, 2);
        const t = fit(cap(a, i), { family: 'Anton', ls: 0.01 }, 1300, 84, 40, 2);
        const tw = Math.max(...t.lines.map((l) => measure(l, { family: 'Anton', ls: 0.01 }, t.size))) + 100;
        const ty = 380 + blockHeight(f) / 2 + 100 + blockHeight(t) / 2;
        return {
          svg: doc(
            defs,
            bg + seal +
              text({ family: 'Anton', ls: 0.01, fitted: f, x: 820, cy: 380, fill: yellow, stroke: '#7a0000', sw: 0.07, attrs: 'filter="url(#ds)"' }) +
              `<g transform="rotate(-2 820 ${ty})"><rect x="${820 - tw / 2}" y="${ty - blockHeight(t) / 2 - 34}" width="${tw}" height="${blockHeight(t) + 68}" fill="${red}"/>` +
              text({ family: 'Anton', ls: 0.01, fitted: t, x: 820, cy: ty, fill: '#ffffff' }) +
              `</g>` + small + b.svg,
          ),
          overlays: [],
        };
      }
      // Feature beats: a big green check mark and the claim.
      const f = fit(cap(a, i).toUpperCase(), { family: 'Anton', ls: 0.01 }, 1300, 150, 60, 3);
      const cy = 470;
      return {
        svg: doc(
          defs,
          bg + brandSmall +
            `<g filter="url(#ds)"><circle cx="250" cy="${cy}" r="105" fill="#19c34a" stroke="#ffffff" stroke-width="10"/>` +
            `<path d="M195 ${cy} l38 40 l78 -88" fill="none" stroke="#ffffff" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/></g>` +
            text({ family: 'Anton', ls: 0.01, fitted: f, x: 410, cy, anchor: 'start', fill: '#ffffff', stroke: '#000000', sw: 0.06, attrs: 'filter="url(#ds)"' }) +
            small + b.svg,
        ),
        overlays: [],
      };
    });
  },
};

// Pharmaceutical -------------------------------------------------------------------

const pharma: LookArt = {
  effect: 'clean',
  transitions: ['fade', 'smoothleft', 'dissolve', 'fade'],
  music: 'calm',
  crawl: true,
  scenes(a, rand) {
    const navy = '#1d3557';
    const teal = pickOf(['#2bb3a3', '#3aa0e0', '#47b881'], rand);
    const lav = pickOf(['#9b8cf2', '#f29bb8', '#f2c46b'], rand);
    const defs =
      `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e2f3f1"/></linearGradient>` +
      `<filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="70"/></filter>`;
    const bg =
      `<rect width="${W}" height="${H}" fill="url(#bg)"/>` +
      `<g filter="url(#soft)"><circle cx="1520" cy="240" r="360" fill="${teal}" opacity="0.30"/><circle cx="260" cy="900" r="420" fill="${lav}" opacity="0.28"/><circle cx="1750" cy="980" r="280" fill="#ffc8a8" opacity="0.35"/></g>` +
      `<path d="M0 860 C 420 780, 760 960, 1180 880 S 1720 800, 1920 860 L 1920 1080 L 0 1080 Z" fill="${teal}" opacity="0.10"/>`;
    const lockup = (cx: number, cy: number, size: number, maxW: number) => {
      const f = fit(a.brand.toLowerCase(), { family: 'Poppins', weight: 300 }, maxW, size, 30, 1);
      const tw = measure(f.lines[0] ?? '', { family: 'Poppins', weight: 300 }, f.size);
      const m = f.size * 0.42;
      const total = m * 2.6 + f.size * 0.25 + tw;
      const x0 = cx - total / 2;
      return (
        `<circle cx="${x0 + m}" cy="${cy}" r="${m}" fill="${teal}" opacity="0.9"/><circle cx="${x0 + m * 1.6}" cy="${cy - m * 0.35}" r="${m}" fill="${lav}" opacity="0.8"/>` +
        text({ family: 'Poppins', weight: 300, fitted: f, x: x0 + m * 2.6 + f.size * 0.25, cy, anchor: 'start', fill: navy, cap: 0.55 })
      );
    };
    const n = a.captions.length;
    return a.captions.map((_, i): Scene => {
      if (i === 0 || i === n - 1) {
        const end = i === n - 1;
        const tag = fit(end ? `Ask your doctor about ${a.brand}.` : a.tagline, { family: 'Poppins', weight: end ? 600 : 300 }, 1400, 54, 30, 2);
        return {
          svg: doc(
            defs,
            bg + lockup(960, end ? 400 : 470, 160, 1300) +
              text({ family: 'Poppins', weight: end ? 600 : 300, fitted: tag, x: 960, cy: end ? 560 : 640, fill: end ? navy : '#4a5a6a', lh: 1.25 }) +
              (end && a.tagline ? text({ family: 'Poppins', weight: 300, fitted: fit(a.tagline, { family: 'Poppins', weight: 300 }, 1400, 44, 26, 1), x: 960, cy: 660, fill: '#4a5a6a' }) : '') +
              (end ? `<rect x="0" y="930" width="${W}" height="90" fill="#ffffff" opacity="0.85"/>` : ''),
          ),
          overlays: [],
        };
      }
      const f = fit(calm(cap(a, i)), { family: 'Poppins', weight: 300 }, 1300, 104, 50, 2);
      return {
        svg: doc(
          defs,
          bg +
            `<rect x="170" y="${470 - blockHeight(f, 1.2) / 2 - 60}" width="120" height="8" rx="4" fill="${teal}"/>` +
            text({ family: 'Poppins', weight: 300, fitted: f, x: 170, cy: 470, anchor: 'start', fill: navy, lh: 1.2 }) +
            lockup(1580, 960, 52, 480),
        ),
        overlays: [],
      };
    });
  },
};

// Luxury -------------------------------------------------------------------------

const luxury: LookArt = {
  effect: 'film',
  transitions: ['fadeblack', 'fade', 'fadeblack'],
  music: 'luxe',
  scenes(a) {
    const defs =
      `<radialGradient id="bg" cx="0.5" cy="0.5" r="0.7"><stop offset="0" stop-color="#2a2112"/><stop offset="1" stop-color="#000000"/></radialGradient>` +
      `<linearGradient id="gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbf0c9"/><stop offset="0.45" stop-color="#d9b552"/><stop offset="0.7" stop-color="#8c6b1f"/><stop offset="1" stop-color="#f1dc9a"/></linearGradient>`;
    const frame =
      `<rect width="${W}" height="${H}" fill="url(#bg)"/>` +
      `<rect x="150" y="160" width="${W - 300}" height="${H - 320}" fill="none" stroke="#d4af37" stroke-opacity="0.45" stroke-width="2"/>` +
      [`150,160`, `${W - 150},160`, `150,${H - 160}`, `${W - 150},${H - 160}`]
        .map((pt) => {
          const [x, y] = pt.split(',').map(Number) as [number, number];
          return `<polygon points="${x},${y - 12} ${x + 12},${y} ${x},${y + 12} ${x - 12},${y}" fill="#d4af37"/>`;
        })
        .join('');
    const wordmark = (t: string, cy: number, max: number, maxW = 1400) =>
      text({ family: 'Cinzel', ls: 0.22, fitted: fit(t.toUpperCase(), { family: 'Cinzel', ls: 0.22 }, maxW, max, 40, 2), x: 960, cy, fill: 'url(#gold)', lh: 1.15 });
    const spaced = (t: string, cy: number, size: number, op = 0.8) =>
      text({ family: 'Poppins', weight: 300, ls: 0.28, fitted: fit(t.toUpperCase(), { family: 'Poppins', weight: 300, ls: 0.28 }, 1400, size, 18, 2), x: 960, cy, fill: '#ffffff', attrs: `opacity="${op}"`, lh: 1.5 });
    const n = a.captions.length;
    return a.captions.map((_, i): Scene => {
      if (i === n - 1) {
        return {
          svg: doc(defs, frame + wordmark(a.brand, 480, 150) + spaced(a.product !== a.brand ? a.product : a.tagline, 620, 34) + (a.smallPrint ? spaced(a.smallPrint, 870, 18, 0.5) : '')),
          overlays: [],
        };
      }
      if (i === 0) {
        return {
          svg: doc(defs, frame + wordmark(a.brand, 500, 130) + `<line x1="840" y1="600" x2="1080" y2="600" stroke="#d4af37" stroke-width="2"/>` + spaced(cap(a, 0), 670, 32)),
          overlays: [],
        };
      }
      const f = fit(calm(cap(a, i)), { family: 'Abril Fatface' }, 1350, 120, 50, 2);
      return {
        svg: doc(defs, frame + text({ family: 'Abril Fatface', fitted: f, x: 960, cy: 500, fill: '#ffffff', lh: 1.12 }) + spaced(a.brand, 840, 26, 0.7)),
        overlays: [],
      };
    });
  },
};

// Tech ---------------------------------------------------------------------------

const tech: LookArt = {
  effect: 'clean',
  transitions: ['fade', 'fade', 'smoothup'],
  music: 'minimal',
  scenes(a, rand) {
    const [g1, g2, g3] = pickOf([
      ['#5b8cff', '#c86bff', '#ff8a5c'],
      ['#00c6a7', '#1e90ff', '#8a5cff'],
      ['#ff5f6d', '#ffc371', '#ff9a8b'],
    ], rand);
    const defs =
      `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${g1}"/><stop offset="0.5" stop-color="${g2}"/><stop offset="1" stop-color="${g3}"/></linearGradient>` +
      `<filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="110"/></filter>`;
    const bg = `<rect width="${W}" height="${H}" fill="#fbfbfd"/><circle cx="960" cy="560" r="430" fill="url(#g)" opacity="0.42" filter="url(#soft)"/>`;
    const n = a.captions.length;
    return a.captions.map((_, i): Scene => {
      if (i === 0 || i === n - 1) {
        const end = i === n - 1;
        const name = fit(end ? a.product || a.brand : a.brand, { family: 'Poppins', weight: 600, ls: -0.02 }, 1500, 190, 60, 2);
        const sub = fit(end ? a.offer || a.tagline : a.tagline, { family: 'Poppins', weight: 300 }, 1300, 60, 30, 2);
        const y = 480;
        return {
          svg: doc(
            defs,
            bg +
              text({ family: 'Poppins', weight: 600, ls: -0.02, fitted: name, x: 960, cy: y, fill: '#111111' }) +
              text({ family: 'Poppins', weight: 300, fitted: sub, x: 960, cy: y + blockHeight(name) / 2 + 110, fill: '#555555', lh: 1.25 }) +
              (end && a.smallPrint ? text({ family: 'Poppins', weight: 300, fitted: fit(a.smallPrint, { family: 'Poppins', weight: 300 }, 1500, 24, 16, 2), x: 960, cy: 1000, fill: '#8a8a8a', lh: 1.3 }) : ''),
          ),
          overlays: [],
        };
      }
      const f = fit(calm(cap(a, i)), { family: 'Poppins', weight: 600, ls: -0.02 }, 1500, 150, 60, 2);
      return {
        svg: doc(
          defs,
          bg +
            text({ family: 'Poppins', weight: 600, ls: -0.02, fitted: f, x: 960, cy: 510, fill: 'url(#g)' }) +
            text({ family: 'Poppins', weight: 600, fitted: fit(a.brand, { family: 'Poppins', weight: 600 }, 600, 36, 20, 1), x: 960, cy: 990, fill: '#111111' }),
        ),
        overlays: [],
      };
    });
  },
};

// Local business ------------------------------------------------------------------

const LOCAL_PALETTES = [
  ['#5b1fa8', '#ff7a00'],
  ['#0057b8', '#00b894'],
  ['#b3001b', '#ff9f1c'],
];

const local: LookArt = {
  effect: 'camcorder',
  transitions: ['pixelize', 'wipeleft', 'circlecrop', 'slidedown'],
  music: 'folksy',
  scenes(a, rand) {
    const [c1, c2] = pickOf(LOCAL_PALETTES, rand);
    const ink = '#2d0a4e';
    const stars = Array.from({ length: 9 }, () => {
      const x = 60 + rand() * 1800;
      const y = 60 + rand() * 960;
      const r = 26 + rand() * 50;
      return `<polygon points="${star5(x, y, r, rand() * 60)}" fill="#ffe600" stroke="${ink}" stroke-width="5" opacity="${(0.35 + rand() * 0.4).toFixed(2)}"/>`;
    }).join('');
    const defs =
      `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>` +
      `<linearGradient id="rainbow" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff2d55"/><stop offset="0.25" stop-color="#ff9500"/><stop offset="0.5" stop-color="#ffe600"/><stop offset="0.75" stop-color="#34c759"/><stop offset="1" stop-color="#2f7bff"/></linearGradient>`;
    const bg = `<rect width="${W}" height="${H}" fill="url(#bg)"/>` + rays(960, 540, 40, '#ffffff', 0.07) + stars;
    const wordart = (t: string, cx: number, cy: number, maxW: number, max: number) => {
      const f = fit(t, { family: 'Pacifico' }, maxW, max, 50, 2);
      let ext = '';
      for (let k = 12; k >= 1; k--) ext += text({ family: 'Pacifico', fitted: f, x: cx + k * 1.6, cy: cy + k * 1.6, fill: ink, lh: 1.15, cap: 0.6 });
      return ext + text({ family: 'Pacifico', fitted: f, x: cx, cy, fill: 'url(#rainbow)', stroke: '#ffffff', sw: 0.035, lh: 1.15, cap: 0.6 });
    };
    const banner = (t: string, cy: number, max = 86, color = '#d7141a') => {
      const f = fit(t.toUpperCase(), { family: 'Anton', ls: 0.02 }, 1500, max, 36, 2);
      const tw = Math.max(...f.lines.map((l) => measure(l, { family: 'Anton', ls: 0.02 }, f.size))) + 110;
      const h = blockHeight(f) + 70;
      return (
        `<g transform="rotate(-2 960 ${cy})"><rect x="${960 - tw / 2}" y="${cy - h / 2}" width="${tw}" height="${h}" fill="${color}" stroke="#ffffff" stroke-width="8"/>` +
        text({ family: 'Anton', ls: 0.02, fitted: f, x: 960, cy, fill: '#ffffff' }) + `</g>`
      );
    };
    const legal = a.smallPrint ? text({ family: 'Poppins', weight: 600, fitted: fit(a.smallPrint, { family: 'Poppins', weight: 600 }, 1600, 26, 16, 2), x: 960, cy: 1030, fill: '#ffffff', stroke: ink, sw: 0.15, lh: 1.2 }) : '';
    const n = a.captions.length;
    return a.captions.map((_, i): Scene => {
      if (i === 0) {
        return { svg: doc(defs, bg + wordart(a.brand, 960, 400, 1600, 210) + banner(a.tagline, 700) + legal), overlays: [] };
      }
      if (i === n - 1) {
        const offer = a.offer
          ? doc(
              '',
              `<polygon points="${starburst(1640, 250, 190, 150, 16, 8)}" fill="#ffe600" stroke="${ink}" stroke-width="8"/>` +
                text({ family: 'Anton', fitted: fit(a.offer.toUpperCase(), { family: 'Anton' }, 230, 66, 26, 3), x: 1640, cy: 250, fill: '#d7141a' }),
            )
          : '';
        return {
          svg: doc(defs, bg + wordart(a.brand, a.offer ? 860 : 960, 330, a.offer ? 1300 : 1600, 180) + banner(a.contact || cap(a, i), 640, 90) + legal),
          overlays: offer ? [{ svg: offer, anim: 'wiggle' }] : [],
        };
      }
      const f = fit(cap(a, i).toUpperCase(), { family: 'Anton', ls: 0.02 }, 1400, 140, 60, 3);
      const tw = Math.max(...f.lines.map((l) => measure(l, { family: 'Anton', ls: 0.02 }, f.size))) + 140;
      const h = blockHeight(f) + 110;
      return {
        svg: doc(
          defs,
          bg +
            `<g transform="rotate(${i % 2 ? 2 : -2} 960 480)"><rect x="${960 - tw / 2 + 16}" y="${480 - h / 2 + 18}" width="${tw}" height="${h}" fill="${ink}"/>` +
            `<rect x="${960 - tw / 2}" y="${480 - h / 2}" width="${tw}" height="${h}" fill="#1e40ff" stroke="#ffffff" stroke-width="10"/>` +
            text({ family: 'Anton', ls: 0.02, fitted: f, x: 960, cy: 480, fill: '#ffe600', stroke: ink, sw: 0.05 }) + `</g>` +
            wordart(a.brand, 380, 120, 480, 70) + legal,
        ),
        overlays: [],
      };
    });
  },
};

// Injury lawyer ----------------------------------------------------------------------

const lawyer: LookArt = {
  effect: 'grain',
  transitions: ['slideleft', 'wipeleft', 'slideleft'],
  music: 'serious',
  scenes(a) {
    const gold = '#e0b84a';
    const defs = `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#14325e"/><stop offset="1" stop-color="#06142b"/></linearGradient>`;
    const column = (x: number) =>
      `<g fill="#ffffff" opacity="0.06"><rect x="${x - 20}" y="190" width="180" height="40"/><rect x="${x}" y="230" width="140" height="700"/>` +
      Array.from({ length: 4 }, (_, k) => `<rect x="${x + 14 + k * 32}" y="240" width="12" height="680" fill="#000000" opacity="0.4"/>`).join('') +
      `<rect x="${x - 20}" y="930" width="180" height="40"/></g>`;
    const bg = `<rect width="${W}" height="${H}" fill="url(#bg)"/>` + column(90) + column(W - 230);
    const contactBar = a.contact
      ? `<rect y="930" width="${W}" height="${H - 930}" fill="#040c1a"/><rect y="930" width="${W}" height="6" fill="${gold}"/>` +
        text({ family: 'Abril Fatface', fitted: fit(a.brand, { family: 'Abril Fatface' }, 760, 54, 26, 1), x: 150, cy: 1005, anchor: 'start', fill: '#ffffff' }) +
        text({ family: 'Anton', ls: 0.03, fitted: fit(a.contact, { family: 'Anton', ls: 0.03 }, 900, 84, 36, 1), x: W - 150, cy: 1005, anchor: 'end', fill: gold })
      : '';
    const n = a.captions.length;
    return a.captions.map((_, i): Scene => {
      if (i === n - 1) {
        const big = fit((a.contact || a.brand).toUpperCase(), { family: 'Anton', ls: 0.03 }, 1440, 200, 60, 2);
        const h = blockHeight(big) + 120;
        return {
          svg: doc(
            defs,
            bg +
              text({ family: 'Anton', ls: 0.12, fitted: { lines: ['CALL NOW'], size: 70 }, x: 960, cy: 250, fill: '#ffffff' }) +
              `<rect x="200" y="${470 - h / 2}" width="1520" height="${h}" fill="#040c1a" stroke="${gold}" stroke-width="6"/>` +
              text({ family: 'Anton', ls: 0.03, fitted: big, x: 960, cy: 470, fill: gold }) +
              text({ family: 'Abril Fatface', fitted: fit(a.product || a.brand, { family: 'Abril Fatface' }, 1400, 70, 30, 1), x: 960, cy: 470 + h / 2 + 90, fill: '#ffffff' }) +
              (a.smallPrint ? text({ family: 'Poppins', weight: 300, fitted: fit(a.smallPrint, { family: 'Poppins', weight: 300 }, 1500, 24, 16, 2), x: 960, cy: 1010, fill: '#ffffff', attrs: 'opacity="0.6"', lh: 1.3 }) : ''),
          ),
          overlays: [],
        };
      }
      if (i === 0) {
        const f = fit(cap(a, 0).toUpperCase(), { family: 'Anton', ls: 0.01 }, 1500, 170, 70, 3);
        return {
          svg: doc(defs, bg + text({ family: 'Anton', ls: 0.01, fitted: f, x: 960, cy: 440, fill: '#ffffff' }) + `<rect x="760" y="${440 + blockHeight(f) / 2 + 40}" width="400" height="10" fill="${gold}"/>` + contactBar),
          overlays: [],
        };
      }
      const name = fit(a.brand, { family: 'Abril Fatface' }, 1400, 120, 50, 2);
      const f = fit(cap(a, i).toUpperCase(), { family: 'Anton', ls: 0.04 }, 1400, 78, 36, 2);
      return {
        svg: doc(
          defs,
          bg +
            text({ family: 'Abril Fatface', fitted: name, x: 960, cy: 380, fill: '#ffffff', lh: 1.1 }) +
            `<rect x="660" y="${380 + blockHeight(name, 1.1) / 2 + 40}" width="600" height="4" fill="${gold}"/>` +
            text({ family: 'Anton', ls: 0.04, fitted: f, x: 960, cy: 380 + blockHeight(name, 1.1) / 2 + 80 + blockHeight(f) / 2 + 20, fill: gold }) +
            contactBar,
        ),
        overlays: [],
      };
    });
  },
};

export const LOOK_ART: Record<LookId, LookArt> = { toy80s, infomercial, pharma, luxury, tech, local, lawyer };
