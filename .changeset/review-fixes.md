---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

修复全量 Review 的 P1/P2：AI 生成期间外部写入与 v-model 泄漏、源码模式内容丢失、Markdown 强调解析性能与列表/链接往返、上传队列与只读处理、Slash 只读守卫与面板生命周期、表格行高/列宽/复制、IME 与浮层 Esc 仲裁、对话框滚动锁、裁剪旋转与错误态、发布包 engines 与 playground 冒烟。

另外：源码模式下外部 prop 写入不再回显 `update:modelValue`，宿主不会被自己的值来回触发；`AIPhase` 公开类型新增 `'idle'`，表示尚未发起过 AI 任务。
