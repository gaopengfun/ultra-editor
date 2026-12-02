---
'@ultra-editor/vue': patch
---

修复 Markdown 源码模式绕过只读并丢失退出入口。

宿主把 `editable` 切为 `false` 时，`UltraEditor` 现在先应用 textarea 里的 Markdown 并退出源码模式，再切换只读。此前 textarea 仍可输入并通过 `setContent` 改写文档，同时工具栏（唯一「退出源码」按钮）随 `editable` 卸载，用户被困在只读 textarea 中。textarea 也补了 `readonly` 兜底。