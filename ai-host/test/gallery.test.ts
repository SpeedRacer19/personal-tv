import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { ClipStore } from '../src/store.js';
import { escapeHtml, handleGallery } from '../src/gallery.js';

test('gallery lists clips, serves byte ranges, and refuses unknown paths', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gallery-test-'));
  await mkdir(path.join(dir, 'commercials'), { recursive: true });
  await writeFile(path.join(dir, 'commercials', 'Ad - <Brand> 1.mp4'), '0123456789');
  await writeFile(path.join(dir, 'secret.txt'), 'nope');
  const store = new ClipStore(dir);
  await store.load();
  const server = http.createServer((req, res) => {
    handleGallery(req, res, store, dir, 'Test & TV', 'UTC').then((ok) => {
      if (!ok) { res.writeHead(404); res.end(); }
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const page = await (await fetch(`${base}/clips`)).text();
    assert.match(page, /Test &amp; TV/);
    assert.match(page, /Ad - &lt;Brand&gt; 1/);
    assert.ok(!page.includes('<Brand>'));

    const file = `${base}/clips/files/commercials/${encodeURIComponent('Ad - <Brand> 1.mp4')}`;
    const whole = await fetch(file);
    assert.equal(whole.status, 200);
    assert.equal(await whole.text(), '0123456789');
    const part = await fetch(file, { headers: { Range: 'bytes=2-5' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await part.text(), '2345');

    assert.equal((await fetch(`${base}/clips/files/secret.txt`)).status, 404);
    assert.equal((await fetch(`${base}/clips/files/..%2Fsecret.txt`)).status, 404);
    assert.equal((await fetch(`${base}/clips/files/commercials%2F..%2F..%2Fetc%2Fpasswd`)).status, 404);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('escapeHtml escapes markup characters', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});
