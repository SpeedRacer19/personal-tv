// Renders one clip of every look inside the built image, to prove the image's
// FFmpeg supports every filter and expression render.ts and adrender.ts use,
// and that the bundled fonts and resvg load. CI runs it:
//   docker run --rm --entrypoint npx <image> tsx src/smoke.ts

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './config.js';
import { templates, type CardScript } from './scripts.js';
import { probeDuration, renderClip, run } from './render.js';
import { renderAd } from './adrender.js';
import { DEFAULT_STYLES, LOOK_IDS } from './clipstyles.js';
import { makeBed } from './music.js';
import { renderUpNext, upNextScript } from './programmer/upnext.js';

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

  const jobs: { name: string; script: CardScript; art: boolean; plain?: boolean }[] = [
    { name: 'station-id', script: { ...templates.stationId(cfg, ['Heat']), ticker: ['Heat · Tonight at 8:00 PM · CH 5'] }, art: true },
    { name: 'promo', script: templates.promoCard(cfg, { title: 'Heat', when: 'Tonight at 8:00 PM', channelName: 'Action', channelNumber: 5 }), art: true },
    ...LOOK_IDS.map((look) => ({
      name: `ad-${look}`,
      script: templates.commercial(cfg, [], Math.random, DEFAULT_STYLES.find((s) => s.look === look)!),
      art: false,
    })),
    // The plain fallback look for commercials.
    { name: 'ad-plain', script: templates.commercial(cfg, []), art: false, plain: true },
  ];
  for (const job of jobs) {
    const bed = path.join(dir, `${job.name}.wav`);
    await makeBed(job.script.kind, 14, bed, path.join(dir, 'no-music'));
    const out = path.join(dir, `${job.name}.mp4`);
    const render = job.script.kind === 'commercial' && !job.plain ? renderAd : renderClip;
    const { seconds } = await render(cfg.clips, {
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
  // The "Up next" lower-third, with and without artwork.
  const next = { kind: 'movie' as const, id: 'x', title: 'Smoke Signals', year: 1998, rating: 'PG', durationMs: 89 * 60_000, genres: ['Drama'], tags: [], summary: '', libraryId: 'l', directors: [], actors: [], studios: [] };
  for (const art of [true, false]) {
    const now = Date.now();
    const script = upNextScript({ next, start: now + 3_600_000, later: { title: 'Later Film', start: now + 7_200_000 }, marathon: art ? { name: 'Smoke', part: 2, of: 3 } : undefined, channelName: 'Smoke', channelNumber: 1 }, cfg.station, now);
    const bed = path.join(dir, 'upnext.wav');
    await makeBed('promo', 13, bed, path.join(dir, 'no-music'));
    const out = path.join(dir, `upnext-${art}.mp4`);
    const { seconds } = await renderUpNext(cfg.clips, { script, stationName: 'Smoke TV', voicePath: voice, bedPath: bed, backdropPath: art ? back : null, posterPath: art ? poster : null, outPath: out });
    const d = await probeDuration(out);
    if (Math.abs(d - seconds) > 0.3) throw new Error(`upnext: duration ${d}, wanted ${seconds}`);
    console.log(`ok upnext${art ? '' : '-plain'} (${seconds}s)`);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
