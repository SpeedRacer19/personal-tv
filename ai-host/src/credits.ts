// The Credits page: thanks to the projects Personal TV builds on, and the
// licenses of everything bundled. Keep in step with CREDITS.md.
//   GET /credits

import type http from 'node:http';
import { escapeHtml, page, type Brand } from './ui/shell.js';

interface Thanks { name: string; url: string; by?: string; role: string; note: string; license: string }
interface Part { name: string; url: string; use: string; license: string }

export const THANKS: Thanks[] = [
  {
    name: 'SUB/WAVE',
    url: 'https://github.com/perminder-klair/subwave',
    by: 'Parminder Klair',
    role: 'The inspiration',
    note: 'The personal AI radio station this whole idea comes from: a persona-driven host, a pluggable LLM, offline voices and template fallbacks. Its Piper wrapper and Piper install block are adapted here, and its voices can speak for this station too.',
    license: 'MIT',
  },
  {
    name: 'homescreen-hero',
    url: 'https://github.com/trentferguson/homescreen-hero',
    by: 'Trent Ferguson',
    role: 'The look',
    note: 'Its clean dashboard, and especially the System Overview with glowing outlines, inspired these pages. Written from scratch here; no code or assets were copied.',
    license: 'MIT',
  },
  {
    name: 'Tunarr',
    url: 'https://github.com/chrisbenincasa/tunarr',
    role: 'The front end',
    note: 'Does the real playout: live channels, the guide, filler slots and the HDHomeRun tuner that Plex and Jellyfin watch. Runs as its own container, unmodified.',
    license: 'zlib',
  },
];

export const PARTS: Part[] = [
  { name: 'Kokoro', url: 'https://huggingface.co/hexgrad/Kokoro-82M', use: 'Voices in the all-in-one image, run by kokoro-onnx', license: 'Apache-2.0 (model), MIT (kokoro-onnx)' },
  { name: 'Piper', url: 'https://github.com/rhasspy/piper', use: 'Built-in offline voice (en_GB-alan-medium)', license: 'MIT' },
  { name: 'FFmpeg', url: 'https://ffmpeg.org', use: 'Clip rendering, run as a separate program', license: 'LGPL/GPL' },
  { name: 'Vercel AI SDK', url: 'https://github.com/vercel/ai', use: 'LLM calls', license: 'Apache-2.0' },
  { name: 'resvg-js', url: 'https://github.com/thx/resvg-js', use: 'Draws channel logos and commercial scenes', license: 'MPL-2.0' },
  { name: 'Lucide', url: 'https://lucide.dev', use: 'Icons on these pages', license: 'ISC' },
  { name: 'Inter and Oxanium', url: 'https://rsms.me/inter/', use: 'Fonts on these pages', license: 'SIL OFL 1.1' },
  { name: 'Bebas Neue', url: 'https://github.com/dharmatype/Bebas-Neue', use: 'Channel logo lettering', license: 'SIL OFL 1.1' },
  { name: 'Bungee, Anton, Bangers, Pacifico, Righteous, Poppins, Cinzel, Abril Fatface, Press Start 2P', url: 'https://github.com/google/fonts', use: 'Fake commercial artwork', license: 'SIL OFL 1.1' },
  { name: 'DejaVu fonts', url: 'https://dejavu-fonts.github.io', use: 'On-screen text in clips', license: 'Bitstream Vera derivative' },
];

const MIT_SUBWAVE = `MIT License

Copyright (c) 2026 Parminder Klair

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const ISC_LUCIDE = `ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

const link = (url: string, text: string) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;

export function creditsHtml(brand: Brand): string {
  const thanks = THANKS.map(
    (t) => `<div class="card card-pad credit">
  <div class="credit-role">${escapeHtml(t.role)}</div>
  <h3>${link(t.url, t.name)}</h3>
  ${t.by ? `<div class="credit-by">by ${escapeHtml(t.by)}</div>` : ''}
  <p>${escapeHtml(t.note)}</p>
  <div class="credit-foot"><span class="pill">${escapeHtml(t.license)}</span>${link(t.url, 'Visit project')}</div>
</div>`,
  ).join('\n');
  const rows = PARTS.map((p) => `<tr><td>${link(p.url, p.name)}</td><td>${escapeHtml(p.use)}</td><td>${escapeHtml(p.license)}</td></tr>`).join('');
  const notice = (title: string, text: string) =>
    `<details class="card notice"><summary>${escapeHtml(title)}</summary><pre>${escapeHtml(text)}</pre></details>`;
  const body = `<style>
.credits-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 18px; margin-bottom: 8px; }
.credit { display: flex; flex-direction: column; }
.credit h3 { margin: 4px 0 2px; font-size: 20px; }
.credit p { color: var(--dim); line-height: 1.55; margin: 12px 0 16px; }
.credit-role { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .1em; color: var(--accent); }
.credit-by { color: var(--dimmer); font-size: 13px; }
.credit-foot { margin-top: auto; display: flex; justify-content: space-between; align-items: center; }
.credit .pill { font-size: 12px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border, rgba(255,255,255,.15)); color: var(--dim); }
.notice { margin-bottom: 12px; }
.notice > summary { cursor: pointer; padding: 14px 18px; font-weight: 600; }
.notice pre { white-space: pre-wrap; margin: 0; padding: 0 18px 18px; font-size: 12px; color: var(--dim); }
</style>
<p class="hint lead">${escapeHtml(brand.name)} stands on the shoulders of some excellent projects. Thank you to everyone who builds and shares them. Please check them out.</p>
<div class="credits-grid">
${thanks}
</div>
<h2 class="sec">Also built with</h2>
<div class="card"><table><thead><tr><th>Project</th><th>Used for</th><th>License</th></tr></thead><tbody>${rows}</tbody></table></div>
<h2 class="sec">License notices</h2>
${notice('SUB/WAVE (MIT)', MIT_SUBWAVE)}
${notice('Lucide (ISC)', ISC_LUCIDE)}
<p class="hint">The full list is in CREDITS.md in the ${link('https://github.com/SpeedRacer19/personal-tv', 'project repository')}.</p>`;
  return page({ title: 'Credits', sub: 'Thanks and licenses', active: 'credits', brand, body });
}

export function creditsRoutes(brand: Brand) {
  return (req: http.IncomingMessage, res: http.ServerResponse): boolean => {
    if (req.method !== 'GET' || (req.url ?? '').split('?')[0] !== '/credits') return false;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(creditsHtml(brand));
    return true;
  };
}
