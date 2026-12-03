---
'@ultra-editor/core': patch
---

修复导入表格的透明/命名色背景被派生为白字。

`readableInk` 只对可测量且不透明的背景计算文字色；`transparent`、`rgba(..., 0)`、CSS 变量等无法测量的填充不再写入派生 `color`，交给主题色。命名色（`black`、`navy` 等）在浏览器中会先经 DOM 解析为 RGB 再派生对比色，命名浅色（如 `yellow`）因此得到深色文字而不是白字；非浏览器环境（SSR）无法解析命名色，仍按不可测处理、不写入 `color`。

表头单元格的兜底文字色由 `var(--ue-text)` 改为字面色值 `#1c1b1f`：后端 sanitizer 只保留 hex/rgb，`var()` 在保存时会被丢弃，阅读页会留下背景却丢掉文字色。固定字面量无法跟随暗色主题，这是 sanitizer 放宽前的取舍。