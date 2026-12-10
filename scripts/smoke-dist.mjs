import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '..');
/**
 * 按使用方的方式解析。`packages/vue` 是工作区里依赖 `@ultra-editor/core` 的包，
 * 所以裸模块说明符会经过它的 `node_modules` 链接和包的 `exports` 映射——而
 * 指向 `dist/` 的绝对路径会完全绕过 `exports`。
 */
const fromConsumer = createRequire(resolve(root, 'packages/vue/package.json'));

const exists = (path) => access(path);

const entries = [
  {
    name: 'core',
    esm: 'packages/core/dist/index.js',
    cjs: 'packages/core/dist/index.cjs',
    exportName: 'createUltraKit'
  },
  {
    name: 'core lean',
    esm: 'packages/core/dist/lean.js',
    cjs: 'packages/core/dist/lean.cjs',
    exportName: 'createLeanUltraKit'
  },
  {
    name: 'core utils',
    esm: 'packages/core/dist/utils/index.js',
    cjs: 'packages/core/dist/utils/index.cjs',
    exportName: 'isBrowser'
  },
  {
    name: 'Vue',
    esm: 'packages/vue/dist/index.js',
    cjs: 'packages/vue/dist/index.cjs',
    exportName: 'UltraEditor'
  }
];

const loaded = new Map();
for (const entry of entries) {
  const esm = await import(pathToFileURL(resolve(root, entry.esm)).href);
  const cjs = require(resolve(root, entry.cjs));
  loaded.set(entry.name, { esm, cjs });

  assert.ok(esm[entry.exportName], `${entry.name} ESM export is missing`);
  assert.ok(cjs[entry.exportName], `${entry.name} CJS export is missing`);
}

// 每个公开子路径都必须通过 `exports` 解析，而不能只是从脚本猜出来的路径加载。
// 子路径清单直接从 `exports` 派生：新增 provider 却漏掉 `exports` 键时，
// 硬编码列表是发现不了的。
const packages = ['packages/core', 'packages/vue'];
const packageExports = new Map();
for (const packageDir of packages) {
  const pkg = JSON.parse(await readFile(resolve(root, packageDir, 'package.json'), 'utf8'));
  packageExports.set(packageDir, pkg.exports);
}
for (const [packageDir, exportsMap] of packageExports) {
  const name = JSON.parse(await readFile(resolve(root, packageDir, 'package.json'), 'utf8')).name;
  for (const key of Object.keys(exportsMap)) {
    const specifier = key === '.' ? name : `${name}${key.slice(1)}`;
    await exists(fromConsumer.resolve(specifier));
  }
}

// 每个 `exports` 目标——包括嵌套的 `types` / `default` 条件——都必须存在。
async function assertExportTargets(packageDir) {
  const check = async (target) => {
    if (typeof target === 'string') await exists(resolve(root, packageDir, target));
    else for (const nested of Object.values(target)) await check(nested);
  };
  for (const value of Object.values(packageExports.get(packageDir))) {
    if (typeof value === 'string') await exists(resolve(root, packageDir, value));
    else await check(value);
  }
}
for (const packageDir of packages) await assertExportTargets(packageDir);

// CJS 的 TS 消费者按 `require.types` 取声明；指回 `.d.ts` 会被当成 ESM
// （TS1479），所以每个带 `require` 条件的入口都必须有 `.d.cts`。
for (const [packageDir, exportsMap] of packageExports) {
  for (const [key, value] of Object.entries(exportsMap)) {
    if (typeof value !== 'object' || !value.require) continue;
    assert.ok(
      String(value.require.types ?? '').endsWith('.d.cts'),
      `${packageDir}${key.slice(1)} require.types must point at a .d.cts file`
    );
  }
}

// 根 `engines` 只约束仓库自身的开发环境；消费者安装时读到的是各发布包自己的
// `package.json`，所以两个发布包必须各自声明同一 Node 范围，否则发布后形同虚设。
const rootPkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
for (const packageDir of ['packages/core', 'packages/vue']) {
  const pkg = JSON.parse(await readFile(resolve(root, packageDir, 'package.json'), 'utf8'));
  assert.equal(
    pkg.engines?.node,
    rootPkg.engines.node,
    `${packageDir} engines.node is missing or differs from the root`
  );
}

// 样式表以源码形式发布：它自己的 `@import` 依赖图必须完整。
const stylesDir = resolve(root, 'packages/core/styles');
const indexCss = await readFile(resolve(stylesDir, 'index.css'), 'utf8');
for (const match of indexCss.matchAll(/@import\s+['"]([^'"]+)['"]/g)) {
  await exists(resolve(stylesDir, match[1]));
}

for (const [provider, exportName] of [
  ['openai', 'createOpenAIProvider'],
  ['anthropic', 'createAnthropicProvider']
]) {
  const esm = await import(
    pathToFileURL(resolve(root, `packages/core/dist/providers/${provider}.js`)).href
  );
  const cjs = require(resolve(root, `packages/core/dist/providers/${provider}.cjs`));

  assert.equal(typeof esm[exportName], 'function', `${provider} ESM factory is missing`);
  assert.equal(typeof cjs[exportName], 'function', `${provider} CJS factory is missing`);
}

// `lean` 入口必须把语法目录留在动态 chunk 里，而且那个 chunk 必须真能运行——
// 否则缺失或损坏的 chunk 只会在真实应用挂载编辑器时才暴露。
const coreDist = resolve(root, 'packages/core/dist');
const coreDistFiles = await readdir(coreDist);
assert.ok(
  coreDistFiles.some((file) => /^common-languages-.+\.js$/.test(file)),
  'ESM grammar chunk is missing'
);
assert.ok(
  coreDistFiles.some((file) => /^common-languages-.+\.cjs$/.test(file)),
  'CJS grammar chunk is missing'
);

const leanEsm = loaded.get('core lean').esm;
const leanCjs = loaded.get('core lean').cjs;
for (const [name, api] of [
  ['ESM', leanEsm],
  ['CJS', leanCjs]
]) {
  const lowlight = api.createLowlight();
  await api.loadCommonLanguages(lowlight);
  assert.ok(lowlight.listLanguages().length > 0, `${name} grammar chunk registered nothing`);
}

const vueDist = resolve(root, 'packages/vue/dist');
const vueFiles = await readdir(vueDist);
const cropperEsm = vueFiles.find((file) => /^UeCropper-.+\.js$/.test(file));
const cropperCjs = vueFiles.find((file) => /^UeCropper-.+\.cjs$/.test(file));

assert.ok(cropperEsm, 'Vue ESM cropper chunk is missing');
assert.ok(cropperCjs, 'Vue CJS cropper chunk is missing');

const cropperEsmModule = await import(pathToFileURL(resolve(vueDist, cropperEsm)).href);
const cropperCjsModule = require(resolve(vueDist, cropperCjs));
assert.ok(cropperEsmModule.default, 'Vue ESM cropper chunk has no default export');
assert.ok(cropperCjsModule.default, 'Vue CJS cropper chunk has no default export');

console.log('Published entries, exports, styles and async chunks all resolve and load.');
