---
'@ultra-editor/core': patch
'@ultra-editor/vue': patch
---

修复 AI 面板与浮层的定位问题。

- AI 面板按实测尺寸重新夹取，并用 `ResizeObserver` 跟随内容增长；此前按 240px 的假想高度一次性定位，transform 结果较长时底部「接受 / 停止 / 重试」落到视口外且无法滚动到。面板同时加 `max-height` 并让正文区域参与 flex 收缩。
- 选区气泡在页面滚动或窗口缩放后重新锚定，不再停在旧的视口坐标。
- `useFloating` 的滚动关闭忽略浮层自身及 flyout 内部的滚动，小视口下表格菜单不再一滚就关。
- 气泡按钮补上 `is-active` 样式，加粗/斜体/行内代码的激活态可见。