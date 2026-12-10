import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * 对**真实 tarball** 做发布体检。
 *
 * `test:dist` 只读工作区里的 dist，看不见 `files` 清单、`exports` 条件与
 * `.d.cts` 在打包后是否仍然成立；`pnpm pack` 出来的包才是消费者拿到的东西。
 * publint 查 exports/文件布局，attw 查每个解析模式下的类型落点。
 *
 * attw 只检查 Node 16+ 的解析模式（发布包 engines 是 ^20.19 / >=22.12）；
 * CSS / package.json 这类非 JS 入口不在类型检查范围内，按入口清单排除。
 */

const root = resolve(import.meta.dirname, '..');

const packages = [
  {
    name: '@ultra-editor/core',
    dir: 'packages/core',
    entrypoints: ['.', './lean', './utils', './providers/openai', './providers/anthropic']
  },
  { name: '@ultra-editor/vue', dir: 'packages/vue', entrypoints: ['.'] }
];

function run(command, args, { quiet = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    // 打包会刷一整页文件清单；失败时再把它打出来。
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    shell: process.platform === 'win32'
  });
  if (result.status !== 0) {
    if (quiet) {
      process.stdout.write(result.stdout ?? '');
      process.stderr.write(result.stderr ?? '');
    }
    throw new Error(`${command} ${args.join(' ')} failed with ${result.status}`);
  }
}

const staging = await mkdtemp(join(tmpdir(), 'ultra-editor-pack-'));

try {
  for (const pkg of packages) {
    const destination = join(staging, pkg.name.replace('/', '-'));
    await mkdir(destination, { recursive: true });

    run('pnpm', ['--filter', pkg.name, 'pack', `--pack-destination=${destination}`], {
      quiet: true
    });
    const tarball = (await readdir(destination)).find((file) => file.endsWith('.tgz'));
    if (!tarball) throw new Error(`no tarball produced for ${pkg.name}`);
    const path = join(destination, tarball);

    // 只把 error 级别当成失败；warning/suggestion 照常打印，留作人工判断。
    run('pnpm', ['exec', 'publint', 'run', path, '--level', 'warning']);
    // 成功时不打印整张解析矩阵（含被忽略的 node10 行，容易被误读）；
    // 失败时把完整表格打到日志里。
    run(
      'pnpm',
      [
        'exec',
        'attw',
        path,
        '--profile',
        'node16',
        '--entrypoints',
        ...pkg.entrypoints,
        '--no-color',
        '--format',
        'table'
      ],
      { quiet: true }
    );
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}

console.log('Packed tarballs pass publint and attw.');
