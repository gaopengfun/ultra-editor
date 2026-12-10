---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

- 选区气泡新增纯键盘路径：`Alt+F10` 聚焦工具栏，方向键 / Home / End 漫游，
  `Esc` 收起并把焦点还给编辑器；`role="toolbar"` + roving tabindex，AI 子菜单
  支持方向键导航。`Tab` 继续保持列表缩进语义，不作为浮层入口。
- 新增 `Mod+K` 打开链接对话框（与主流编辑器一致）。
- 新增 i18n 文案 `toolbar.selection`（中英）。
