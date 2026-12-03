---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

修复上传期动态限制 getter 的兜底，并保持 `fetchImage` 的类型兼容。

- `maxSize` / `concurrency` getter 在上传开始前解析；抛错时逐张上报 `failed` 且不留下占位符，不再变成未捕获异常或永久占位符。
- 每次上传都会重新解析 getter，宿主更新的限制值对下一次上传立即生效。
- 上传回调返回的 URL 与旋转 / 裁切结果在写回节点前统一过图片白名单。
- `KitUploadOptions` 保持为 `UploadOptions` 的等价别名；`fetchImage` 标记 `@deprecated`（`createUltraKit` 不读取，仅 Vue 组件的旋转 / 裁切使用），1.x 内不收窄公开类型。