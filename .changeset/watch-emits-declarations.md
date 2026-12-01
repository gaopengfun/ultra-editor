---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

修复 `pnpm watch` 不产出类型声明。

`vite build --watch` 会清空 `outDir`，把上一次构建写下的 `.d.ts` 一起删掉，而类型生成不在 watch 链路里。现在 watch 模式保留 `dist`，并由 `scripts/watch.mjs` 同时启动 Vite 与 `tsc` / `vue-tsc` 的监听，跨仓联调改公开类型后 blog-next 等消费者能立即看到新签名。`pnpm build` 仍然从干净的 `dist` 开始。