import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * 把 tsc / vue-tsc 产出的逐文件声明整理成可发布的形态。
 *
 * 1. 相对导入补扩展名：`moduleResolution: bundler` 构建出的声明是无扩展名的，
 *    `node16` / `nodenext` 消费者会报 TS2834，即使 `skipLibCheck: true`。
 *    ESM 声明写 `.js`，CJS 声明写 `.cjs`（TypeScript 分别回落到 `.d.ts` /
 *    `.d.cts`）。目录导入（`./extensions`）要写成 `./extensions/index.js`：
 *    Node 的 ESM 解析不支持目录索引。
 * 2. `.vue` 导入改写成 `.js` / `.cjs`，并把 `Foo.vue.d.ts` 重命名为
 *    `Foo.d.ts`：普通 `tsc` 不认识 `.vue`，否则报 TS2307。
 * 3. 生成 `.d.cts` 副本：包是 `"type": "module"`，`require` 条件若指向
 *    `.d.ts` 会被当成 ESM，CJS TS 消费者报 TS1479。
 *
 * 用法：node scripts/fix-declarations.mjs packages/core/dist
 */

const distArg = process.argv[2];
if (!distArg) {
  console.error('usage: node scripts/fix-declarations.mjs <dist-dir>');
  process.exit(1);
}

const dist = resolve(distArg);

/**
 * `from './x'`、`import './x'`、`import('./x')` 三种写法；只改相对说明符。
 * 第二个捕获组是引号，反向引用保证首尾一致。
 */
const SPECIFIER = /\b(from\s*|import\s*\(?\s*)(['"])(\.[^'"]*)\2/g;

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function rewrite(source, file, cjs) {
  const extension = cjs ? '.cjs' : '.js';
  const dir = dirname(file);
  let out = '';
  let cursor = 0;

  for (const match of source.matchAll(SPECIFIER)) {
    const [whole, prefix, quote, spec] = match;
    let next = spec;
    if (spec.endsWith('.vue')) {
      next = `${spec.slice(0, -'.vue'.length)}${extension}`;
    } else if (!/\.(?:js|cjs|mjs|json|css)$/.test(spec)) {
      next = (await isDirectory(resolve(dir, spec)))
        ? `${spec}/index${extension}`
        : `${spec}${extension}`;
    }
    out += source.slice(cursor, match.index) + `${prefix}${quote}${next}${quote}`;
    cursor = match.index + whole.length;
  }

  return out + source.slice(cursor);
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (entry.isFile() && entry.name.endsWith('.d.ts')) files.push(path);
  }
  return files;
}

const declarations = await walk(dist);
for (const file of declarations) {
  const source = await readFile(file, 'utf8');
  // Foo.vue.d.ts → Foo.d.ts；其余保持原名。
  const esmPath = file.endsWith('.vue.d.ts')
    ? join(dirname(file), `${basename(file, '.vue.d.ts')}.d.ts`)
    : file;
  const cjsPath = esmPath.replace(/\.d\.ts$/, '.d.cts');

  await writeFile(esmPath, await rewrite(source, esmPath, false));
  await writeFile(cjsPath, await rewrite(source, esmPath, true));
  if (esmPath !== file) await rm(file);
}
