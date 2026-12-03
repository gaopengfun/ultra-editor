# 结构性 / P3 后续迭代计划

> 执行方式：superpowers:subagent-driven-development。每个任务先写失败测试，再实现，任务级 review，最后整分支 review。

**Goal:** 在已发布的 1.2.0 之后，处理 Markdown 结构性残余与 P3 中高价值的健壮性/可访问性/文档问题。

**Architecture:** 3 个批次、18 个任务。G 批（Markdown 结构）风险最高，先做且单独验证；H 批（Slash / 开发脚本 / playground）；I 批（AI、表格、浮层、上传、工具栏、文档、配置）按模块小步修复。

**Base:** `main` @ `a92d707`（1.2.0 发布前状态；发布 PR 未合并也不影响本分支从 main 切出）

## Global Constraints

- Node `^20.19.0 || >=22.12.0`；pnpm 11；Vue `^3.4`。
- 中文注释（解释 why），标识符英文；新增注释不得用英文；不改存量英文注释。
- core 不引入框架依赖；vue 非测试文件只从 `@ultra-editor/core/lean` 引入 core；不打包 ProseMirror。
- 覆盖率 100%；新增不可达守卫用 `/* v8 ignore */` + 原因。
- `.vue` 无 `<style>` 块；样式在 core/styles；用户可见文案同时加 zhCN 与 en。
- 每个任务一个 commit（必要时可按“注释/测试/实现”拆分），Conventional Commits + 中文 subject ≤25 字；末尾加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 不推送、不合并、不 force-push；分支从 `main` 切 `feature/structural-p3`。
- 每任务跑聚焦测试；提交前跑 `pnpm verify`。

## 范围与排除

**纳入：** 结构性残余 5 项 + P3 中 14 组高价值项（见任务）。
**明确排除（另行决策）：**
- `columns` 粘贴绕过禁止嵌套（TBL-5）：需要 schema 层设计，单独评估。
- 颜色 chip 与选区同步（TB-8）：产品语义是“上次使用色”还是“当前色”，需产品决策。
- 跨仓后端 sanitizer 规则（NEW-8 的后端一半）：本计划只做 core 侧 hex 兜底。
- 真机 IME/触摸/滚动容器验证：manual checklist，不进入代码任务。
- P3 中纯文案/低价值项（如 `.ue-menu__hint` 死规则可顺手删，但不单列）。
- 已在 follow-up 修掉的项（bind 幂等、Tab 仲裁、SSE 大小写、onError 防护）不重复。

---

## 批次 G：Markdown 结构

### G1 跨层列表归属与顺序

**Files:** `packages/core/src/markdown/parse.ts`、`parse.test.ts`

**要求：**
- `- a\n  - b\n\n- c` 解析为一个松散 `<ul>`，`c` 是外层第二个 `<li>`（当前拆两个列表）。
- `1. a\n\n   - b\n\n2. c` 同理，编号连续。
- 空行后同层标记与更深项交错时，内容不丢、顺序不变。
- 不同 bullet 字符（`- a\n\n* b`）按 CommonMark 视为两个列表（当前合并）；有序分隔符 `1. a\n\n2) b` 同理。
- 不破坏 B1–B9 已有用例。

**测试：** 上述 4 组精确 HTML；随机项数守恒属性测试扩展覆盖跨层空行。

**实现提示：** 当前 `blocks` 只能表达“子树整体落到一个位置”。需要记录空行后回到的层级与当前开放父项，渲染时按源顺序；不要推翻 `levelStack`，在其上补“空行后同层归属”。

### G2 `ownerOf` 空行路径线性化

**Files:** `parse.ts`、`parse.test.ts`

**要求：** 空行 + 缩进行的归属查询从反向扫描改为 O(1)（复用/扩展 `levelStack` 或维护 `lastItemByLevel`）；5000 项带空行分段列表的性能测试线性。

**测试：** 结构断言 + 1000/8000 项增长比 ≤12。

### G3 裸列表标记不打断段落

**Files:** `parse.ts`、`parse.test.ts`

**要求：** `foo\n-`、`foo\n*`、`foo\n1.` 保持在同一段落（CommonMark 空列表项不能打断段落）；块起始处的空项仍可解析（B3/B5 依赖）。

**测试：** 三种输入精确 HTML；`- a\n\n- b` 松散列表不回归。

### G4 HTML 实体解码

**Files:** `parse.ts`、`parse.test.ts`

**要求：** `a &amp; b`、`&#65;`、`&#x41;` 在正文显示为 `a & b`、`A`；未知实体原样保留；转义后的 `<`/`>` 不被二次解码成标签（安全）。

**测试：** 命名/十进制/十六进制/未知实体；与 `escapeInline` 往返稳定。

### G5 链接文本边缘空格

**Files:** `serialize.ts`、`serialize.test.ts`

**要求：** 只有强调/删除线 mark 需要把边缘空白移到定界符外；link mark 的 ` b` 保留在链接内，`[ b](url)` 解析回链接文本含前导空格。

**测试：** `<a> b</a>` 往返；`** a **` 既有行为不变。

---

## 批次 H：Slash / 开发脚本 / playground

### H1 Slash 外部点击真正退出建议

**Files:** `packages/vue/src/UltraEditor.vue`、`UeSlashMenu.vue`、`slash-command.ts`、测试

**要求：** 外部点击/滚动关闭面板时，除隐藏外让 Suggestion 插件 `dispatchExit`（或等价），避免插件 active 到查询自然结束；Escape 路径行为不变。

**测试：** 外部点击后再次输入 `/` 能重新打开；插件状态不再 active。

### H2 Windows watch 进程树

**Files:** `scripts/watch.mjs`

**要求：** Windows 下用 `taskkill /T /F` 杀进程树（或不用 `shell:true`）；补 `child.on('error')`；POSIX 行为不变。

**测试：** 单测难覆盖，提供脚本级 smoke + 真机手测说明；至少断言 `spawn` 参数与错误监听存在（可用 `node --check` + 静态断言）。

### H3 playground 冒烟校验 dist

**Files:** `playground/vite.config.ts`、`scripts/smoke-playground-dist.mjs`、`package.json`

**要求：** 冒烟构建改为消费 `packages/*/dist`（通过环境变量切换 alias），确保校验发布产物而非 src；常规 `pnpm dev` 仍用 src。

**测试：** `pnpm smoke:playground` 通过；故意破坏 dist 导出时冒烟失败（手动/脚本断言）。

### H4 core-only 列宽限制文档化

**Files:** `docs/api.md`、`README` 或 core README

**要求：** 明确“以 `editable:false` 构造 Editor 后再 `setEditable(true)` 时，上游 Table 不会注册 columnResizing；Vue 组件已规避；core-only 宿主需以可编辑构造或重建编辑器”。

---

## 批次 I：P3 高价值项

### I1 GhostText 只读与迟到错误

**Files:** `ghost-text.ts`、测试

**要求：** 请求前/请求中复检 `editor.isEditable`；旧请求的非 abort 迟到错误不得 cancel 当前请求或清空当前建议；只读切换后不显示建议。

### I2 AI core 健壮性

**Files:** `engine.ts`、`prompts.ts`、`providers/openai.ts`、`sse.ts`、测试

**要求：**
- `runAITask` 的宿主 handler 抛错不重写 provider 失败语义（onAbort 不双调、done 不误 reject）。
- `promptFor` 用 `hasOwnProperty` 或 `Map`，原型键回退 custom。
- OpenAI 适配器允许省略 `temperature`（显式 undefined 时不出现在 body）。
- `assertOk`/`readErrorDetail` 接收 signal，abort 可中断。

### I3 表格颜色可读性

**Files:** `table-cells.ts`、`utils/color.ts`、测试

**要求：**
- 命名深色（`black`/`navy` 等）在浏览器中用 DOM 解析为 RGB 后派生对比色；非浏览器回退现有逻辑。
- 表头兜底 `color` 改为 sanitzer 可保留的具体 hex（如 `#1c1b1f`），而不是 `var(--ue-text)`；注释同步更正。

### I4 浮层小修

**Files:** `UeTableMenu.vue`、`UeGridPicker.vue`、`UeBubbleMenu.vue`、`UeAiPanel.vue`、样式/测试

**要求：**
- 表格底色行二次点击收起（toggle）。
- GridPicker Teleport 到 body（或修复 transform 祖先偏移）。
- 选区滚出视口后气泡隐藏而不是贴边。
- AI 面板监听 window resize 重新 place。

### I5 上传 / kit 边界

**Files:** `image-upload.ts`、`image-figure.ts`、`kit-base.ts`、`upload/index.ts`、`docs/api.md`、测试

**要求：**
- upload getter 构建期不无条件求值（或求值失败不阻断构建）。
- `fetchImage` 的 kit 文档与实现一致（从 createUltraKit 选项移除或明确说明仅 Vue 使用）。
- 有 provider 无 `onAI` 时，AI 斜杠项不可见或提示配置。
- 上传返回值写入前过 `isSafeImageUrl`。
- 编辑态 node view 刷新 alt/title。
- 批次中单个 promise 永不 settle 时，已完成项可按“有序前缀”插入或超时失败（产品取舍：选超时失败并上报）。

### I6 工具栏可访问性

**Files:** `UeColorPanel.vue`、`UeSlashMenu.vue`、测试

**要求：**
- 取色面板 Esc 后焦点回到 trigger。
- 色相轨 ↑/↓ 阻止默认滚动。
- 斜杠高亮 `scrollIntoView({ block: 'nearest' })`。

### I7 文档 / CSS

**Files:** `docs/getting-started.md`、`docs/theming.md`、`docs/api.md`、`editor.css`、`ai.css`

**要求：**
- fetchImage 默认 credentials 改为 `same-origin`（与实现一致）。
- theming 示例的 rgb 通道写成空格分隔或加警告。
- 自定义 lowlight 示例要求自行安装 `highlight.js`。
- `/` 面板默认行为描述改为“有 provider 时 AI 组可用；无 provider 仍有普通块命令”。
- reduced-motion 覆盖 `.ue-ai-panel` spinner。
- 删除 `.ue-menu__hint` 死规则。

### I8 配置 nits

**Files:** `.gitattributes`、`.editorconfig`、相关 dotfile/changeset

**要求：** `.gitattributes` 头注释改中文；为本分支新增 dotfile/changeset 补结尾换行（或移除 `insert_final_newline` 的全局声明并说明）。

### I9 表格 / 代码块 / 裁剪小修

**Files:** `table-row.ts`、`code-block.ts`、`UeCropper.vue`、测试

**要求：**
- 行底边 mousedown 校验 `event.button === 0`，右键/中键不写行高。
- 语言 chunk 加载失败有 catch、提示与重试入口（不静默）。
- 裁剪拖拽只响应左键；源图 <24px 时裁剪框钳到 ≥0，导出不出现透明边。

---

## 验证与提交

- 每批结束 `pnpm verify` 全绿；G 批额外跑 Markdown 随机属性测试与性能测试。
- 面向用户变更补 changeset（一个迭代一条）。
- 最终整分支 review + 一次 scoped re-review；完成后按 Git 规则走 PR。
- 真机手测清单：IME、裁剪旋转拖拽、触摸取色、Windows watch、transform 祖先下的 GridPicker。

## 执行顺序

G1 → G2 → G3 → G4 → G5 → H1 → H2 → H3 → H4 → I1 → I2 → I3 → I4 → I5 → I6 → I7 → I8 → I9。

G1 风险最高：如果实现中发现需要重写列表数据结构，先停下来给出新的设计，不在盲改中继续。