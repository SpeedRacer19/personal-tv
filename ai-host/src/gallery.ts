// A small preview page for the clips the host has made:
//   GET /clips               gallery, newest first, grouped by kind
//   GET /clips/files/<file>  the clip itself (only files the store knows about)
// Kept off "/" so it can sit beside other pages on the same port.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import type { ClipStore } from './store.js';
import type { ClipKind } from './scripts.js';

const TITLES: Record<ClipKind, string> = {
  'station-id': 'Station IDs',
  commercial: 'Fake commercials',
  promo: 'Promos',
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function galleryHtml(store: ClipStore, stationName: string, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
  const sections = (Object.keys(TITLES) as ClipKind[]).map((kind) => {
    const clips = store.ofKind(kind).slice().sort((a, b) => b.createdAt - a.createdAt);
    const cards = clips
      .map((c) => {
        const src = `/clips/files/${c.file.split('/').map(encodeURIComponent).join('/')}`;
        const name = path.basename(c.file).replace(/\.mp4$/, '');
        const meta = [`${c.seconds}s`, fmt.format(c.createdAt), c.expiresAt ? `airs until ${fmt.format(c.expiresAt)}` : '']
          .filter(Boolean)
          .join(' · ');
        return `<figure><video src="${escapeHtml(src)}" controls preload="metadata"></video>` +
          `<figcaption><b>${escapeHtml(name)}</b><br><span>${escapeHtml(meta)}</span></figcaption></figure>`;
      })
      .join('');
    return `<h2>${TITLES[kind]} <small>(${clips.length})</small></h2>` +
      (cards ? `<div class="grid">${cards}</div>` : '<p class="empty">None yet.</p>');
  });
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(stationName)} · clips</title>
<style>
  body { font: 15px/1.4 system-ui, sans-serif; margin: 0; padding: 24px; background: #111; color: #eee; }
  h1 { margin: 0 0 4px; } h2 { margin: 32px 0 12px; } small, span, .empty { color: #999; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }
  figure { margin: 0; background: #1c1c1c; border-radius: 8px; overflow: hidden; }
  video { width: 100%; aspect-ratio: 16 / 9; background: #000; display: block; }
  figcaption { padding: 8px 10px; word-break: break-word; }
  a { color: #7cc4ff; }
</style></head><body>
<h1>${escapeHtml(stationName)}</h1>
<p>Clips the AI host has made. Tunarr plays them as filler. <a href="/status">Status</a></p>
${sections.join('\n')}
</body></html>`;
}

/** Handles /clips routes. Returns false for any other URL. */
export async function handleGallery(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  store: ClipStore,
  clipsDir: string,
  stationName: string,
  timeZone: string,
): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/clips' || url.pathname === '/clips/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : galleryHtml(store, stationName, timeZone));
    return true;
  }
  if (!url.pathname.startsWith('/clips/files/')) return false;

  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname.slice('/clips/files/'.length));
  } catch {
    rel = '';
  }
  // Only serve files the store tracks, so nothing else on disk is reachable.
  const rec = store.all().find((r) => r.file === rel);
  if (!rec) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
    return true;
  }
  const file = path.join(clipsDir, rec.file);
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
    return true;
  }

  const headers: Record<string, string | number> = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0;
  let end = size - 1;
  let code = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(size - 1, Number(range[2]));
    } else {
      start = Math.max(0, size - Number(range[2]));
    }
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return true;
    }
    code = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(code, headers);
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  createReadStream(file, { start, end }).pipe(res);
  return true;
}
