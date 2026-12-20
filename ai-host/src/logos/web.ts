// The Logos page and its API, on the status port.
//   GET  /logos                          the page
//   GET  /api/logos                      channels, their icons and logo settings
//   PUT  /api/logos/settings             { publicUrl }
//   PUT  /api/logos/channels/:id         { mode, theme, label }
//   POST /api/logos/channels/:id/apply   draw, upload and set it as the icon now
//   POST /api/logos/run                  give every "auto" channel its logo now
//   GET  /api/logos/channels/:id/preview.png?theme=&label=&size=
//   GET  /api/logos/channels/:id/download.png   full-size PNG

import type http from 'node:http';
import { escapeHtml, page, type Brand } from '../ui/shell.js';
import { slug, themeChoices, type LogoService } from './index.js';

function send(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new Error('request too large');
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

export function logoRoutes(logos: LogoService, brand: Brand) {
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;
    if (req.method === 'GET' && p === '/logos') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(logosHtml(brand));
      return true;
    }
    if (!p.startsWith('/api/logos')) return false;
    try {
      if (req.method === 'GET' && p === '/api/logos') {
        send(res, 200, { ...(await logos.list()), themes: themeChoices(), lastRunAt: logos.lastRunAt, lastError: logos.lastError });
        return true;
      }
      if (req.method === 'PUT' && p === '/api/logos/settings') {
        const body = (await readJson(req)) as { publicUrl?: unknown };
        await logos.setPublicUrl(String(body.publicUrl ?? ''));
        send(res, 200, { publicUrl: logos.publicUrl() });
        return true;
      }
      if (req.method === 'POST' && p === '/api/logos/run') {
        send(res, 200, await logos.tick());
        return true;
      }
      const m = p.match(/^\/api\/logos\/channels\/([\w-]+)(?:\/(apply|preview\.png|download\.png))?$/);
      if (m) {
        const id = m[1]!;
        const action = m[2];
        if (req.method === 'PUT' && !action) {
          await logos.update(id, await readJson(req));
          send(res, 200, { ok: true });
          return true;
        }
        if (req.method === 'POST' && action === 'apply') {
          send(res, 200, await logos.apply(id));
          return true;
        }
        if (req.method === 'GET' && (action === 'preview.png' || action === 'download.png')) {
          const q = url.searchParams;
          const size = action === 'download.png' ? 512 : Math.min(512, Math.max(64, Number(q.get('size')) || 256));
          const png = await logos.preview(id, { theme: q.has('theme') ? q.get('theme')! : undefined, label: q.has('label') ? q.get('label')! : undefined }, size);
          const ch = await logos.channel(id);
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store',
            ...(action === 'download.png' ? { 'Content-Disposition': `attachment; filename="logo-${ch?.number ?? ''}-${slug(ch?.name ?? 'channel')}.png"` } : {}),
          });
          res.end(png);
          return true;
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (err) {
      send(res, 400, { error: (err as Error).message });
    }
    return true;
  };
}

function logosHtml(brand: Brand): string {
  const body = `
<p class="hint lead">Each channel gets a logo in the ${escapeHtml(brand.name)} look, set as its icon in Tunarr so it shows in the Plex and Jellyfin guide. Channels with no icon get one by themselves, and the Holiday channel's logo changes with the holiday. Channels with an icon you uploaded in Tunarr are left alone unless you press <b>Use this logo</b>.</p>
<div id="banners"></div>
<section class="card card-pad" style="margin-bottom:18px">
  <h2 class="section-title">Tunarr address your TVs use</h2>
  <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px">
    <input id="pub" placeholder="http://192.168.1.10:8000" style="max-width:340px;flex:1">
    <button id="pub-save">Save</button><span class="status" id="pub-status"></span>
  </div>
  <p class="hint">Logos are stored in Tunarr; Plex, Jellyfin and your TVs load them from this address. Use the LAN address and port you open Tunarr's web page with, not the container name.</p>
</section>
<div class="logo-grid" id="grid"><div class="empty">Loading channels from Tunarr…</div></div>`;
  const script = `<script>
const $ = (s) => document.querySelector(s);
function node(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const fmt = (t) => t ? new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
let data = null;
function previewUrl(ch, theme, label) {
  const q = new URLSearchParams({ theme, label, size: '256', t: String(Date.now()) });
  return '/api/logos/channels/' + encodeURIComponent(ch.id) + '/preview.png?' + q;
}
function card(ch) {
  const c = node('section', 'card logo-card ' + (ch.current ? 'tone-ok' : ch.ours ? 'tone-warn' : 'tone-idle'));
  const head = node('div', 'logo-head');
  head.append(node('span', 'num', String(ch.number)), node('span', 'name', ch.name));
  const pill = ch.current ? node('span', 'pill on', 'Logo set') : ch.ours ? node('span', 'pill', 'Update waiting') : ch.icon ? node('span', 'pill', 'Your own icon') : node('span', 'pill', 'No icon yet');
  pill.style.marginLeft = 'auto';
  head.append(pill);

  const pics = node('div', 'logo-pics');
  const nowBox = node('figure', 'logo-pic');
  if (ch.icon) { const im = new Image(); im.src = ch.icon; im.alt = ''; im.addEventListener('error', () => { im.replaceWith(node('div', 'logo-none', 'Can\\'t load: ' + ch.icon)); }); nowBox.append(im); }
  else nowBox.append(node('div', 'logo-none', 'Tunarr default'));
  nowBox.append(node('figcaption', '', 'In Tunarr now'));
  const newBox = node('figure', 'logo-pic');
  const img = new Image(); img.alt = 'New logo for ' + ch.name;
  newBox.append(img, node('figcaption', '', 'New logo'));
  pics.append(nowBox, newBox);

  const row = node('div', 'logo-fields');
  const sel = node('select');
  const autoOpt = node('option', '', 'Auto (' + ch.themeLabel + ')'); autoOpt.value = '';
  sel.append(autoOpt, ...data.themes.map((t) => { const o = node('option', '', t.label); o.value = t.id; return o; }));
  sel.value = ch.pickedTheme;
  const lab = node('input'); lab.placeholder = ch.name; lab.value = ch.label; lab.maxLength = 40;
  const l1 = node('label', 'fld'); l1.append(node('span', '', 'Theme'), sel);
  const l2 = node('label', 'fld'); l2.append(node('span', '', 'Text on logo'), lab);
  row.append(l1, l2);
  const refresh = () => { img.src = previewUrl(ch, sel.value, lab.value); };
  let t; sel.addEventListener('change', refresh); lab.addEventListener('input', () => { clearTimeout(t); t = setTimeout(refresh, 350); });
  refresh();

  const acts = node('div', 'actions');
  const keep = node('label', 'check'); const cb = node('input'); cb.type = 'checkbox'; cb.checked = ch.mode === 'auto';
  keep.append(cb, node('span', '', 'Keep updated'));
  keep.title = 'Redraw this logo when the channel is renamed, its theme changes, or (Holiday channel) the holiday changes.';
  const apply = node('button', 'primary', 'Use this logo');
  const dl = node('a', 'btn', 'Download'); dl.href = '/api/logos/channels/' + encodeURIComponent(ch.id) + '/download.png';
  const st = node('span', 'status', ch.pushedAt ? 'Set ' + fmt(ch.pushedAt) : '');
  const save = () => api('PUT', '/api/logos/channels/' + encodeURIComponent(ch.id), { theme: sel.value, label: lab.value.trim(), mode: cb.checked ? 'auto' : 'off' });
  cb.addEventListener('change', () => save().then(() => { st.textContent = cb.checked ? 'Will keep this logo updated' : 'Won\\'t change this icon'; st.className = 'status'; }, (e) => { st.textContent = e.message; st.className = 'status bad'; }));
  dl.addEventListener('click', () => { const q = new URLSearchParams({ theme: sel.value, label: lab.value }); dl.href = '/api/logos/channels/' + encodeURIComponent(ch.id) + '/download.png?' + q; });
  apply.addEventListener('click', async () => {
    apply.disabled = true; st.className = 'status'; st.textContent = 'Sending to Tunarr…';
    try {
      await save();
      await api('POST', '/api/logos/channels/' + encodeURIComponent(ch.id) + '/apply');
      st.textContent = 'Set. Refresh the guide in Plex to see it.';
      load();
    } catch (e) { st.textContent = e.message; st.className = 'status bad'; }
    finally { apply.disabled = false; }
  });
  acts.append(apply, dl, keep, st);
  if (ch.holiday !== null) row.append(node('p', 'hint', ch.holiday ? 'Holiday channel: the logo follows the holiday on air.' : 'Holiday channel: no holiday on air right now.'));
  c.append(head, pics, row, acts);
  return c;
}
async function load() {
  try {
    data = await api('GET', '/api/logos');
  } catch (e) {
    $('#grid').replaceChildren(node('div', 'empty', 'Could not read channels from Tunarr: ' + e.message));
    return;
  }
  if (document.activeElement !== $('#pub')) $('#pub').value = data.publicUrl;
  const b = [];
  if (!data.publicUrl) b.push(node('div', 'banner', 'Enter the Tunarr address your TVs use (for example http://192.168.1.10:8000) so logos can be set.'));
  if (data.lastError && data.publicUrl) b.push(node('div', 'banner bad', 'Last logo update: ' + data.lastError));
  $('#banners').replaceChildren(...b);
  $('#grid').replaceChildren(...(data.channels.length ? data.channels.map(card) : [node('div', 'empty', 'Tunarr has no channels yet.')]));
}
$('#pub-save').addEventListener('click', async () => {
  try { await api('PUT', '/api/logos/settings', { publicUrl: $('#pub').value }); $('#pub-status').textContent = 'Saved'; $('#pub-status').className = 'status'; load(); }
  catch (e) { $('#pub-status').textContent = e.message; $('#pub-status').className = 'status bad'; }
});
const run = $('#run');
run.addEventListener('click', async () => {
  run.disabled = true; $('#run-status').textContent = 'Making logos…';
  try {
    const r = await api('POST', '/api/logos/run');
    $('#run-status').textContent = r.applied.length + ' set' + (r.errors.length ? ', ' + r.errors.length + ' failed' : '');
  } catch (e) { $('#run-status').textContent = 'Failed: ' + e.message; }
  finally { run.disabled = false; load(); }
});
load();
</script>`;
  return page({
    title: 'Logos',
    active: 'logos',
    brand,
    actions: `<span class="status" id="run-status"></span><button class="primary" id="run" title="Give every channel set to Keep updated its logo now">Make missing logos</button>`,
    body,
    script,
  });
}
