import { spawn } from 'node:child_process';

/**
 * Watch both halves of a package build.
 *
 * `vite build --watch` only emits JS, and its usual empty-outDir step deletes
 * the declarations a previous `build` wrote. Both configs check ULTRA_WATCH and
 * keep the directory intact, so `tsc --watch` can own the `.d.ts` files while
 * Vite owns the JS. `pnpm build` (without the flag) still starts from a clean
 * dist.
 */
const typeCommand = process.argv[2];
if (!typeCommand) {
  console.error('usage: node scripts/watch.mjs <tsc|vue-tsc>');
  process.exit(1);
}

const env = { ...process.env, ULTRA_WATCH: '1' };
const children = [
  spawn('vite', ['build', '--watch'], { stdio: 'inherit', shell: true, env }),
  spawn(typeCommand, ['-p', 'tsconfig.build.json', '--watch'], {
    stdio: 'inherit',
    shell: true,
    env
  })
];

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  children.forEach((child) => child.kill());
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
children.forEach((child) => child.on('exit', stop));
