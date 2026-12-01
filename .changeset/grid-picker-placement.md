---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

修复工具栏网格选择器被编辑器容器裁剪。

表格/分栏的 6×6 网格面板此前是绝对定位，并被 `.ultra-editor { overflow: hidden }` 裁掉：窄编辑器或工具栏换行后，右侧的 5/6 列格子点不到。面板现在改为视口定位并复用 `useFloating` 的边界夹取与关闭逻辑。