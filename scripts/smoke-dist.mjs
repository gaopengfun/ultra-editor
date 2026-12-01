import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '..');
/**
 * Resolve the way a consumer does. `packages/vue` is the workspace package that
 * depends on `@ultra-editor/core`, so bare specifiers go through its
 * `node_modules` links and the packages' `exports` maps — unlike an absolute
 * path to `dist/`, which bypasses `exports` entirely.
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

// Every public subpath has to resolve through `exports`, not just load from a
// path this script guessed. Missing/renamed keys fail here, before publish.
for (const specifier of [
  '@ultra-editor/core',
  '@ultra-editor/core/lean',
  '@ultra-editor/core/providers/openai',
  '@ultra-editor/core/providers/anthropic',
  '@ultra-editor/core/styles.css',
  '@ultra-editor/core/content.css',
  '@ultra-editor/vue'
]) {
  await exists(fromConsumer.resolve(specifier));
}

// Every `exports` target — including the `types` condition — must exist.
async function assertExportTargets(packageDir) {
  const pkg = JSON.parse(await readFile(resolve(root, packageDir, 'package.json'), 'utf8'));
  const check = async (target) => {
    if (typeof target === 'string') await exists(resolve(root, packageDir, target));
  };
  for (const value of Object.values(pkg.exports)) {
    if (typeof value === 'string') await check(value);
    else for (const target of Object.values(value)) await check(target);
  }
}
await assertExportTargets('packages/core');
await assertExportTargets('packages/vue');

// The stylesheet is published as source: its own `@import` graph has to hold.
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

// The `lean` entry must keep the grammar catalogue behind a dynamic chunk, and
// that chunk must actually run — a missing or broken chunk would otherwise only
// surface when an editor mounts in a real app.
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
