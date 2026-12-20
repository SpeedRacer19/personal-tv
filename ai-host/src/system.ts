// GET /system: a readable view of /status (voice, AI, Tunarr, clip counts,
// last pass, programmer) with a button for POST /generate. /status itself
// stays plain JSON for scripts and health checks.

import { escapeHtml, ICONS_JSON, page, type Brand } from './ui/shell.js';

export function systemHtml(brand: Brand): string {
  const body = `
<div class="stats" id="stats"></div>
<div id="banners"></div>
<section class="card card-pad health" id="health">
  <h2 class="section-title">Health checks <span class="count" id="hc-count"></span></h2>
  <p class="hint lead">Looks for the setup problems that stop channels from playing: Tunarr's address and transcode folder, the clips folder, tuners and the DVR in Plex, logo links, the voice and the AI writer. It only reads; nothing is changed.</p>
  <div id="hc-problems" class="hc-list"></div>
  <details id="hc-fine-wrap" hidden><summary id="hc-fine-sum"></summary><div id="hc-fine" class="hc-list"></div></details>
  <div class="actions">
    <button id="hc-run" type="button" title="Run the checks again (GET /health/checks?refresh=1)">Check again</button>
    <span class="status" id="hc-status">Checking…</span>
  </div>
</section>
<section class="card card-pad tokens" id="tokens">
  <h2 class="section-title">AI token limits</h2>
  <p class="hint lead">Keep paid or metered AI APIs within a budget. When a limit is reached, clips use the built-in scripts and the programmer uses its built-in rules until the day or month resets. Tokens count what is sent plus what comes back. 0 means no limit.</p>
  <div id="tok-banner"></div>
  <div class="meters" id="tok-meters"></div>
  <form id="tok-form" class="grid">
    <div><label for="tok-daily">Tokens per day</label><input id="tok-daily" name="dailyTokens" type="number" min="0" step="1000" inputmode="numeric"><div class="hint">Resets at midnight, station time.</div></div>
    <div><label for="tok-monthly">Tokens per month</label><input id="tok-monthly" name="monthlyTokens" type="number" min="0" step="10000" inputmode="numeric"><div class="hint">Resets on the 1st.</div></div>
    <div><label for="tok-reply">Longest reply (tokens)</label><input id="tok-reply" name="maxOutputTokens" type="number" min="0" step="100" inputmode="numeric"><div class="hint">0 = provider default. Keep 1500+ for the programmer; thinking models need more.</div></div>
  </form>
  <div class="actions">
    <button class="primary" id="tok-save" type="submit" form="tok-form">Save limits</button>
    <button id="tok-reset" type="button" title="Forget the limits saved here and use LLM_DAILY_TOKEN_LIMIT, LLM_MONTHLY_TOKEN_LIMIT and LLM_MAX_OUTPUT_TOKENS">Use container settings</button>
    <span class="status" id="tok-status"></span>
  </div>
</section>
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
const n = (x) => Number(x || 0).toLocaleString();
const PURPOSE = { clips: 'Clip scripts', programmer: 'Lineup picks', intros: 'Feature intros' };
let tokDirty = false;
function meter(label, used, limit, sub) {
  const c = node('div', 'meter');
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const top = node('div', 'meter-top');
  top.append(node('span', 'lbl', label), node('span', 'val', n(used) + (limit > 0 ? ' / ' + n(limit) : '') + ' tokens'));
  const bar = node('div', 'bar' + (pct >= 100 ? ' full' : pct >= 80 ? ' high' : ''));
  const fill = node('div'); fill.style.width = (limit > 0 ? pct : 0) + '%'; bar.append(fill);
  c.append(top, bar, node('div', 'hint', limit > 0 ? pct + '% used' + (sub ? ' · ' + sub : '') : 'No limit' + (sub ? ' · ' + sub : '')));
  return c;
}
function showTokens(u) {
  const l = u.limits;
  const today = u.today, month = u.month;
  const banners = [];
  if (!u.active) banners.push(node('div', 'banner', 'No AI writer is set up (LLM_PROVIDER), so no tokens are used. Limits apply once one is.'));
  if (u.blocked) banners.push(node('div', 'banner bad', 'Paused: ' + u.blocked + '. Using built-in scripts and rules until it resets.'));
  $('#tok-banner').replaceChildren(...banners);
  const parts = Object.entries(month.by || {}).filter(([, t]) => t.input + t.output > 0 || t.skipped > 0)
    .map(([p, t]) => (PURPOSE[p] || p) + ' ' + n(t.input + t.output) + (t.skipped ? ' (' + t.skipped + ' skipped)' : ''));
  $('#tok-meters').replaceChildren(
    meter('Today', today.total, l.dailyTokens, today.calls + ' calls' + (today.skipped ? ', ' + today.skipped + ' skipped' : '')),
    meter('This month', month.total, l.monthlyTokens, parts.join(' · ') || month.calls + ' calls'));
  if (!tokDirty) {
    $('#tok-daily').value = l.dailyTokens;
    $('#tok-monthly').value = l.monthlyTokens;
    $('#tok-reply').value = l.maxOutputTokens;
  }
  $('#tok-reset').hidden = !u.fromPage;
  $('#tok-status').textContent = u.fromPage ? 'Saved on this page' : 'From container settings';
}
async function loadTokens() {
  try {
    const r = await fetch('/llm-usage');
    showTokens(await r.json());
  } catch (e) {
    $('#tok-status').textContent = 'Could not read usage: ' + e.message;
  }
}
$('#tok-form').addEventListener('input', () => { tokDirty = true; });
async function saveTokens(body) {
  const btn = $('#tok-save');
  btn.disabled = true;
  $('#tok-status').textContent = 'Saving…';
  try {
    const r = await fetch('/llm-usage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    tokDirty = false;
    showTokens(j);
    $('#tok-status').textContent = 'Saved';
  } catch (e) {
    $('#tok-status').textContent = 'Failed: ' + e.message;
  } finally {
    btn.disabled = false;
  }
}
$('#tok-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  saveTokens({ dailyTokens: $('#tok-daily').value, monthlyTokens: $('#tok-monthly').value, maxOutputTokens: $('#tok-reply').value });
});
$('#tok-reset').addEventListener('click', () => saveTokens({ reset: true }));
const HC_ORDER = { bad: 0, warn: 1, info: 2, ok: 3, skip: 4 };
const HC_WORD = { bad: 'Problem', warn: 'Check', info: 'Note', ok: 'OK', skip: 'Skipped' };
function hcRow(c) {
  const r = node('div', 'hc hc-' + c.status);
  const head = node('div', 'hc-head');
  head.append(node('span', 'dot ' + ({ ok: 'on', warn: 'warn', bad: 'err' }[c.status] || '')), node('span', 'hc-area', c.area), node('span', 'hc-title', c.title), node('span', 'pill' + (c.status === 'ok' ? ' on' : c.status === 'bad' ? ' err' : ''), HC_WORD[c.status] || c.status));
  r.append(head, node('div', 'hc-detail', c.detail));
  if (c.fix && c.status !== 'ok') { const f = node('div', 'hc-fix'); f.append(node('b', '', 'Fix: '), document.createTextNode(c.fix)); r.append(f); }
  return r;
}
async function loadHealth(force) {
  const btn = $('#hc-run');
  btn.disabled = true;
  $('#hc-status').textContent = 'Checking…';
  try {
    const r = await fetch('/health/checks' + (force ? '?refresh=1' : ''));
    const h = await r.json();
    if (!r.ok) throw new Error(h.error || r.statusText);
    const checks = h.checks.slice().sort((a, b) => HC_ORDER[a.status] - HC_ORDER[b.status]);
    const problems = checks.filter((c) => c.status === 'bad' || c.status === 'warn' || c.status === 'info');
    const fine = checks.filter((c) => c.status === 'ok' || c.status === 'skip');
    $('#hc-problems').replaceChildren(...(problems.length ? problems.map(hcRow) : [node('div', 'hc-allgood', 'Everything checked looks fine.')]));
    $('#hc-fine').replaceChildren(...fine.map(hcRow));
    $('#hc-fine-wrap').hidden = !fine.length;
    $('#hc-fine-sum').textContent = h.summary.ok + ' passed' + (h.summary.skip ? ', ' + h.summary.skip + ' skipped' : '');
    const card = $('#health');
    card.classList.remove('tone-ok', 'tone-warn', 'tone-bad');
    card.classList.add('tone-' + h.overall);
    $('#hc-count').textContent = h.summary.bad ? h.summary.bad + ' problem' + (h.summary.bad > 1 ? 's' : '') : h.summary.warn ? h.summary.warn + ' to check' : 'All good';
    $('#hc-status').textContent = 'Checked ' + fmt(h.checkedAt);
  } catch (e) {
    $('#hc-status').textContent = 'Could not run the checks: ' + e.message;
  } finally {
    btn.disabled = false;
  }
}
$('#hc-run').addEventListener('click', () => loadHealth(true));
load();
loadTokens();
loadHealth(false);
setInterval(() => { load(); loadTokens(); }, 30000);
setInterval(() => loadHealth(false), 120000);
</script>`;
  return page({
    title: 'System Overview',
    sub: 'Health checks, Tunarr sync, the writer and voice, and the clips on air.',
    active: 'system',
    brand,
    actions: `<span class="status" id="gen-status"></span><button class="primary" id="generate" title="Run a clip pass now (POST /generate)">Make clips now</button>`,
    body: body + `<p class="hint" style="margin-top:20px">${escapeHtml(brand.name)} AI host. Refreshes every 30 seconds.</p>`,
    script,
  });
}
