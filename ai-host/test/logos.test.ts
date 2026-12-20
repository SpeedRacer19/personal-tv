// Channel logos: theme picking, rendering, and the push to a fake Tunarr.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TunarrClient } from '../src/tunarr.js';
import { guessTheme, logoSvg, nameLines, svgToPng, HOLIDAY_THEMES } from '../src/logos/art.js';
import { LogoService } from '../src/logos/index.js';

test('themes come from the channel name, then the mood', () => {
  assert.equal(guessTheme('Action').id, 'action');
  assert.equal(guessTheme('All Day Movies').id, 'movies');
  assert.equal(guessTheme('Children').id, 'children');
  assert.equal(guessTheme('Romance').id, 'romance');
  assert.equal(guessTheme('Channel 9', 'spooky haunted houses').id, 'halloween');
  assert.equal(guessTheme('Holiday').id, 'holiday');
  assert.equal(guessTheme('Zzz').id, 'tv');
});

test('long names split over two balanced lines', () => {
  assert.deepEqual(nameLines('All Day Movies'), ['ALL DAY', 'MOVIES']);
  assert.deepEqual(nameLines('Action'), ['ACTION']);
});

test('renders a 512px PNG and escapes the name', () => {
  const svg = logoSvg({ name: 'Tom & Jerry <3', theme: HOLIDAY_THEMES.christmas! });
  assert.match(svg, /TOM &amp;/);
  assert.match(svg, /&lt;3/);
  assert.doesNotMatch(svg, /<3/);
  const png = svgToPng(svg, 128);
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 128);
});

function fakeTunarr() {
  const channels = [
    { id: 'a', name: 'Action', number: 1, icon: { path: '', width: 0, duration: 0, position: 'bottom-right' } },
    { id: 'b', name: 'Testing', number: 2, icon: { path: 'http://x/mine.png', width: 0, duration: 0, position: 'bottom-right' } },
  ] as any[];
  let uploads = 0;
  const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const p = new URL(url).pathname.replace(/^\/api/, '');
    const m = init.method ?? 'GET';
    if (m === 'GET' && p === '/channels') return json(channels);
    if (m === 'POST' && p === '/upload/image') {
      assert.ok(init.body instanceof FormData);
      uploads++;
      return json({ name: `u${uploads}.png`, fileUrl: `http://tunarr:8000/images/uploads/u${uploads}.png` });
    }
    const r = p.match(/^\/channels\/(\w+)$/);
    if (r && m === 'GET') return json({ ...channels.find((c) => c.id === r[1]), programCount: 0 });
    if (r && m === 'PUT') {
      const body = JSON.parse(String(init.body));
      assert.equal(body.programCount, undefined);
      Object.assign(channels.find((c) => c.id === r[1])!, body);
      return json(body);
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { channels, fetchImpl, uploads: () => uploads };
}

test('gives icon-less channels a logo, leaves custom icons, and backs off after a manual change', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'logos-'));
  const fake = fakeTunarr();
  const client = new TunarrClient({ url: 'http://tunarr:8000', user: '', password: '', clipsPath: '/clips', sync: true, promoChannels: [], publicUrl: '' }, fake.fetchImpl);
  const logos = new LogoService(dir, client, null, '', 'http://tunarr:8000');

  // No address TVs can reach yet: nothing is pushed.
  assert.equal((await logos.tick()).applied.length, 0);
  await logos.setPublicUrl('http://192.168.1.10:8010/');

  const r = await logos.tick();
  assert.deepEqual(r.applied, ['Action']);
  assert.equal(fake.channels[0].icon.path, 'http://192.168.1.10:8010/images/uploads/u1.png');
  assert.equal(fake.channels[1].icon.path, 'http://x/mine.png');

  // Up to date: no new upload.
  await logos.tick();
  assert.equal(fake.uploads(), 1);

  // A new theme redraws it.
  await logos.update('a', { theme: 'scifi' });
  await logos.tick();
  assert.equal(fake.uploads(), 2);

  // Someone sets their own icon in Tunarr: it is kept from then on.
  fake.channels[0].icon.path = 'http://x/theirs.png';
  await logos.tick();
  await logos.update('a', { theme: 'horror' });
  await logos.tick();
  assert.equal(fake.channels[0].icon.path, 'http://x/theirs.png');

  // Applying by hand works on any channel and switches it to auto.
  await logos.apply('b');
  assert.match(fake.channels[1].icon.path, /u\d\.png$/);
  const list = await logos.list();
  assert.equal(list.channels.find((c) => c.id === 'b')!.mode, 'auto');
  assert.equal(list.channels.find((c) => c.id === 'b')!.current, true);

  // Settings survive a restart.
  const again = new LogoService(dir, client, null, '', 'http://tunarr:8000');
  await again.load();
  assert.equal(again.publicUrl(), 'http://192.168.1.10:8010');
});
