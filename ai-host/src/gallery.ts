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
import { escapeHtml, icon, page, type Brand } from './ui/shell.js';

const ICON: Record<ClipKind, string> = { 'station-id': 'tower', commercial: 'clapper', promo: 'mic' };

const TITLES: Record<ClipKind, string> = {
  'station-id': 'Station IDs',
  commercial: 'Fake commercials',
  promo: 'Promos',
};

export { escapeHtml };

export function galleryHtml(store: ClipStore, brand: Brand | string, timeZone: string): string {
  const b: Brand = typeof brand === 'string' ? { name: brand, tagline: '' } : brand;
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
  let total = 0;
  const sections = (Object.keys(TITLES) as ClipKind[]).map((kind) => {
    const clips = store.ofKind(kind).slice().sort((a, b) => b.createdAt - a.createdAt);
    total += clips.length;
    const cards = clips
      .map((c) => {
        const src = `/clips/files/${c.file.split('/').map(encodeURIComponent).join('/')}`;
        const name = path.basename(c.file).replace(/\.mp4$/, '');
        const meta = [c.style ?? '', `${c.seconds}s`, fmt.format(c.createdAt), c.expiresAt ? `airs until ${fmt.format(c.expiresAt)}` : '']
          .filter(Boolean)
          .join(' · ');
        return `<figure class="card clip"><video src="${escapeHtml(src)}" controls preload="metadata"></video>` +
          `<figcaption class="cap"><div class="ttl">${escapeHtml(name)}</div><div class="meta">${escapeHtml(meta)}</div>` +
          `<button class="ghost del" data-file="${escapeHtml(c.file)}" title="Delete this clip; a new one is made in the next pass">Delete</button></figcaption></figure>`;
      })
      .join('');
    return `<h2 class="section-title">${icon(ICON[kind], 'i sm')}${TITLES[kind]} <span class="count">${clips.length}</span></h2>` +
      (cards ? `<div class="gallery">${cards}</div>` : '<div class="empty" style="margin-bottom:32px">None yet.</div>');
  });
  return page({
    title: 'Clips',
    sub: 'Station IDs, fake commercials and promos the AI host has made. Tunarr plays them as filler.',
    active: 'clips',
    brand: b,
    actions: `<span class="status">${total} ${total === 1 ? 'clip' : 'clips'}</span>`,
    body: `<p class="hint lead">Change what gets made on <a href="/styles">Clip styles</a>.</p>${sections.join('\n')}`,
    script: DELETE_SCRIPT,
  });
}

const DELETE_SCRIPT = `<script>
document.querySelectorAll('button.del').forEach((b) => {
  let armed = false;
  b.addEventListener('click', async () => {
    if (!armed) { armed = true; b.textContent = 'Click again to delete'; setTimeout(() => { armed = false; b.textContent = 'Delete'; }, 4000); return; }
    b.disabled = true;
    const r = await fetch('/clips/files/' + b.dataset.file.split('/').map(encodeURIComponent).join('/'), { method: 'DELETE' });
    if (r.ok) b.closest('figure').remove(); else { b.disabled = false; b.textContent = 'Failed'; }
  });
});
</script>`;

/** Handles /clips routes. Returns false for any other URL. */
export async function handleGallery(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  store: ClipStore,
  clipsDir: string,
  brand: Brand | string,
  timeZone: string,
  /** Called after a clip is deleted (index.ts re-syncs Tunarr). */
  onChange?: () => void,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://x');
  if (req.method === 'DELETE' && url.pathname.startsWith('/clips/files/')) {
    let rel = '';
    try {
      rel = decodeURIComponent(url.pathname.slice('/clips/files/'.length));
    } catch {
      /* bad escape */
    }
    const rec = store.all().find((r) => r.file === rel);
    if (!rec) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"error":"not found"}');
      return true;
    }
    await store.remove(rec);
    await store.save();
    onChange?.();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    return true;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (url.pathname === '/clips' || url.pathname === '/clips/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : galleryHtml(store, brand, timeZone));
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
