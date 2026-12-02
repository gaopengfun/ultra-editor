---
'@ultra-editor/vue': patch
---

修复浮层触发器无法收起与链接弹窗校验过严。

- 网格选择器、颜色面板等浮层不再把触发器的 mousedown 当成外部点击；再次点击触发器可以正常收起（此前先关后开，按钮永远关不掉）。
- 链接弹窗改用 `isSafeLinkUrl` 校验，接受站内相对路径、`#anchor`、`mailto:` 等文档本身允许的链接，仍拒绝 `javascript:` 等危险协议。