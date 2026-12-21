import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clipSeconds, probeDuration, renderClip, run, wrap } from '../src/render.js';
import { loadConfig } from '../src/config.js';
import { FAKE_PRODUCTS, templates } from '../src/scripts.js';
import { makeBed } from '../src/music.js';
import { builtInStyle } from '../src/clipstyles.js';

test('clipSeconds keeps each kind within its limits', () => {
  assert.equal(clipSeconds('station-id', 0, 30), 7);
  assert.equal(clipSeconds('station-id', 40, 30), 12);
  assert.equal(clipSeconds('commercial', 50, 30), 30);
  assert.equal(clipSeconds('promo', 8, 30), 9.6);
});

test('wrap splits long lines and caps at three', () => {
  assert.equal(wrap('aaa bbb ccc ddd', 7), 'aaa bbb\nccc ddd');
  assert.equal(wrap('a b c d e f g h', 1).split('\n').length, 3);
});

test('renders a voiced clip with video and audio of the expected length', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'render-test-'));
  try {
    const cfg = loadConfig();
    cfg.clips.width = 640;
    cfg.clips.height = 360;
    const voice = path.join(dir, 'v.wav');
    await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-ar', '22050', voice]);
    const out = path.join(dir, 'out.mp4');
    const script = templates.stationId(cfg);
    const { seconds } = await renderClip(cfg.clips, { script, stationName: 'Test TV', voicePath: voice, outPath: out });
    assert.equal(seconds, 5);
    const d = await probeDuration(out);
    assert.ok(Math.abs(d - seconds) < 0.2, `duration ${d}`);
    const streams = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', out]);
    assert.deepEqual(streams.trim().split('\n').sort(), ['audio', 'video']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renders a promo with backdrop, poster, music bed and voice', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'render-art-'));
  try {
    const cfg = loadConfig();
    cfg.clips.width = 640;
    cfg.clips.height = 360;
    const back = path.join(dir, 'back.png');
    const poster = path.join(dir, 'poster.png');
    const voice = path.join(dir, 'v.wav');
    const bed = path.join(dir, 'bed.wav');
    await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', back]);
    await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=400x600', '-frames:v', '1', poster]);
    await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=7', voice]);
    assert.equal(await makeBed('promo', 12, bed, path.join(dir, 'no-music')), 'generated');
    const script = templates.promoCard(cfg, { title: 'Heat', when: 'Tonight at 8:00 PM', channelName: 'Action', channelNumber: 5 });
    const out = path.join(dir, 'promo.mp4');
    const { seconds } = await renderClip(cfg.clips, {
      script, stationName: 'Test TV', voicePath: voice, bedPath: bed, backdropPath: back, posterPath: poster, outPath: out,
    });
    assert.ok(Math.abs((await probeDuration(out)) - seconds) < 0.2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('every ad format renders', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'render-ads-'));
  try {
    const cfg = loadConfig();
    cfg.clips.width = 320;
    cfg.clips.height = 180;
    cfg.clips.maxCommercialSeconds = 12;
    const seen = new Set<string>();
    for (const p of FAKE_PRODUCTS) {
      const style = builtInStyle(p.styleId)!;
      if (seen.has(style.look!)) continue;
      seen.add(style.look!);
      const script = templates.commercial(cfg, [], Math.random, style);
      assert.ok(script.format, 'old renderer format');
      await renderClip(cfg.clips, { script, stationName: 'T', voicePath: null, outPath: path.join(dir, `${style.look}.mp4`) });
    }
    assert.equal(seen.size, 7);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('sceneStarts follows the voice and keeps scenes long enough', async () => {
  const { sceneStarts } = await import('../src/adrender.js');
  const beats = [
    { say: 'one two three four', caption: 'a' },
    { say: 'five six seven eight', caption: 'b' },
    { say: 'nine ten', caption: 'c' },
  ];
  assert.deepEqual(sceneStarts(beats, 10, 12), [0, 4.6, 8.6]);
  const tight = sceneStarts(beats, 0, 4);
  assert.equal(tight[0], 0);
  assert.ok(tight.every((t, i) => i === 0 || t > tight[i - 1]!));
});

test('every designed ad look renders with its overlays and finish', async () => {
  const { renderAd } = await import('../src/adrender.js');
  const { DEFAULT_STYLES, LOOK_IDS } = await import('../src/clipstyles.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'render-looks-'));
  try {
    const cfg = loadConfig();
    cfg.clips.width = 320;
    cfg.clips.height = 180;
    cfg.clips.maxCommercialSeconds = 12;
    const voice = path.join(dir, 'v.wav');
    await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=6', voice]);
    for (const look of LOOK_IDS) {
      const style = DEFAULT_STYLES.find((s) => s.look === look)!;
      const script = templates.commercial(cfg, [], () => 0.2, style);
      const out = path.join(dir, `${look}.mp4`);
      const { seconds } = await renderAd(cfg.clips, { script, stationName: 'T', voicePath: voice, outPath: out });
      const d = await probeDuration(out);
      assert.ok(Math.abs(d - seconds) < 0.3, `${look}: duration ${d} vs ${seconds}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ad layers are cut to what is drawn and every entry has motion', async () => {
  const { alphaBox, growBox, layer } = await import('../src/adart.js');
  const { motion } = await import('../src/adrender.js');
  const box = alphaBox(layer('', '<rect x="400" y="300" width="200" height="100" fill="#fff"/>', 'pop').svg, 0)!;
  assert.ok(Math.abs(box.x - 400) <= 4 && Math.abs(box.y - 300) <= 4, JSON.stringify(box));
  assert.ok(Math.abs(box.w - 200) <= 8 && Math.abs(box.h - 100) <= 8, JSON.stringify(box));
  assert.equal(alphaBox(layer('', '', 'pop').svg), null);
  const big = growBox({ x: 0, y: 0, w: 1920, h: 1080 }, 2);
  assert.deepEqual(big, { x: 0, y: 0, w: 1920, h: 1080 }, 'grown boxes stay inside the frame');
  const s = (n: number) => n;
  assert.match(motion('from-left', 'none', 1, s).x, /^-/);
  assert.match(motion('drop', 'float', 1, s).y, /exp/);
  assert.equal(motion('rise', 'none', 1, s).fadeIn, 0.6);
  assert.match(motion('none', 'wiggle', 1, s).x, /sin/);
});
