---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

- 双格式包为 CJS 消费者补齐 `.d.cts` 声明，相对导入补扩展名（`.js` / `.cjs`），
  修复 `node16` / `nodenext` 下的 TS1479、TS2834、TS2307；发布构建关闭指向
  未发布源码的 `declarationMap`。
- 新增 `@ultra-editor/core/utils` 纯工具入口：不引 Tiptap / ProseMirror，
  只取浏览器判断、URL 白名单等工具时不再打包整棵编辑器依赖；扩展定义补
  `/*#__PURE__*/` 标注，改善消费者 tree-shaking。
- 可访问性：表格/分栏网格选择器支持键盘导航与焦点归还，点选目标提升到 24×24；
  toast live region 常驻；色域补 `role`；斜杠面板补 `aria-activedescendant`。
- 样式：新增打印样式（白底黑字、隐藏语言角标）；深色主题补 `color-scheme`；
  muted / accent / placeholder 调整到 WCAG AA 对比度。
- CI 增加 Node 20.19 矩阵，覆盖 CJS `require(esm)` 的运行时行为。
