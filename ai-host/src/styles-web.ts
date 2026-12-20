// The clip styles page and its JSON API:
//   GET    /styles                      the page
//   GET    /api/styles                  styles, settings, looks, voices
//   POST   /api/styles                  add a style ({kind, name, ...}; the id is made from the name)
//   PUT    /api/styles/:id              save a style
//   DELETE /api/styles/:id              delete a custom style, or reset a built-in one
//   PUT    /api/styles-settings         house rules and ad length for all fake commercials
//   POST   /api/styles/:id/sample       write a script in this style (no voice, no video)
//   POST   /api/styles/:id/test         make a real clip in this style now
//   POST   /api/clips/replace           {kind}: delete every clip of a kind and make new ones

import type http from 'node:http';
import { KINDS, LOOKS, VOICE_ROLES, newStyleId } from './clipstyles.js';
import type { Station } from './station.js';
import type { ClipKind } from './scripts.js';
import { page, type Brand } from './ui/shell.js';

function send(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new Error('request too large');
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : undefined;
}

function overview(station: Station) {
  const st = station.styles;
  return {
    styles: st.all().map((s) => ({ ...s, builtIn: st.isBuiltIn(s.id) })),
    settings: st.settings(),
    maxCommercialSeconds: station.cfg.clips.maxCommercialSeconds,
    looks: Object.entries(LOOKS).map(([id, l]) => ({ id, name: l.name, about: l.about, voice: l.voice })),
    voices: Object.entries(VOICE_ROLES).map(([id, name]) => ({ id, name })),
    llm: station.llm.label,
    clips: Object.fromEntries(KINDS.map((k) => [k, station.store.ofKind(k).length])),
  };
}

export function stylesRoutes(station: Station, brand: Brand) {
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    const p = new URL(req.url ?? '/', 'http://x').pathname;
    if (req.method === 'GET' && (p === '/styles' || p === '/styles/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(stylesHtml(brand));
      return true;
    }
    if (!p.startsWith('/api/styles') && p !== '/api/clips/replace') return false;
    try {
      if (req.method === 'GET' && p === '/api/styles') return send(res, 200, overview(station)), true;
      if (req.method === 'PUT' && p === '/api/styles-settings') return send(res, 200, await station.styles.setSettings(await readBody(req))), true;
      if (req.method === 'POST' && p === '/api/clips/replace') {
        const { kind } = ((await readBody(req)) ?? {}) as { kind?: ClipKind };
        if (!kind || !KINDS.includes(kind)) throw new Error('kind must be commercial, station-id or promo');
        return send(res, 200, { removed: await station.replaceAll(kind) }), true;
      }
      if (req.method === 'POST' && p === '/api/styles') {
        const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
        const id = newStyleId(String(body.name ?? ''), station.styles.all().map((s) => s.id));
        return send(res, 200, await station.styles.put({ ...body, id })), true;
      }
      const m = p.match(/^\/api\/styles\/([a-z0-9-]+)(?:\/(sample|test))?$/);
      if (m) {
        const id = m[1]!;
        if (req.method === 'PUT' && !m[2]) return send(res, 200, await station.styles.put({ ...((await readBody(req)) as object), id })), true;
        if (req.method === 'DELETE' && !m[2]) {
          await station.styles.remove(id);
          return send(res, 200, { ok: true }), true;
        }
        if (req.method === 'POST' && m[2] === 'sample') return send(res, 200, await station.sampleScript(id)), true;
        if (req.method === 'POST' && m[2] === 'test') {
          const made = await station.makeTest(id);
          return send(res, 200, { ...made, url: `/clips/files/${made.file.split('/').map(encodeURIComponent).join('/')}` }), true;
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (err) {
      send(res, 400, { error: (err as Error).message });
    }
    return true;
  };
}

export function stylesHtml(brand: Brand): string {
  const body = `
<p class="hint lead">What the AI host makes between programmes. Each style is a kind of clip: what to write, how it looks and who reads it.
Switch styles on and off, change how often each comes up, edit the writing brief, or add your own. New clips use the styles from the next clip pass.</p>
<div id="banner"></div>
<section class="card card-pad" style="margin-bottom:24px">
  <h2 class="section-title">All fake commercials</h2>
  <div class="grid" style="grid-template-columns:2fr 1fr">
    <div><label for="houseRules">House rules (sent with every ad)</label>
      <textarea id="houseRules" rows="3" placeholder="e.g. Keep it PG. Lots of dad jokes. Nothing about politics."></textarea>
      <div class="hint">Applies to every commercial style, on top of each style's brief.</div></div>
    <div><label for="adSeconds">Ad length</label><select id="adSeconds"></select>
      <div class="hint" id="adSecondsHint"></div></div>
  </div>
  <div class="actions">
    <button class="primary" id="saveSettings">Save</button>
    <button id="replaceAds" title="Deletes every fake commercial on disk and starts making new ones in the current styles">Replace all fake commercials now</button>
    <span class="status" id="settingsStatus"></span>
  </div>
</section>
<div id="kinds"></div>`;

  const script = `<script>
const $ = (s, el = document) => el.querySelector(s);
const KIND_TITLES = { commercial: 'Fake commercials', 'station-id': 'Station IDs', promo: 'Promos' };
const WEIGHTS = [[1, 'Rarely'], [2, 'Now and then'], [3, 'Sometimes'], [5, 'Often'], [8, 'Very often'], [10, 'Most of the time']];
let data = null;
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
}
function field(label, input, hint) {
  return el('div', {}, el('label', { text: label }), input, hint ? el('div', { class: 'hint', text: hint }) : null);
}
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
/** A button that asks to be clicked twice before doing something destructive. */
function twoStep(btn, label, confirmLabel, action) {
  let armed = false, t = null;
  btn.addEventListener('click', async () => {
    if (!armed) { armed = true; btn.textContent = confirmLabel; t = setTimeout(() => { armed = false; btn.textContent = label; }, 4000); return; }
    clearTimeout(t); armed = false; btn.textContent = label;
    await action();
  });
}

function styleCard(s, open) {
  const isAd = s.kind === 'commercial';
  const look = data.looks.find((l) => l.id === s.look);
  const name = el('input', { value: s.name, maxlength: 60 });
  const on = el('input', { type: 'checkbox' }); on.checked = s.enabled;
  const weight = el('select', {}, WEIGHTS.map(([v, t]) => el('option', { value: v, text: t, selected: v === s.weight })));
  if (!WEIGHTS.some(([v]) => v === s.weight)) weight.append(el('option', { value: s.weight, text: 'Custom (' + s.weight + ')', selected: true }));
  const lookSel = isAd ? el('select', {}, data.looks.map((l) => el('option', { value: l.id, text: l.name, selected: l.id === s.look }))) : null;
  const lookHint = el('div', { class: 'hint', text: look ? look.about : '' });
  if (lookSel) lookSel.addEventListener('change', () => { lookHint.textContent = data.looks.find((l) => l.id === lookSel.value)?.about || ''; });
  const voice = el('select', {}, el('option', { value: '', text: isAd ? "The look's own voice" : 'Default voice', selected: !s.voice }),
    data.voices.map((v) => el('option', { value: v.id, text: v.name, selected: v.id === s.voice })));
  const accentOn = el('input', { type: 'checkbox' }); accentOn.checked = !!s.accent;
  const accent = el('input', { type: 'color', value: s.accent || '#e5a00d', style: 'height:38px;padding:2px' });
  const brief = el('textarea', { rows: 5, maxlength: 1500 }); brief.value = s.brief;
  const ideas = el('textarea', { rows: 2, maxlength: 1500, placeholder: 'Optional: products, names or jokes to riff on' }); ideas.value = s.ideas || '';
  const status = el('span', { class: 'status' });
  const out = el('div');
  const values = () => ({
    kind: s.kind, name: name.value.trim(), enabled: on.checked, weight: Number(weight.value), brief: brief.value, ideas: ideas.value,
    look: lookSel ? lookSel.value : undefined, voice: voice.value, accent: !isAd && accentOn.checked ? accent.value : '',
  });
  const save = async () => {
    status.className = 'status'; status.textContent = 'Saving…';
    try { await api('PUT', '/api/styles/' + s.id, values()); status.textContent = 'Saved'; await load(s.id); }
    catch (e) { status.className = 'status bad'; status.textContent = e.message; }
  };
  const sampleBtn = el('button', { text: 'Write a sample', title: 'Ask the writer for one script in this style (no voice or video). Save first to try your edits.' });
  sampleBtn.addEventListener('click', async () => {
    sampleBtn.disabled = true; status.className = 'status'; status.textContent = 'Writing…'; out.replaceChildren();
    try { showScript(out, await api('POST', '/api/styles/' + s.id + '/sample')); status.textContent = data.llm.startsWith('templates') ? 'No AI writer is set up, so this is a built-in script.' : ''; }
    catch (e) { status.className = 'status bad'; status.textContent = e.message; }
    finally { sampleBtn.disabled = false; }
  });
  const testBtn = s.kind === 'promo' ? null : el('button', { text: 'Make a test clip', title: 'Write, voice and render one clip in this style now. It joins the rotation too.' });
  if (testBtn) testBtn.addEventListener('click', async () => {
    testBtn.disabled = true; status.className = 'status'; status.textContent = 'Making a clip… this takes about a minute.'; out.replaceChildren();
    try {
      const r = await api('POST', '/api/styles/' + s.id + '/test');
      out.replaceChildren(el('video', { src: r.url, controls: true, autoplay: true, style: 'width:100%;max-width:720px;margin-top:14px;border-radius:8px;background:#000' }));
      status.textContent = 'Made ' + r.file.split('/').pop() + ' (' + r.seconds + 's)';
    } catch (e) { status.className = 'status bad'; status.textContent = e.message; }
    finally { testBtn.disabled = false; }
  });
  const del = el('button', { class: 'ghost', text: s.builtIn ? 'Reset to built-in' : 'Delete style' });
  twoStep(del, del.textContent, s.builtIn ? 'Click again to reset' : 'Click again to delete', async () => {
    try { await api('DELETE', '/api/styles/' + s.id); await load(); } catch (e) { status.className = 'status bad'; status.textContent = e.message; }
  });

  const summaryLine = isAd ? (look ? look.name + ' · ' : '') + s.brief : s.brief;
  const pill = el('span', { class: 'pill' + (s.enabled ? ' on' : ''), text: s.enabled ? 'On' : 'Off' });
  return el('details', { class: 'card ch', open: open || null, 'data-id': s.id },
    el('summary', {}, el('span', { class: 'chev', text: '›' }), pill, el('span', { class: 'name', text: s.name }), el('span', { class: 'moodline', text: summaryLine })),
    el('div', { class: 'body' },
      el('div', { class: 'grid' },
        field('Name', name),
        field('How often', weight, 'Compared with the other styles that are on.'),
        isAd ? el('div', {}, el('label', { text: 'Look' }), lookSel, lookHint) : el('div', {}, el('label', { text: 'Accent colour' }), el('div', { style: 'display:flex;gap:10px;align-items:center' }, el('label', { class: 'check' }, accentOn, 'Use'), accent)),
        field('Voice', voice, 'TTS_VOICES can change which voice each of these is.'),
        el('div', { style: 'align-self:end' }, el('label', { class: 'check' }, on, 'Make clips in this style')),
      ),
      el('div', { style: 'margin-top:14px' }, field(isAd ? 'Brief: what kind of ad, its era, tropes and joke' : 'Brief: the tone', brief,
        isAd ? 'Name the genre and its real cliches, then the twist that makes it silly. Specific beats random.' : '')),
      el('div', { style: 'margin-top:14px' }, field('Ideas (optional)', ideas, 'The writer may riff on these but is told not to copy them.')),
      el('div', { class: 'actions' },
        el('button', { class: 'primary', text: 'Save', onclick: save }), sampleBtn, testBtn, del, status),
      out,
    ),
  );
}

function showScript(out, sc) {
  const lines = [];
  lines.push(el('div', { class: 'name', text: sc.headline + (sc.subline ? ' — ' + sc.subline : '') }));
  if (sc.beats) lines.push(el('ol', { style: 'margin:10px 0 0 18px;padding:0' }, sc.beats.map((b) => el('li', { style: 'margin:6px 0' },
    el('span', { text: b.say }), b.caption ? el('span', { class: 'hint', style: 'display:block', text: 'On screen: ' + b.caption }) : null))));
  else lines.push(el('p', { text: sc.voiceover }));
  const extra = [sc.offer, sc.contact].filter(Boolean).join(' · ');
  if (extra) lines.push(el('div', { class: 'hint', text: extra }));
  if (sc.smallPrint) lines.push(el('div', { class: 'hint', text: 'Small print: ' + sc.smallPrint }));
  out.replaceChildren(el('div', { class: 'card card-pad', style: 'margin-top:14px;background:var(--field)' }, lines));
}

function addForm(kind) {
  const name = el('input', { placeholder: kind === 'commercial' ? 'e.g. 80s action figure ad' : 'Style name', maxlength: 60 });
  const status = el('span', { class: 'status' });
  const btn = el('button', { text: 'Add style' });
  btn.addEventListener('click', async () => {
    if (!name.value.trim()) { name.focus(); return; }
    try {
      const s = await api('POST', '/api/styles', { kind, name: name.value.trim(), brief: '', look: kind === 'commercial' ? 'infomercial' : undefined });
      await load(s.id);
    } catch (e) { status.className = 'status bad'; status.textContent = e.message; }
  });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') btn.click(); });
  return el('div', { style: 'display:flex;gap:10px;align-items:center;margin:4px 0 32px;max-width:640px' }, name, btn, status);
}

async function load(openId) {
  const openNow = new Set([...document.querySelectorAll('details.ch[open]')].map((d) => d.dataset.id));
  if (openId) openNow.add(openId);
  try { data = await api('GET', '/api/styles'); }
  catch (e) { $('#banner').replaceChildren(el('div', { class: 'banner bad', text: 'Could not load styles: ' + e.message })); return; }
  $('#banner').replaceChildren(data.llm.startsWith('templates')
    ? el('div', { class: 'banner', text: 'No AI writer is set up (LLM_PROVIDER), so clips use the built-in scripts for each style. Briefs and house rules take effect once a writer is set.' }) : '');
  if (!$('#houseRules').dataset.ready) {
    $('#houseRules').value = data.settings.houseRules;
    const sel = $('#adSeconds');
    for (const v of [10, 15, 20, 25, 30, 45, 60]) sel.append(el('option', { value: v, text: v + ' seconds', selected: v === data.settings.commercialSeconds }));
    if (![10, 15, 20, 25, 30, 45, 60].includes(data.settings.commercialSeconds)) sel.append(el('option', { value: data.settings.commercialSeconds, text: data.settings.commercialSeconds + ' seconds', selected: true }));
    $('#adSecondsHint').textContent = 'Longest allowed: ' + data.maxCommercialSeconds + 's (MAX_COMMERCIAL_SECONDS).';
    $('#houseRules').dataset.ready = '1';
  }
  const kinds = $('#kinds');
  kinds.replaceChildren();
  for (const kind of ['commercial', 'station-id', 'promo']) {
    const list = data.styles.filter((s) => s.kind === kind);
    const onCount = list.filter((s) => s.enabled).length;
    kinds.append(el('h2', { class: 'section-title' }, KIND_TITLES[kind] + ' ', el('span', { class: 'count', text: onCount + ' of ' + list.length + ' on' })));
    if (!onCount) kinds.append(el('div', { class: 'hint', style: 'margin:-6px 0 12px', text: kind === 'commercial' ? 'All off: the built-in infomercial style is used.' : 'All off: the default tone is used.' }));
    for (const s of list) kinds.append(styleCard(s, openNow.has(s.id)));
    kinds.append(addForm(kind));
  }
}

$('#saveSettings').addEventListener('click', async () => {
  const st = $('#settingsStatus'); st.className = 'status'; st.textContent = 'Saving…';
  try { await api('PUT', '/api/styles-settings', { houseRules: $('#houseRules').value, commercialSeconds: Number($('#adSeconds').value) }); st.textContent = 'Saved'; }
  catch (e) { st.className = 'status bad'; st.textContent = e.message; }
});
twoStep($('#replaceAds'), 'Replace all fake commercials now', 'Click again: delete them all and make new ones', async () => {
  const st = $('#settingsStatus'); st.className = 'status';
  try { const r = await api('POST', '/api/clips/replace', { kind: 'commercial' }); st.textContent = 'Removed ' + r.removed + '. New ones are being made now (a few per pass; see Clips).'; }
  catch (e) { st.className = 'status bad'; st.textContent = e.message; }
});
load();
</script>`;
  return page({ title: 'Clip styles', sub: 'What kinds of fake commercials, station IDs and promos the AI host makes.', active: 'styles', brand, body, script });
}
