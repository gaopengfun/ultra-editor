---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

修复代码块语言包失败无提示、表格行高右键误写、裁切框越界三个边界问题。

- `@ultra-editor/core`：lowlight 语言 chunk 拉取失败此前会变成挂载路径上的未处理 rejection，语言菜单永久只剩「纯文本」。现在失败会在菜单底部给出提示与重试入口（中英文案齐备），重试成功后注册语言并就地重绘；同时只在 class 真正变化时才写 contentDOM，避免重绘产生的同名 attribute mutation 被 ProseMirror 的 DOMObserver 误判为外部编辑、重建节点视图并连带关掉正开着的菜单。
- `@ultra-editor/core`：表格行高拖拽现在只响应左键。右键 / 中键触发 mousedown 时曾会零位移地开始一次拖拽，松手把当前行高写进文档并占掉一步撤销。
- `@ultra-editor/vue`：裁切框拖拽只响应左键；源图任一边小于 24px 的最小裁剪尺寸时，裁剪框和手柄被钳在源图内（不小于 0、不超出 natural 尺寸），导出不会再出现透明边。