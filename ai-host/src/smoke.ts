// Renders one clip of every look inside the built image, to prove the image's
// FFmpeg supports every filter and expression render.ts uses. CI runs it:
//   docker run --rm --entrypoint npx <image> tsx src/smoke.ts

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './config.js';
import { FAKE_PRODUCTS, templates } from './scripts.js';
import { probeDuration, renderClip, run } from './render.js';
import { makeBed } from './music.js';

const cfg = loadConfig();
cfg.clips.width = 320;
cfg.clips.height = 180;
cfg.clips.maxCommercialSeconds = 12;
const dir = await mkdtemp(path.join(os.tmpdir(), 'smoke-'));
try {
  const back = path.join(dir, 'back.png');
  const poster = path.join(dir, 'poster.png');
  const voice = path.join(dir, 'voice.wav');
  await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', back]);
  await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=400x600', '-frames:v', '1', poster]);
  await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=4', voice]);

  const jobs = [
    { name: 'station-id', script: { ...templates.stationId(cfg, ['Heat']), ticker: ['Heat · Tonight at 8:00 PM · CH 5'] }, art: true },
    { name: 'promo', script: templates.promoCard(cfg, { title: 'Heat', when: 'Tonight at 8:00 PM', channelName: 'Action', channelNumber: 5 }), art: true },
    ...[...new Set(FAKE_PRODUCTS.map((p) => p.format))].map((format) => ({
      name: `ad-${format}`,
      script: templates.commercial(cfg, FAKE_PRODUCTS.filter((p) => p.format !== format).map((p) => p.brand)),
      art: false,
    })),
  ];
  for (const job of jobs) {
    const bed = path.join(dir, `${job.name}.wav`);
    await makeBed(job.script.kind, 14, bed, path.join(dir, 'no-music'));
    const out = path.join(dir, `${job.name}.mp4`);
    const { seconds } = await renderClip(cfg.clips, {
      script: job.script,
      stationName: 'Smoke TV',
      voicePath: voice,
      bedPath: bed,
      backdropPath: job.art ? back : null,
      posterPath: job.script.kind === 'promo' ? poster : null,
      outPath: out,
    });
    const d = await probeDuration(out);
    if (Math.abs(d - seconds) > 0.3) throw new Error(`${job.name}: duration ${d}, wanted ${seconds}`);
    console.log(`ok ${job.name} (${seconds}s)`);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
