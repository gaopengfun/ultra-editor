---
'@ultra-editor/core': patch
---

修复斜杠命令的两处误触发。

- 代码块内的 `/` 不再打开命令面板：此前在代码块里输入 ` /` 后按 Enter，会把整个代码块改写成标题并丢失语言属性。
- `features` 关闭 `table` / `columns` / `codeBlock` 时，内置斜杠目录同步隐藏对应项，避免调用未注册命令抛 `TypeError` 并让菜单卡住。宿主自定义的 `items` 仍由宿主自行过滤。