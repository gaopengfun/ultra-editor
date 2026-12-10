---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

- 图片节点视图不再各自挂 `editor.on('update')` 与常驻 document 触摸监听：同一编辑器
  只保留一个 update 监听，`touchend` / `touchcancel` 仅在一次触摸拖拽期间挂载。
- 斜杠面板把 `aria-controls` / `aria-expanded` / `aria-activedescendant` 挂到编辑器
  元素上（焦点在编辑器里，挂在 listbox 上读屏器无效）。
- 文档补充 Markdown 往返的降级矩阵。
