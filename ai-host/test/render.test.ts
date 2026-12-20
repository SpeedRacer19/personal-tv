import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clipSeconds, probeDuration, renderClip, run, wrap } from '../src/render.js';
import { loadConfig } from '../src/config.js';
import { templates } from '../src/scripts.js';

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
