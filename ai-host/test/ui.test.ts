import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { asset, fillShell, handleUi, page } from '../src/ui/shell.js';
import { systemHtml } from '../src/system.js';

const brand = { name: 'Test <TV>', tagline: 'Fine & dandy' };

test('ui serves the stylesheet, logo and fonts, and 404s the rest', async () => {
  const server = http.createServer((req, res) => {
    if (!handleUi(req, res)) { res.writeHead(418); res.end(); }
  });
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const css = await fetch(`${base}/ui/theme.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type')!, /text\/css/);
    assert.match(await css.text(), /--accent/);
    assert.equal((await fetch(`${base}/ui/logo.svg`)).status, 200);
    assert.equal((await fetch(`${base}/ui/fonts/inter.woff2`)).headers.get('content-type'), 'font/woff2');
    assert.equal((await fetch(`${base}/ui/../package.json`)).status, 418);
    assert.equal((await fetch(`${base}/ui/nope.css`)).status, 404);
    assert.equal((await fetch(`${base}/other`)).status, 418);

    // Plain URLs are revalidated; hashed URLs are cached for good; ETags give 304s.
    assert.equal(css.headers.get('cache-control'), 'no-cache');
    const hashed = await fetch(base + asset('/ui/theme.css'));
    assert.match(hashed.headers.get('cache-control')!, /immutable/);
    const again = await fetch(`${base}/ui/theme.css`, { headers: { 'If-None-Match': hashed.headers.get('etag')! } });
    assert.equal(again.status, 304);
  } finally {
    server.close();
  }
});

test('programmer page has every shell marker filled and the brand escaped', () => {
  const raw = readFileSync(new URL('../src/programmer/page.html', import.meta.url), 'utf8');
  const html = fillShell(raw, 'Programmer', 'programmer', brand);
  assert.ok(!html.includes('UI:'), 'a marker was left unfilled');
  assert.match(html, /Test &lt;TV&gt;/);
  assert.match(html, /Fine &amp; dandy/);
  assert.match(html, /href="\/" class="active"/);
  assert.ok(html.includes(`href="${asset('/ui/theme.css')}"`), 'stylesheet URL carries its content hash');
  assert.match(asset('/ui/theme.css'), /\?v=[0-9a-f]{12}$/);
});

test('server-rendered pages mark the active nav item', () => {
  assert.match(page({ title: 'Clips', active: 'clips', brand, body: '' }), /href="\/clips" class="active"/);
  const sys = systemHtml(brand);
  assert.match(sys, /href="\/system" class="active"/);
  assert.match(sys, /id="generate"/);
});
