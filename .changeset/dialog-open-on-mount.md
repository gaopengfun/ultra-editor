---
'@ultra-editor/vue': patch
---

修复挂载时即打开的对话框没有 Esc、焦点陷阱和初始焦点。

裁切对话框通过 `v-if` 以 `modelValue=true` 创建，`UeDialog` 的 watch 从不触发，导致 Esc 无法关闭、Tab 可以逃出 `aria-modal`、打开时不聚焦内容、关闭后也不恢复焦点。现在挂载时按当前打开态补一次绑定，卸载时同样归还焦点。