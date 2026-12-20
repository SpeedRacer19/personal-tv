// Keeps the AI host running and restarts it in place when it asks to: the
// setup wizard saves settings, then exits with code 75 so every part starts
// again with them. Any other exit ends the container as before, so Docker's
// restart policy and health check still see real crashes.
//   node src/supervisor.mjs [--once]
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RESTART = 75;
const entry = fileURLToPath(new URL('./index.ts', import.meta.url));
let child = null;
let stopping = false;

function start() {
  child = spawn(process.execPath, ['--import', 'tsx', entry, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, PTV_SUPERVISED: '1' },
  });
  child.on('exit', (code, signal) => {
    if (!stopping && code === RESTART) {
      console.log('[supervisor] restarting the AI host with the new settings');
      setTimeout(start, 500);
      return;
    }
    process.exit(code ?? (signal ? 128 + 15 : 0));
  });
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stopping = true;
    if (child && child.exitCode === null) child.kill(sig);
    else process.exit(0);
  });
}

start();
