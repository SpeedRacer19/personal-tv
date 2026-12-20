// GET /system: a readable view of /status (voice, AI, Tunarr, clip counts,
// last pass, programmer) with a button for POST /generate. /status itself
// stays plain JSON for scripts and health checks.

import { escapeHtml, ICONS_JSON, page, type Brand } from './ui/shell.js';

export function systemHtml(brand: Brand): string {
  const body = `
<div class="stats" id="stats"></div>
<div id="banners"></div>
<div class="two">
  <section class="card card-pad"><h2 class="section-title">Station</h2><dl class="kv" id="station"></dl></section>
  <section class="card card-pad"><h2 class="section-title">Last clip pass</h2><dl class="kv" id="pass"></dl></section>
  <section class="card card-pad"><h2 class="section-title">Programmer</h2><dl class="kv" id="prog"></dl></section>
  <section class="card card-pad"><h2 class="section-title">Raw status <a href="/status" style="margin-left:auto;font-weight:500;letter-spacing:0;text-transform:none">Open JSON</a></h2><pre class="raw" id="raw"></pre></section>
</div>`;
  const script = `<script>
const $ = (s) => document.querySelector(s);
const ICONS = ${ICONS_JSON};
const fmt = (t) => t ? new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
const KIND = { 'station-id': 'Station IDs', commercial: 'Fake commercials', promo: 'Promos' };
function node(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function stat(icon, tone, label, value, sub) {
  const c = node('div', 'card stat tone-' + tone);
  const w = node('div');
  w.append(node('div', 'lbl', label), node('div', 'val' + (String(value).length > 12 ? ' small' : ''), value), sub ? node('div', 'sub', sub) : '');
  const ico = node('div', 'ico');
  ico.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[icon] || '') + '</svg>';
  c.append(w, ico); return c;
}
function kv(el, rows) {
  el.replaceChildren(...rows.filter(Boolean).flatMap(([k, v]) => [node('dt', '', k), node('dd', '', v == null || v === '' ? '—' : String(v))]));
}
async function load() {
  let s;
  try {
    const r = await fetch('/status');
    s = await r.json();
  } catch (e) {
    $('#banners').replaceChildren(node('div', 'banner bad', 'Could not read /status: ' + e.message));
    return;
  }
  const clips = Object.keys(KIND).map((k) => (s.clips[k] || 0) + ' / ' + (s.caps[k] ?? '?'));
  const p0 = s.lastPass;
  const synced = p0 && p0.tunarr.synced;
  const total = Object.keys(KIND).reduce((n, k) => n + (s.clips[k] || 0), 0);
  $('#stats').replaceChildren(
    stat('tower', s.tunarr === 'off' ? 'idle' : !p0 ? 'idle' : synced ? 'ok' : 'warn', 'Tunarr',
      s.tunarr === 'off' ? 'Sync off' : !p0 ? 'Waiting' : synced ? 'Synced' : 'Not synced',
      s.tunarr === 'off' ? 'Clips are not sent to Tunarr' : (p0 && !synced && p0.tunarr.error) || s.tunarr),
    stat('bot', /template/i.test(s.llm) ? 'idle' : 'ok', 'Writer', /template/i.test(s.llm) ? 'Templates' : 'AI', s.llm),
    stat('mic', /^none/i.test(s.tts) ? 'idle' : 'ok', 'Voice', /^none/i.test(s.tts) ? 'Off' : 'On', s.tts),
    stat('film', s.passRunning ? 'warn' : !p0 ? 'idle' : p0.failures.length ? 'warn' : 'ok', 'Clips on air', String(total),
      s.passRunning ? 'Making clips now…' : p0 ? p0.made.length + ' made, ' + p0.failures.length + ' failed · ' + fmt(p0.startedAt) : 'No pass yet'));
  kv($('#station'), [['Name', s.station], ['Host', s.host], ...Object.keys(KIND).map((k, i) => [KIND[k], clips[i] + ' kept'])]);
  const p = s.lastPass;
  kv($('#pass'), p ? [
    ['Started', fmt(p.startedAt)], ['Made', p.made.length], ['Removed', p.pruned],
    ['Tunarr sync', p.tunarr.synced ? 'Synced' : (p.tunarr.error || 'Not synced')],
    ...p.failures.slice(0, 5).map((f) => ['Failure', f]),
  ] : [['Status', 'No pass yet']]);
  const g = s.programmer;
  kv($('#prog'), [
    ['Scheduled rebuilds', g.enabled ? 'On' : 'Off'], ['Picks with', g.ai || 'Built-in rules'],
    ['Managed channels', g.channels.length],
    ['Last check', g.lastTick ? fmt(g.lastTick.at) : 'Not yet'],
    g.lastTick && g.lastTick.errors.length ? ['Errors', g.lastTick.errors.join('; ')] : null,
  ]);
  $('#raw').textContent = JSON.stringify(s, null, 2);
}
const gen = $('#generate');
gen.addEventListener('click', async () => {
  gen.disabled = true;
  $('#gen-status').textContent = 'Making clips…';
  try {
    const r = await fetch('/generate', { method: 'POST' });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    $('#gen-status').textContent = j.made.length + ' made, ' + j.failures.length + ' failed';
  } catch (e) {
    $('#gen-status').textContent = 'Failed: ' + e.message;
  } finally {
    gen.disabled = false;
    load();
  }
});
load();
setInterval(load, 30000);
</script>`;
  return page({
    title: 'System Overview',
    sub: 'Tunarr sync, the writer and voice, and the clips on air.',
    active: 'system',
    brand,
    actions: `<span class="status" id="gen-status"></span><button class="primary" id="generate" title="Run a clip pass now (POST /generate)">Make clips now</button>`,
    body: body + `<p class="hint" style="margin-top:20px">${escapeHtml(brand.name)} AI host. Refreshes every 30 seconds.</p>`,
    script,
  });
}
