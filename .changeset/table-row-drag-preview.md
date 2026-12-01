---
'@ultra-editor/core': patch
---

修复表格行高拖拽没有实时预览。

拖拽高度改为插件状态 + 节点装饰渲染，松手时才写入文档。此前直接写 `<tr>` 的 inline style，会被 ProseMirror 的 MutationObserver 判定为外部改动并重建该行：第一次 mousemove 之后 `drag.row` 就指向游离节点，整个拖拽过程看不到高度变化。最终提交的高度仍然正确，且取消/只读/卸载路径都会清掉预览。