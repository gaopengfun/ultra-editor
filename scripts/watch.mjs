import { spawn, spawnSync } from 'node:child_process';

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

const isWindows = process.platform === 'win32';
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
  children.forEach((child) => {
    // spawn 失败时没有 pid，'error' 回调已经负责收尾；已结束的进程也无需再杀
    if (child.pid == null || child.exitCode !== null || child.signalCode !== null) return;
    if (isWindows) {
      // shell: true 时直接子进程是 cmd.exe，kill() 只杀 shell，vite/tsc 的
      // node 孙进程会残留并继续写 dist；Windows 没有信号，只能按 pid 杀整棵树。
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill();
    }
  });
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
children.forEach((child) => {
  // spawn 失败（如命令不存在）时只会触发 'error' 而未必有 'exit'，
  // 在这里收尾，避免另一个 watcher 意外存活。
  child.on('error', (error) => {
    console.error(`watch: failed to start '${child.spawnfile}': ${error.message}`);
    stop();
  });
  child.on('exit', stop);
});
