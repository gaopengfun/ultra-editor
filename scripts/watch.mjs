import { spawn } from 'node:child_process';

/**
 * 同时监听一次包构建的两部分。
 *
 * `vite build --watch` 只输出 JS，而它惯常的清空 outDir 步骤会删掉上一次
 * `build` 写出的声明文件。两份配置都检查 ULTRA_WATCH 并保留目录，这样
 * `tsc --watch` 可以负责 `.d.ts`，Vite 负责 JS。不带该标志的 `pnpm build`
 * 仍然从干净的 dist 开始。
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
