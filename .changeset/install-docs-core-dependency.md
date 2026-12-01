---
'@ultra-editor/vue': patch
---

文档改为同时安装 `@ultra-editor/core`。

README、快速上手和 vue 包 README 中的安装命令原来只写 `pnpm add @ultra-editor/vue`，随后却直接 `import '@ultra-editor/core/styles.css'`（以及 `content.css`、provider 子路径）。pnpm 默认不把传递依赖链接到项目根，按文档操作会在 Vite 解析阶段失败。现在明确要求两个包一起安装。