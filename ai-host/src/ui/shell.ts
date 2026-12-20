// Shared page shell for the web UI: sidebar, top bar, icons, and the static
// files under /ui/ (stylesheet, fonts, logo). Layout modelled on
// homescreen-hero's sidebar layout; written from scratch (see CREDITS.md).
//   GET /ui/theme.css   shared stylesheet
//   GET /ui/logo.svg    station logo
//   GET /ui/fonts/*     Inter and Oxanium (SIL Open Font License)

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type http from 'node:http';
import { fileURLToPath } from 'node:url';

export interface Brand {
  name: string;
  tagline: string;
}

export type NavKey = 'programmer' | 'clips' | 'styles' | 'logos' | 'system' | 'setup' | 'credits';

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

// Icon outlines from Lucide (ISC license, https://lucide.dev).
const ICONS: Record<string, string> = {
  tv: '<rect width="20" height="15" x="2" y="7" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/>',
  film: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  menu: '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  clapper: '<path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  tower: '<path d="M4.9 16.1C1 12.2 1 5.8 4.9 1.9"/><path d="M7.8 4.7a6.14 6.14 0 0 0-.8 7.5"/><circle cx="12" cy="9" r="2"/><path d="M16.2 4.8c2 2 2.26 5.11.8 7.47"/><path d="M19.1 1.9a9.96 9.96 0 0 1 0 14.1"/><path d="M9.5 18h5"/><path d="m8 22 4-11 4 11"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
};

export function icon(name: keyof typeof ICONS | string, cls = 'i'): string {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
}

/** The icon set as JSON, for pages that build their markup in the browser. */
export const ICONS_JSON = JSON.stringify(ICONS);

const NAV: { key: NavKey; href: string; label: string; icon: string }[] = [
  { key: 'programmer', href: '/', label: 'Programmer', icon: 'tv' },
  { key: 'clips', href: '/clips', label: 'Clips', icon: 'film' },
  { key: 'styles', href: '/styles', label: 'Clip styles', icon: 'palette' },
  { key: 'logos', href: '/logos', label: 'Logos', icon: 'image' },
  { key: 'system', href: '/system', label: 'System', icon: 'activity' },
  { key: 'setup', href: '/setup', label: 'Setup', icon: 'settings' },
];

export function head(title: string, brand: Brand): string {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#11161b">
<title>${escapeHtml(title)} · ${escapeHtml(brand.name)}</title>
<link rel="icon" href="${asset('/ui/logo.svg')}" type="image/svg+xml">
<link rel="stylesheet" href="${asset('/ui/theme.css')}">
<script>try { const a = localStorage.getItem('accent'); if (a && a !== 'blue') document.documentElement.dataset.accent = a; } catch {}</script>`;
}

export function sidebar(active: NavKey, brand: Brand): string {
  const links = NAV.map(
    (n) => `<a href="${n.href}"${n.key === active ? ' class="active" aria-current="page"' : ''}>${icon(n.icon)}<span>${n.label}</span></a>`,
  ).join('');
  return `<aside class="sidebar" id="sidebar">
  <a class="brand" href="/"><img class="logo" src="${asset('/ui/logo.svg')}" alt=""><span class="wordmark">${escapeHtml(brand.name)}</span></a>
  <nav class="nav" aria-label="Main">${links}<div class="sep"></div><a href="/credits"${active === 'credits' ? ' class="active" aria-current="page"' : ''}>${icon('heart')}<span>Credits</span></a><a href="/status">${icon('code')}<span>Status JSON</span></a></nav>
  <div class="side-foot">${brand.tagline ? `<div class="tag">${escapeHtml(brand.tagline)}</div>` : ''}
    <div class="accent-switch" role="group" aria-label="Accent colour"><button data-a="blue" title="Blue accent" aria-label="Blue accent"></button><button data-a="amber" title="Plex amber accent" aria-label="Plex amber accent"></button></div></div>
</aside>
<div class="scrim" id="scrim"></div>`;
}

/** Opens the content column and its top bar. Close with `</main></div>`. */
export function topbar(title: string, actions = '', sub = ''): string {
  return `<div class="content">
<header class="topbar">
  <div class="left"><button class="ghost icon menu-btn" id="menu-btn" aria-label="Open navigation">${icon('menu')}</button><span class="page-title">${escapeHtml(title)}</span>${sub ? `<span class="page-sub">${escapeHtml(sub)}</span>` : ''}</div>
  <div class="right" id="topbar-actions">${actions}</div>
</header>
<main>`;
}

export const NAV_SCRIPT = `<script>
(() => {
  const b = document.body;
  document.getElementById('menu-btn')?.addEventListener('click', () => b.classList.add('nav-open'));
  document.getElementById('scrim')?.addEventListener('click', () => b.classList.remove('nav-open'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') b.classList.remove('nav-open'); });
  const root = document.documentElement;
  const mark = () => document.querySelectorAll('.accent-switch button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.a === (root.dataset.accent || 'blue'))));
  document.querySelectorAll('.accent-switch button').forEach((x) => x.addEventListener('click', () => {
    if (x.dataset.a === 'blue') delete root.dataset.accent; else root.dataset.accent = x.dataset.a;
    try { localStorage.setItem('accent', x.dataset.a); } catch {}
    mark();
  }));
  mark();
})();
</script>`;

/** A whole server-rendered page. */
export function page(opts: { title: string; sub?: string; active: NavKey; brand: Brand; body: string; actions?: string; script?: string }): string {
  return `<!DOCTYPE html><html lang="en"><head>
${head(opts.title, opts.brand)}
</head><body>
${sidebar(opts.active, opts.brand)}
${topbar(opts.title, opts.actions, opts.sub)}
${opts.body}
</main></div>
${NAV_SCRIPT}
${opts.script ?? ''}
</body></html>`;
}

/** Fills the UI markers in a static page (see programmer/page.html). */
export function fillShell(html: string, title: string, active: NavKey, brand: Brand): string {
  return html
    .replace('<!--UI:HEAD-->', () => head(title, brand))
    .replace('<!--UI:SIDEBAR-->', () => sidebar(active, brand))
    .replace('<!--UI:NAV-SCRIPT-->', () => NAV_SCRIPT)
    .replace('/*UI:ICONS*/null', () => ICONS_JSON);
}

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const FILES: Record<string, { type: string; body: Buffer; etag?: string }> = {
  '/ui/theme.css': { type: 'text/css; charset=utf-8', body: readFileSync(here('./theme.css')) },
  '/ui/logo.svg': { type: 'image/svg+xml', body: readFileSync(here('./logo.svg')) },
  '/ui/fonts/inter.woff2': { type: 'font/woff2', body: readFileSync(here('./fonts/inter.woff2')) },
  '/ui/fonts/oxanium.woff2': { type: 'font/woff2', body: readFileSync(here('./fonts/oxanium.woff2')) },
};

for (const f of Object.values(FILES)) f.etag = createHash('sha1').update(f.body).digest('hex').slice(0, 12);

/**
 * A static file's URL with its content hash, e.g. /ui/theme.css?v=1a2b3c.
 * A new release changes the URL, so browsers never pair new pages with a
 * stylesheet cached from an older one.
 */
export function asset(p: string): string {
  const f = FILES[p];
  return f ? `${p}?v=${f.etag}` : p;
}

/** Serves /ui/* static files. Returns false for any other URL. */
export function handleUi(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const url = new URL(req.url ?? '/', 'http://x');
  const p = url.pathname;
  if (!p.startsWith('/ui/')) return false;
  const f = FILES[p];
  if (!f) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
    return true;
  }
  // Hashed URLs can be kept for good; anything else is checked every time.
  const cache = url.searchParams.get('v') === f.etag ? 'public, max-age=31536000, immutable' : 'no-cache';
  const etag = `"${f.etag}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': cache });
    res.end();
    return true;
  }
  res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': f.body.length, 'Cache-Control': cache, ETag: etag });
  res.end(req.method === 'HEAD' ? undefined : f.body);
  return true;
}
