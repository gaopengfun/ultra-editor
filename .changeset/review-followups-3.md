---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

- Markdown：代码段外层的 link / 强调 mark、块级图片外层的 link 都能往返，
  不再被序列化器丢弃。
- 工具栏颜色块改为跟随光标处的文字颜色，不再显示「上次使用的颜色」。
- `insertColumns` 在只读编辑器上返回 `false`，与 `uploadImages` 一致。
- 输入框/按钮边框新增 `--ue-border-strong` token，达到 WCAG 1.4.11 的 3:1。
