import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

// dist 由仓库根的 `pnpm build` 产出，本脚本只构建 playground（verify 里已经构建过），
// 缺失时直接给出可操作的提示，而不是让 Vite 抛出难懂的解析失败。
for (const name of ['core', 'vue']) {
  assert.ok(
    existsSync(resolve(root, `packages/${name}/dist/index.js`)),
    `packages/${name}/dist/index.js is missing — run \`pnpm build\` first`
  );
}

// 环境变量在子进程里注入：Windows 的 cmd 不支持 `VAR=1 cmd` 前缀写法，
// shell: true 则用于解析 pnpm 在 Windows 上的 .cmd 垫片。整条命令以字符串传入，
// 避免 Node 对「shell + argv」组合报 DEP0190。
const build = spawnSync('pnpm --filter playground build', {
  cwd: root,
  env: { ...process.env, ULTRA_EDITOR_DIST: '1' },
  stdio: 'inherit',
  shell: true
});
assert.equal(build.status, 0, 'Playground build failed');

const dist = resolve(root, 'playground/dist');
const assets = resolve(dist, 'assets');
const html = await readFile(resolve(dist, 'index.html'), 'utf8');
const files = await readdir(assets);
const javascriptFiles = files.filter((file) => file.endsWith('.js'));

// 直连源码时别名指向 packages/vue/src/index.ts，产物里会出现名为 src-* 的分块；
// 消费 dist 时入口来自 packages/vue/dist/index.js，对应 dist-* 分块。据此确认
// 冒烟确实建在发布产物上，而不是又一次编译了 src。
assert.ok(
  !files.some((file) => file.startsWith('src-')),
  `Playground was built from source (${files.filter((file) => file.startsWith('src-')).join(', ')})`
);
assert.ok(
  files.some((file) => file.startsWith('dist-')),
  'Playground build is missing the @ultra-editor/vue dist chunk'
);

for (const file of javascriptFiles) {
  const code = await readFile(resolve(assets, file), 'utf8');
  assert.ok(
    !code.includes('__ULTRA_EDITOR_VERSION__'),
    `${file} contains an unreplaced build constant`
  );
}

const entryPath = html.match(/<script[^>]+src="([^"]+\.js)"/)?.[1];
assert.ok(entryPath, 'Playground entry script is missing');

const initialPreloads = Array.from(
  html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g),
  (match) => match[1]
);
assert.ok(
  initialPreloads.some((file) => /\/vue-[^/]+\.js$/.test(file)),
  'Vue is not preloaded'
);
assert.ok(
  initialPreloads.every((file) => !/(?:tiptap|prosemirror|UeCropper|UeDialog|dist|src)-/.test(file)),
  'Heavy editor chunks must not be preloaded by index.html'
);

const entryCode = await readFile(resolve(assets, basename(entryPath)), 'utf8');
const editorFile = entryCode.match(/import\([`"']\.\/([^`"']+\.js)/)?.[1];
assert.ok(editorFile, 'Playground editor dynamic import is missing');

for (const group of ['vue-', 'tiptap-', 'prosemirror-']) {
  const chunk = files.find((file) => file.startsWith(group) && file.endsWith('.js'));
  assert.ok(chunk, `Playground ${group.slice(0, -1)} chunk is missing`);
  assert.ok(entryCode.includes(chunk), `${chunk} is not attached to the editor async boundary`);
}

const editorCode = await readFile(resolve(assets, editorFile), 'utf8');
const cropperFile = editorCode.match(/import\([`"']\.\/(UeCropper-[^`"']+\.js)/)?.[1];
assert.ok(cropperFile, 'Playground cropper dynamic import is missing');
assert.ok(files.includes(cropperFile), `${cropperFile} was referenced but not emitted`);

console.log('Playground built from package dist: initial, editor and cropper boundaries are intact.');
