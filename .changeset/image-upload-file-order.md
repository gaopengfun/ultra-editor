---
'@ultra-editor/core': patch
---

修复多图上传的落图顺序。

同一批（一次粘贴/拖放/多选）的图片现在等全部上传结束后按文件顺序一次性插入。此前按完成顺序逐个插入，段末光标下还会因 ProseMirror 的边界适配变成完成顺序的倒序，最终文章里的图片顺序与用户选择不一致。占位提示仍然即时显示；单个文件的上传不受影响。

`uploadImages` 也不再给共享事务设 `preventDispatch`：放进 `editor.chain()` 时，同链其它命令（`insertContent`、`setTextSelection` 等）的改动不会再被静默丢弃，上传位置取链结束后的选区。命令没有链式调用时行为不变。