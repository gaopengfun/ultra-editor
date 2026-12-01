---
'@ultra-editor/core': patch
---

修复 `data-theme="light"` 放在 `<body>` 等共享祖先上不生效。

浅色 token 现在除了 `:root` 也作用于 `[data-theme='light']`。系统为深色主题时，此前只有 `:root:not([data-theme='light'])` 的深色规则命中根元素，而子树里的 `data-theme="light"` 没有任何规则把浅色值写回，编辑器和菜单仍然保持深色。`<html>` 上的用法不受影响。