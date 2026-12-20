// Speaks one line with the configured voice engine, with no Piper fallback,
// and prints where the file went. Used by CI on the all-in-one image and handy
// for checking a voice setup by hand:
//   docker exec personal-tv-ai-host npx tsx src/voice-check.ts [role]
import { loadConfig } from './config.js';
import { KokoroVoice, SubwaveVoice, parseVoiceMap } from './tts.js';
import { probeDuration } from './render.js';

const cfg = loadConfig().tts;
const role = process.argv[2] ?? 'station-id';
const out = `/tmp/voice-check-${role}.wav`;
const text = 'You are watching Jaeger Picture Show. Step into the drift. Stay for the feature.';
const overrides = parseVoiceMap(cfg.voices);

if (cfg.engine === 'kokoro') await new KokoroVoice(cfg, overrides).speak(text, out, role);
else if (cfg.engine === 'subwave') await new SubwaveVoice(cfg, overrides).speak(text, out, role);
else {
  console.error(`voice-check covers TTS_ENGINE=kokoro or subwave (this is ${cfg.engine})`);
  process.exit(2);
}
const secs = await probeDuration(out);
if (!(secs > 1)) throw new Error(`speech too short: ${secs}s`);
console.log(`${cfg.engine} spoke ${secs.toFixed(1)}s for "${role}" → ${out}`);
