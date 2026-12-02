import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// All styling lives in @ultra-editor/core/styles — the Vue components carry no
// scoped CSS, so this build emits JS only and consumers import one stylesheet.
export default defineConfig({
  plugins: [vue()],
  build: {
    target: 'es2022',
    sourcemap: true,
    // watch 模式会让 vue-tsc 与 Vite 并行；清空 dist 会删掉它刚写出的声明文件。
    emptyOutDir: !process.env.ULTRA_WATCH,
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      formats: ['es', 'cjs'],
      fileName: (format) => `index.${format === 'es' ? 'js' : 'cjs'}`
    },
    rollupOptions: {
      external: [
        'vue',
        /^@tiptap\//,
        /^@ultra-editor\//,
        /^prosemirror-/,
        'lowlight',
        /^highlight\.js/
      ],
      output: {
        globals: { vue: 'Vue' }
      }
    }
  }
});
