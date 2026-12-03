---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

修复结构性残余与 P3 边界问题。

- Markdown：跨层列表按源顺序归属（空行后回到外层、不同 bullet/有序分隔符拆列表、同层混合列表），裸 `-`/`*`/`1.` 不再打断段落，正文 HTML 实体解码且字面实体文本可稳定往返，链接文本边缘空格保留在链接内；同时消除空行列表归属的二次复杂度。
- Slash：外部点击/滚动关闭面板时真正退出建议（新增 `dismissSlash(editor)` 导出），不删除用户已输入的查询文本。core kit 的 AI 斜杠组现在同时要求 `provider` 与 `onAI`；只传 provider 时 AI 组不再显示（宿主可用 `hasAI` 覆盖）。
- AI：宿主 handler 抛错不再改变 provider 的结果语义（onAbort 单次、done 不被破坏）；`promptFor` 的原型链键回退 `custom`；`assertOk`/错误体读取支持 AbortSignal。**OpenAI provider 未显式设置 `temperature` 时不再发送该字段**（此前默认 0.7），需要固定温度请显式传入。
- GhostText：只读时清除排队、在途与已显示的建议；旧请求的迟到错误不再清掉新建议。
- 表格：命名深色填充在浏览器中派生对比色；表头兜底文字色改为 sanitizer 可保留的 `#1c1b1f`；行高拖拽只响应左键。
- 浮层：表格底色行可二次点击收起；GridPicker Teleport 到 body；选区块完全出视口时隐藏气泡；AI 面板随窗口 resize 重新定位。
- 上传 / kit：动态 `maxSize`/`concurrency` getter 在上传前解析并兜底，上传返回 URL 与旋转/裁切结果写入前经过图片白名单；`fetchImage` 标记 `@deprecated`（`createUltraKit` 不读取），1.x 内保持类型兼容。
- 代码块：语言 chunk 加载失败给出提示与重试入口，状态按 lowlight 实例隔离。
- 工具栏：取色面板关闭归还焦点、色相轨 ↑/↓ 不滚页、斜杠高亮滚入可视区。
- 文档 / 样式：修正 `fetchImage` 凭据、主题 rgb 示例、highlight.js 依赖与 slash 默认行为说明；reduced-motion 覆盖 AI spinner；移除死规则。
