# ultra-editor P1+P2 修复实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复全量 Review 中 4 条 P1 与 40 条 P2，且不引入新的行为回归。

**Architecture:** 按“AI/源码模式 → Markdown → 上传 → 斜杠/只读/表格 → 浮层/工具栏 → 发布”六个批次推进。每个批次独立可验证、可单独合并；批次内每个任务一个 commit，先写失败测试再实现。跨模块共享的设计决策（生成锁、只读守卫、事务 meta 契约、上传队列）在批次 A/C 先落地，后续批次复用。

**Tech Stack:** TypeScript 6、Tiptap 3.27 / ProseMirror、Vue 3.5、Vitest 4 + jsdom、pnpm 11、oxlint、Prettier、changesets。

**Spec:** `D:\soft-data\cc-cache\1202-full-review\final-report.md`（全部行号、触发条件、证据、复现探针均在此）

## Global Constraints

- Node `^20.19.0 || >=22.12.0`；包管理器固定 pnpm 11；Vue `^3.4`。
- 所有自然语言注释/文档/提交信息用中文；标识符用英文。
- `packages/core` 不得引入 Vue/React 依赖；`packages/vue` 非测试文件只能从 `@ultra-editor/core/lean` 引入 core。
- 绝不打包 ProseMirror：`@tiptap/*`、`prosemirror-*`、`lowlight` 保持 external。
- 覆盖率门槛 100%（statements/branches/functions/lines）。新增不可达守卫用 `/* v8 ignore */` 并写明原因。
- 每个任务：先加失败测试 → 实现 → `pnpm vitest run <file>` 通过 → `pnpm verify` 通过 → commit。
- 提交信息：Conventional Commits + 中文，subject ≤25 汉字；一个任务一个 commit；不混合无关改动。
- 用户可见行为变更需要 changeset；每个批次补一条 changeset（core/vue 为 fixed 组）。
- 在当前 `feature/v0.1` 上继续；不推送、不合并、不 force-push，除非用户明确要求。
- 所有临时脚本/探针放 `D:\soft-data\cc-cache\1202-full-review\`，不得写入仓库。
- 修复时不顺手重构无关代码；保留既有英文注释，新增注释用中文。

## 跨批次设计决策

1. **生成锁状态机（批次 A）**：`useAi` 暴露只读的 `locked` 与 `streaming`；`UltraEditor` 计算 `chromeInteractive = props.editable && !ai.locked`，工具栏/气泡的 `v-if` 改用它；`onUpdate` 在 `ai.locked` 期间不排 emit。AI 自己的流式事务继续用现有 `AI_STREAM_TRANSACTION_META` 区分。
2. **只读守卫原则**：不做全局 `filterTransaction`（宿主在只读态调用 `setContent` 是合法需求）；在每个“用户命令/异步回调”入口检查 `editor.isEditable`，包括 slash 命令、AI accept、上传 flush、行高 onUp。
3. **事务 meta 契约（批定 C）**：上传队列不再放在“会被任意事务覆盖”的插件状态里；改为插件 view 闭包内的队列，dispatch 只负责触发一次 `view.update`。所有一次性消费的数据都必须“读取即失效”。
4. **Markdown 单一真相（批次 A/B）**：源码模式的 textarea 只在用户输入时标记 dirty；外部写入（modelValue/setContent/clear）在源码模式下同步 `source`，退出时只在 dirty 时应用 textarea。
5. **Slash 生命周期（批次 D）**：`SlashCommand` 的 `command` 与 `allow` 在每次执行时复查 `editor.isEditable` 与 `enabled`；`UeSlashMenu` 自行接管外部点击/滚动关闭（不依赖 Tiptap renderer 的 `mount()`）。
6. **测试策略**：解析/序列化用纯函数往返断言；编辑器行为用 `@tiptap/core` + jsdom；组件行为用 `@vue/test-utils`；CSS 优先级用“移除节点”而不是依赖 jsdom 计算样式；性能用相对阈值（100KB < 200ms，本机基线至少 10× 余量）。

---

## 批次 A：AI / 源码模式 / v-model（P1 + P2）

### Task A1: AIStream 区间在整文档替换时失效

**Files:**
- Modify: `packages/core/src/extensions/ai-stream.ts`
- Test: `packages/core/src/extensions/ai-stream.test.ts`

**Interfaces:**
- Produces: 当 `aiStreamRange` 失效时，`aiStreamSet/aiStreamAccept/aiStreamDiscard` 返回 `false` 且不改文档；`AI_STREAM_TRANSACTION_META` 语义不变。

- [ ] **Step 1: 写失败测试**

```ts
it('整文档替换后丢弃区间，后续 chunk 不再覆盖宿主内容', () => {
  const editor = createEditor();
  editor.commands.setContent('<p>宿主正文</p>');
  editor.commands.aiStreamStart();
  editor.commands.aiStreamSet('第一段');
  editor.commands.setContent('<p>宿主新文档</p>');
  expect(editor.commands.aiStreamSet('第二段')).toBe(false);
  expect(editor.getHTML()).toBe('<p>宿主新文档</p>');
  expect(editor.commands.aiStreamDiscard()).toBe(false);
  expect(editor.getHTML()).toBe('<p>宿主新文档</p>');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/extensions/ai-stream.test.ts -t "整文档替换"`
Expected: FAIL（当前会变成 `<p>第二段</p>` / 空文档）

- [ ] **Step 3: 实现**

在 plugin `apply` 中，先于 mapping 判断整文档替换：

```ts
function replacesWholeDoc(tr: Transaction, oldDoc: ProseMirrorNode): boolean {
  return tr.steps.some((step) => {
    if (!(step instanceof ReplaceStep)) return false;
    return step.from === 0 && step.to === oldDoc.content.size;
  });
}
```

`apply(tr, current)` 开头：

```ts
if (current.range && replacesWholeDoc(tr, tr.before)) {
  return { range: null, blockTarget: null, phase: 'idle' };
}
```

同时让三个命令在 `range == null` 时直接 `return false`（不要 dispatch 空事务）。`aiStreamStart` 仍可重新开区。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/extensions/ai-stream.test.ts`
Expected: PASS（含既有 accept/discard 用例）

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/extensions/ai-stream.ts packages/core/src/extensions/ai-stream.test.ts
git commit -m "fix(ai): 整文档替换时失效流式区间"
```

### Task A2: 生成锁阻断工具栏写入与 v-model 泄漏

**Files:**
- Modify: `packages/vue/src/composables/useAi.ts`
- Modify: `packages/vue/src/UltraEditor.vue`
- Test: `packages/vue/src/UltraEditor.test.ts`、`packages/vue/src/composables/useAi.test.ts`

**Interfaces:**
- Produces: `UseAiReturn.locked: Ref<boolean>`（只读语义，供模板使用）。`streaming` 因无消费方不实现（YAGNI，A2 审查裁决）。
- Consumes: Task A1 的区间失效（不直接依赖）。

- [ ] **Step 1: 写失败测试**

```ts
it('生成期间点击工具栏不写文档、不 emit 临时 AI 文本', async () => {
  const provider = slowProvider(['AI生成']);
  const wrapper = mount(UltraEditor, { props: { modelValue: '<p>正文</p>', ai: { provider } } });
  await wrapper.vm.runAI('continue');
  await flushPromises();
  await wrapper.find('[data-ue-toolbar-h1]').trigger('click');
  expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  expect(wrapper.vm.editor.getHTML()).toBe('<p>正文</p>');
});
```

（若工具栏按钮没有稳定的测试选择器，先用现有的 title/aria-label 定位，并在本任务补 `data-ue-*` 属性。）

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/UltraEditor.test.ts -t "生成期间点击工具栏"`
Expected: FAIL（当前 emit 含 AI 文本且文档被改）

- [ ] **Step 3: 实现**

`useAi.ts` 已有内部 `locked`；把它改为 `shallowRef` 并在 return 中暴露。`UltraEditor.vue`：

```ts
const chromeInteractive = computed(() => props.editable && !ai.locked.value);
```

- `UeToolbar`/`UeBubbleMenu` 的 `v-if` 从 `editable` 改为 `chromeInteractive`。
- `onUpdate` 开头增加：

```ts
if (ai.locked.value) return;
```

保留 AIStream 事务过滤。`accept`/`discard` 完成后按现有逻辑解锁。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/UltraEditor.test.ts packages/vue/src/composables/useAi.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/composables/useAi.ts packages/vue/src/UltraEditor.vue packages/vue/src/UltraEditor.test.ts packages/vue/src/composables/useAi.test.ts
git commit -m "fix(vue): 生成锁阻断工具栏写入"
```

### Task A3: 源码模式外部写入同步 textarea

**Files:**
- Modify: `packages/vue/src/UltraEditor.vue`
- Test: `packages/vue/src/UltraEditor.test.ts`

**Interfaces:**
- Produces: 源码模式下 `modelValue`/`setContent()`/`clear()` 同步刷新 `source`；`getHTML()` 与 `getMarkdown()` 不再分叉；退出时只有用户编辑过 textarea 才 `applySource`。

- [ ] **Step 1: 写失败测试**

```ts
it('源码模式下宿主改写 modelValue，退出后内容不丢失', async () => {
  const wrapper = mount(UltraEditor, { props: { modelValue: '<p>旧内容</p>' } });
  await wrapper.vm.setSourceMode(true);
  await wrapper.setProps({ modelValue: '<p>宿主新内容</p>' });
  await wrapper.vm.setSourceMode(false);
  expect(wrapper.vm.getHTML()).toContain('宿主新内容');
  expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toContain('宿主新内容');
});
```

再加 `setContent()` / `clear()` 两个同构用例。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/UltraEditor.test.ts -t "源码模式下宿主改写"`
Expected: FAIL（回到旧内容）

- [ ] **Step 3: 实现**

增加 `sourceDirty = ref(false)`，textarea `@input` 置 true，`applySource` 成功后置 false。

- `watch(modelValue)`：先 `setContent`，若 `sourceMode` 则 `source.value = docToMarkdown(editor.state.doc)`，并 `sourceDirty = false`。
- `setContent`/`clear` 走同一同步逻辑。
- `applySource()` 改为：

```ts
if (!sourceDirty.value) return;
const parsed = markdownToHTML(source.value);
if (parsed === getHTML()) { sourceDirty.value = false; return; }
editor.commands.setContent(parsed, { emitUpdate: false });
sourceDirty.value = false;
scheduleEmit();
```

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/UltraEditor.test.ts`
Expected: PASS（含既有 `setMarkdown` 源码模式用例）

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/UltraEditor.vue packages/vue/src/UltraEditor.test.ts
git commit -m "fix(vue): 源码模式同步外部内容"
```

### Task A4: debounce flush 与只读 accept 守卫

**Files:**
- Modify: `packages/vue/src/UltraEditor.vue`
- Modify: `packages/vue/src/composables/useAi.ts`
- Test: `packages/vue/src/UltraEditor.test.ts`、`packages/vue/src/composables/useAi.test.ts`

**Interfaces:**
- Consumes: A2 的 `ai.locked`。
- Produces: `accept()` 在宿主意图只读（`isEditable() === false`）时返回 `false` 且不改文档；不能用 `editor.isEditable`，因为 insert 生成期编辑器被内部锁成只读（A4 审查裁决）。

- [ ] **Step 1: 写失败测试**

```ts
it('debounce 挂起的 flush 不携带临时 AI 文本', async () => {
  const wrapper = mount(UltraEditor, { props: { modelValue: '<p>正文</p>', debounce: 60, ai: { provider: slowProvider(['AI']) } } });
  wrapper.vm.editor.commands.insertContent('x');
  await wrapper.vm.runAI('continue');
  await new Promise((r) => setTimeout(r, 100));
  expect(String(wrapper.emitted('update:modelValue')?.at(-1)?.[0])).not.toContain('AI');
});

it('只读时 accept 不写文档', async () => {
  const wrapper = mount(UltraEditor, { props: { modelValue: '<p>正文</p>', editable: false, ai: { provider: slowProvider(['AI']) } } });
  // 通过 editor 直接驱动一个已完成 run，或使用 runAI 的测试钩子
  expect(wrapper.vm.acceptAI?.()).toBe(false);
  expect(wrapper.vm.editor.getHTML()).toBe('<p>正文</p>');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/UltraEditor.test.ts -t "debounce 挂起"`
Expected: FAIL

- [ ] **Step 3: 实现**

- `flushEmit()` 开头：`if (ai.locked.value && !pendingEmitIsUserEdit) return;` 简化实现：`if (ai.locked.value) return;`，解锁时若 `pendingEmit` 仍存在再 flush 一次（`lockEditor(false)` 后调用 `flushEmit()`）。
- `useAi.accept()` 开头：`if (!isEditable()) return false;`（宿主意图；`editor.isEditable` 在 insert 锁定期恒为 false，会误拒正常接受）。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/UltraEditor.test.ts packages/vue/src/composables/useAi.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/UltraEditor.vue packages/vue/src/composables/useAi.ts packages/vue/src/UltraEditor.test.ts packages/vue/src/composables/useAi.test.ts
git commit -m "fix(vue): 防抖与只读接受守卫"
```

### Task A5: GhostText 取消后重新调度

**Files:**
- Modify: `packages/core/src/extensions/ghost-text.ts`
- Test: `packages/core/src/extensions/ghost-text.test.ts`

**Interfaces:**
- Covers: AI-2。
- Produces: 因输入/移动光标导致建议失效时，重新按 `delay` 调度；用户主动 Esc/Tab/接受时不重排。

- [ ] **Step 1: 写失败测试**

```ts
it('输入导致建议失效后会在 delay 后重新请求', async () => {
  vi.useFakeTimers();
  const editor = createGhostEditor();
  await advanceAndType(editor, 'a'); // 首次请求出建议
  editor.commands.insertContent('b'); // 使建议失效
  vi.advanceTimersByTime(delay + 50);
  expect(provider.stream).toHaveBeenCalledTimes(2);
});
it('Esc 关闭后不立即重排', async () => {
  // 触发建议 → 派发 Escape → 推进 delay
  // 断言 stream 仍为 1 次
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/extensions/ghost-text.test.ts -t "重新调度|Esc 关闭"`
Expected: FAIL

- [ ] **Step 3: 实现**

- 增加 `dismissed` 标记：Escape/Tab/接受时置 true，下一次 doc/selection 变化置 false。
- `update()` 的取消分支改为：`cancel(); if (!dismissed) schedule();`。
- 确保 destroy 清 timer 的逻辑不变。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/extensions/ghost-text.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/extensions/ghost-text.ts packages/core/src/extensions/ghost-text.test.ts
git commit -m "fix(ai): 幽灵补全取消后重排"
```

### Task A6: Provider 非 SSE 与 CRLF

**Files:**
- Modify: `packages/core/src/providers/openai.ts`
- Modify: `packages/core/src/providers/anthropic.ts`
- Modify: `packages/core/src/extensions/ai-stream.ts`
- Test: `packages/core/src/providers/openai.test.ts`、`anthropic.test.ts`、`packages/core/src/extensions/ai-stream.test.ts`

**Interfaces:**
- Covers: AI-7、AI-8。
- Produces: 200 但 `content-type` 不是 `text/event-stream`（或 body 不是 SSE）时抛出明确错误；`textToNodes` 归一化 `\r\n`/`\r` 为 `\n`。

- [ ] **Step 1: 写失败测试**

```ts
it('200 非 SSE 响应报错而不是空成功', async () => {
  const fetch = vi.fn(async () => new Response('{"choices":[{"text":"hi"}]}', {
    status: 200, headers: { 'content-type': 'application/json' }
  }));
  const provider = createOpenAIProvider({ baseURL: '/x', model: 'm', fetch });
  await expect(collectAI(provider, request)).rejects.toThrow(/non-streaming|SSE/i);
});
it('CRLF 分段且不写入字面 \\r', () => {
  const html = renderAIStream('第一段\r\n\r\n第二段');
  expect(html).toBe('<p>第一段</p><p>第二段</p>');
  expect(html).not.toContain('\r');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/providers/openai.test.ts packages/core/src/extensions/ai-stream.test.ts -t "非 SSE|CRLF"`
Expected: FAIL

- [ ] **Step 3: 实现**

- 两个 provider 在 `readSSE` 前检查 `response.headers.get('content-type')`；不是 `text/event-stream` 时读取 body 前 300 字并抛 `Error('provider returned a non-streaming response')`。
- `ai-stream.ts` 的 `textToNodes` 开头：`const normalized = text.replace(/\r\n?/g, '\n');`，后续 split 用 `normalized`。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/providers/openai.test.ts packages/core/src/providers/anthropic.test.ts packages/core/src/extensions/ai-stream.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/providers/openai.ts packages/core/src/providers/anthropic.ts packages/core/src/extensions/ai-stream.ts packages/core/src/providers/openai.test.ts packages/core/src/providers/anthropic.test.ts packages/core/src/extensions/ai-stream.test.ts
git commit -m "fix(ai): 非流式响应与 CRLF 处理"
```

---

## 批次 B：Markdown（P1 + P2）

### Task B1: 行内强调线性化

**Files:**
- Modify: `packages/core/src/markdown/parse.ts`
- Test: `packages/core/src/markdown/parse.test.ts`

**Interfaces:**
- Produces: `emphasize(text)` 语义不变，最坏 O(n)；新增 `parse.test.ts` 性能断言。

- [ ] **Step 1: 写失败测试**

```ts
it('大量未配对定界符保持线性：100KB < 200ms', () => {
  const input = '# 标题\n\n' + '**kwargs '.repeat(12_500);
  const started = performance.now();
  markdownToHTML(input);
  expect(performance.now() - started).toBeLessThan(200);
});
```

同时保留/补齐既有强调用例：`**a**`、`__a__`、`~~a~~`、`*a*`、`_a_`、嵌套、未配对、跨行。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts -t "100KB"`
Expected: FAIL（>1s）

- [ ] **Step 3: 实现**

把四个惰性正则替换为一次扫描 + 定界符栈：

1. 预扫描 `text`，把 `*`/`_`/`~` 的连续 run 收集为 `{ char, start, length, canOpen, canClose }`（按相邻字符空白/标点判定）。
2. 用栈按出现顺序配对：closer 只与最近的同字符 opener 配对；配对后把中间已解析的文本包进对应 mark。
3. 未配对 run 原样输出；`**`/`__` 与 `*`/`_` 按 run 长度优先级处理。
4. 输出仍走现有 `escapeInline`/HTML 拼接，保持实体与占位符行为不变。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts`
Expected: PASS；再跑 `pnpm vitest run packages/core/src/markdown/serialize.test.ts` 确认往返。

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/parse.ts packages/core/src/markdown/parse.test.ts
git commit -m "perf(markdown): 行内强调改为线性解析"
```

### Task B2: 列表块序与惰性续行

**Files:**
- Modify: `packages/core/src/markdown/parse.ts`
- Test: `packages/core/src/markdown/parse.test.ts`

**Interfaces:**
- Produces: `ListItem` 内部表示改为有序块序列 `{ kind: 'lines' | 'list'; ... }`；`renderList` 按源顺序交错输出。
- Covers: MD-10、NEW-16。

- [ ] **Step 1: 写失败测试**

```ts
it('嵌套列表之后的段落保持在子列表之后', () => {
  expect(markdownToHTML('- a\n  1. b\n\n  para'))
    .toBe('<ul><li>a<ol><li>b</li></ol><p>para</p></li></ul>');
});
it('非空行惰性续行归最内层项', () => {
  expect(markdownToHTML('- a\n  - b\n  hello'))
    .toBe('<ul><li>a<ul><li>b\nhello</li></ul></li></ul>');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts -t "嵌套列表之后的段落|非空行惰性续行"`
Expected: FAIL（当前顺序相反 / hello 在外层）

- [ ] **Step 3: 实现**

- 列表解析时，每遇到更深层项，在所属项的 `blocks` 中推入 `{ kind: 'list', ... }`；空行后的续行也作为 `{ kind: 'lines' }` 追加到当前最内层项。
- 非空行续行不调用 `ownerOf`，直接归 `items[items.length - 1]`（惰性续行不看缩进）。
- 空行后的缩进行仍用 `ownerOf`。
- `renderList` 遍历 `blocks` 顺序输出，嵌套列表不再统一追加到末尾。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts packages/core/src/markdown/serialize.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/parse.ts packages/core/src/markdown/parse.test.ts
git commit -m "fix(markdown): 保持列表块顺序与惰性续行"
```

### Task B3: 松散列表与空列表项

**Files:**
- Modify: `packages/core/src/markdown/parse.ts`
- Test: `packages/core/src/markdown/parse.test.ts`

**Interfaces:**
- Covers: MD-8。

- [ ] **Step 1: 写失败测试**

```ts
it('空行分隔的同层列表仍是同一个松散列表', () => {
  expect(markdownToHTML('- a\n\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
  expect(markdownToHTML('1. a\n\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts -t "松散列表"`
Expected: FAIL（两个列表）

- [ ] **Step 3: 实现**

列表循环遇到空行时，向前看第一个非空行：若其缩进与当前层标记同级，记一次空行并继续当前列表（松散项）；否则结束列表。保留最多一个空行进入 item buffer。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/parse.ts packages/core/src/markdown/parse.test.ts
git commit -m "fix(markdown): 保留松散列表结构"
```

### Task B4: 列表内代码块的连续空行

**Files:**
- Modify: `packages/core/src/markdown/parse.ts`
- Test: `packages/core/src/markdown/parse.test.ts`

**Interfaces:**
- Covers: NEW-5。

- [ ] **Step 1: 写失败测试**

```ts
it('列表项代码块中的两个空行不截断列表', () => {
  const html = markdownToHTML('- 标题\n\n  ```py\n  a\n\n\n  b\n  ```\n');
  expect(html).toContain('<ul><li>');
  expect(html.match(/<pre>/g)).toHaveLength(1);
  expect(html).toContain('a\n\n\nb');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts -t "两个空行"`
Expected: FAIL（列表被拆、出现两个 pre）

- [ ] **Step 3: 实现**

空行续行判定改为“跳过连续空行，看下一个非空行”：

```ts
let look = index;
while (look < lines.length && isBlank(lines[look])) look++;
if (look < lines.length && /^\s{2,}\S/.test(lines[look])) {
  // 把中间的每个空行各推入一次，继续列表
}
```

保持“每次循环只消费一个空行”，不要一次吞掉全部空行，以免破坏块边界。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/parse.ts packages/core/src/markdown/parse.test.ts
git commit -m "fix(markdown): 列表内连续空行不截断"
```

### Task B5: 同层混合列表类型

**Files:**
- Modify: `packages/core/src/markdown/parse.ts`
- Test: `packages/core/src/markdown/parse.test.ts`

**Interfaces:**
- Covers: NEW-15；依赖 B2 的 `blocks` 序列。

- [ ] **Step 1: 写失败测试**

```ts
it('同层 bullet 后接 ordered 仍是同一项的第二个子列表', () => {
  expect(markdownToHTML('- a\n  - b\n  1. c'))
    .toBe('<ul><li>a<ul><li>b</li></ul><ol><li>c</li></ol></li></ul>');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts -t "同层 bullet"`
Expected: FAIL（ol 在 ul 外）

- [ ] **Step 3: 实现**

在 `level > 0` 且标记类型切换时，不结束当前父项；把新 run 作为该父项 `blocks` 中的下一个嵌套 `list`。只有 `level === 0` 的类型切换才结束列表。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/parse.ts packages/core/src/markdown/parse.test.ts
git commit -m "fix(markdown): 支持同层混合列表"
```

### Task B6: 空首段列表项的块

**Files:**
- Modify: `packages/core/src/markdown/serialize.ts`
- Modify: `packages/core/src/markdown/parse.ts`（如需）
- Test: `packages/core/src/markdown/serialize.test.ts`、`parse.test.ts`

**Interfaces:**
- Covers: MD-2。

- [ ] **Step 1: 写失败测试**

```ts
it('空首段 + hr 的列表项往返后块仍在列表内', () => {
  const md = docToMarkdown(docFromHTML('<ul><li><p></p><hr><p></p></li></ul>'));
  expect(markdownToHTML(md)).toBe('<ul><li><hr><p></p></li></ul>');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/serialize.test.ts -t "空首段"`
Expected: FAIL（`- ---` → 顶层 hr）

- [ ] **Step 3: 实现**

`serializeListItem` 在首段为空且后面还有块时，先输出仅含标记的行（`-` 或 `1.`），后续块按缩进另起行；解析器允许标记行后直接跟缩进块。若首段为空且无后续块，保持现有空项输出。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/serialize.test.ts packages/core/src/markdown/parse.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/serialize.ts packages/core/src/markdown/parse.ts packages/core/src/markdown/serialize.test.ts packages/core/src/markdown/parse.test.ts
git commit -m "fix(markdown): 空首段列表块不再逃出"
```

### Task B7: 标题尾部井号

**Files:**
- Modify: `packages/core/src/markdown/serialize.ts`
- Modify: `packages/core/src/markdown/parse.ts`
- Test: `packages/core/src/markdown/serialize.test.ts`、`parse.test.ts`

**Interfaces:**
- Covers: MD-3。

- [ ] **Step 1: 写失败测试**

```ts
it('标题文本结尾的 # 往返不丢失', () => {
  expect(markdownToHTML(docToMarkdown(docFromHTML('<h2>C #</h2>')))).toBe('<h2>C #</h2>');
  expect(markdownToHTML('## C \\#')).toBe('<h2>C #</h2>');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/serialize.test.ts -t "结尾的 #"`
Expected: FAIL（变 `C`）

- [ ] **Step 3: 实现**

序列化标题文本时对结尾 `#`（含仅 `#` 的标题）转义为 `\#`；解析标题时先按现有规则剥离未转义结束序列，再反转义 `\#`。保留空标题 `## ##` 的编码，但确保“文本恰为 #”走转义分支。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/serialize.test.ts packages/core/src/markdown/parse.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/serialize.ts packages/core/src/markdown/parse.ts packages/core/src/markdown/serialize.test.ts packages/core/src/markdown/parse.test.ts
git commit -m "fix(markdown): 转义标题尾部井号"
```

### Task B8: 链接/图片 title 与空 src

**Files:**
- Modify: `packages/core/src/markdown/serialize.ts`
- Modify: `packages/core/src/markdown/parse.ts`
- Test: `packages/core/src/markdown/serialize.test.ts`、`parse.test.ts`

**Interfaces:**
- Covers: MD-4、MD-5。

- [ ] **Step 1: 写失败测试**

```ts
it('link title 往返保留', () => {
  expect(markdownToHTML(docToMarkdown(docFromHTML('<p><a href="https://x.com" title="t">a</a></p>'))))
    .toContain('title="t"');
});
it('图片 title 中的双引号被转义且仍是图片', () => {
  const md = docToMarkdown(docFromHTML('<p><img src="/a.png" alt="a" title=\'say "hi"\'></p>'));
  expect(markdownToHTML(md)).toContain('<img');
});
it('空 src 图片往返仍是图片节点', () => {
  const md = docToMarkdown(docFromHTML('<p><img alt="占位"></p>'));
  expect(markdownToHTML(md)).toContain('<img');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/serialize.test.ts -t "title|空 src"`
Expected: 至少两条 FAIL

- [ ] **Step 3: 实现**

- `applyMark('link')` 输出 `[text](dest "title")`，title 按 `"`/`\` 转义；解析侧已有 title 支持则补反转义。
- `imageMarkdown` 的 title 同样转义。
- 图片 destination 允许空串：序列化 `![]()`；解析正则允许空 destination，返回 `src: ''` 的 image 节点。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/serialize.test.ts packages/core/src/markdown/parse.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/serialize.ts packages/core/src/markdown/parse.ts packages/core/src/markdown/serialize.test.ts packages/core/src/markdown/parse.test.ts
git commit -m "fix(markdown): 链接图片标题与空源"
```

### Task B9: 嵌套方括号链接与反斜杠代码段

**Files:**
- Modify: `packages/core/src/markdown/parse.ts`
- Test: `packages/core/src/markdown/parse.test.ts`

**Interfaces:**
- Covers: MD-6、MD-9。

- [ ] **Step 1: 写失败测试**

```ts
it('链接标签允许一层嵌套方括号', () => {
  expect(markdownToHTML('[see [1]](https://x.com)')).toBe('<p><a href="https://x.com">see [1]</a></p>');
});
it('偶数个反斜杠后的代码段仍解析', () => {
  expect(markdownToHTML('a\\\\`x`')).toBe('<p>a\\<code>x</code></p>');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts -t "嵌套方括号|偶数个反斜杠"`
Expected: FAIL

- [ ] **Step 3: 实现**

- 链接解析改为平衡扫描：从 `[` 起计数 `[`/`]`，找到配对的 `]` 后再要求紧跟 `(`；标签内允许一层嵌套。
- 代码段开符的反斜杠判断改为计数：只有奇数个前置反斜杠才视为转义。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/markdown/parse.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/markdown/parse.ts packages/core/src/markdown/parse.test.ts
git commit -m "fix(markdown): 支持嵌套链接与转义代码段"
```

---

## 批次 C：上传（P2）

### Task C1: 上传队列移出事务 meta

**Files:**
- Modify: `packages/core/src/extensions/image-upload.ts`
- Test: `packages/core/src/extensions/image-upload.test.ts`

**Interfaces:**
- Produces: `uploadImages` 的队列在插件 view 闭包中；`appendTransaction` 与重复 `view.update` 都不会丢失或重复启动批次。
- Covers: IMG-1、NEW-4。

- [ ] **Step 1: 写失败测试**

```ts
it('文档以标题结尾时的首个 uploadImages 仍会上传', async () => {
  const editor = createEditor('<h2>标题</h2>');
  const upload = vi.fn(async () => 'https://cdn/x.png');
  editor.commands.uploadImages([file]);
  await flushPromises();
  expect(upload).toHaveBeenCalledTimes(1);
});

it('uploadImages 与 setEditable 同 tick 只上传一次', async () => {
  const editor = createEditor('<p>x</p>');
  editor.commands.uploadImages([file]);
  editor.setEditable(false);
  await flushPromises();
  expect(upload).toHaveBeenCalledTimes(1);
  expect(editor.getHTML().match(/<img/g)).toHaveLength(1);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/extensions/image-upload.test.ts -t "标题结尾|同 tick"`
Expected: FAIL（0 次 / 3 次）

- [ ] **Step 3: 实现**

- 删除 `state` 里的 `pending` 字段与 `apply` 中的 `pending: meta?.starts`。
- 在 `rowResizePlugin` 同级的插件工厂闭包里维护 `let queue: UploadStart[] = []`。
- `uploadImages` 命令：校验可编辑 → `queue.push({ starts, pos: editor.state.selection.from })` → `editor.view.dispatch(editor.state.tr.setMeta(uploadKey, true))`。
- `view.update()`：`const batches = queue; queue = [];` 对每个批次 `queueMicrotask(() => startUploads(view, batch, options))`。
- `apply` 只保留 `uploadKey` meta 的触发语义（返回旧 state 或一个常量 state），不再存队列。
- `startUploads` 全部文件被过滤时也要走一次 `onError`，并确保队列已清空。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/extensions/image-upload.test.ts`
Expected: PASS（含并发、顺序、失败回滚既有用例）

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/extensions/image-upload.ts packages/core/src/extensions/image-upload.test.ts
git commit -m "fix(core): 上传队列移出事务元数据"
```

### Task C2: 上传位置映射与跨批顺序

**Files:**
- Modify: `packages/core/src/extensions/image-upload.ts`
- Test: `packages/core/src/extensions/image-upload.test.ts`

**Interfaces:**
- Covers: NEW-10、IMG-2。

- [ ] **Step 1: 写失败测试**

```ts
it('uploadImages 后同 tick clearContent 不抛 RangeError', async () => {
  const editor = createEditor('<p>很长的正文</p>');
  editor.commands.setTextSelection(5);
  editor.commands.uploadImages([file]);
  editor.commands.clearContent();
  await flushPromises();
  expect(editor.getHTML()).not.toContain('<img');
  expect(onError).toHaveBeenCalled();
});

it('同位置两批上传按发起顺序落盘', async () => {
  // A 先发起、B 后发起，B 先 resolve
  // 断言最终 HTML 中 A 在 B 前
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/extensions/image-upload.test.ts -t "clearContent|发起顺序"`
Expected: FAIL（RangeError / 顺序反转）

- [ ] **Step 3: 实现**

- 微任务启动时重新取位置并夹取：`const at = Math.min(batch.pos, view.state.doc.content.size)`；flush 前再次校验 `at <= doc.content.size`，不合法则走失败回调并清占位符。
- 每个 view 维护 `flushChain: Promise<void>`；`flushBatch` 串到链尾，保证先发起的批次先插入，即使后发起的先完成。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/extensions/image-upload.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/extensions/image-upload.ts packages/core/src/extensions/image-upload.test.ts
git commit -m "fix(core): 上传位置映射与批次顺序"
```

### Task C3: 只读 flush 与 AI 占位符丢失

**Files:**
- Modify: `packages/core/src/extensions/image-upload.ts`
- Test: `packages/core/src/extensions/image-upload.test.ts`

**Interfaces:**
- Covers: IMG-4、跨模块 X-3。

- [ ] **Step 1: 写失败测试**

```ts
it('上传在途切只读后不写文档，并上报失败', async () => {
  const editor = createEditor('<p>x</p>');
  const pending = deferred<string>();
  editor.commands.uploadImages([file]);
  editor.setEditable(false);
  pending.resolve('https://cdn/x.png');
  await flushPromises();
  expect(editor.getHTML()).not.toContain('<img');
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
});

it('占位符被 AI 生成替换后不静默丢图', async () => {
  // 启动上传 → aiStreamSet 替换空块 → resolve
  // 断言 onError 被调用而不是静默
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/extensions/image-upload.test.ts -t "在途切只读|占位符被 AI"`
Expected: FAIL

- [ ] **Step 3: 实现**

- `flushBatch` 开头：`if (!view.editable) { removePlaceholders(); onError({ code: 'failed', ... }); return; }`。
- 占位符找不到时：不再静默 `return`，调用 `onError({ code: 'failed', ... })`；若位置仍合法则插入到当前 batch 起点。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/extensions/image-upload.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/extensions/image-upload.ts packages/core/src/extensions/image-upload.test.ts
git commit -m "fix(core): 只读与占位符丢失时上报"
```

---

## 批次 D：Slash / 只读 / 表格（P2）

### Task D1: Slash 执行守卫

**Files:**
- Modify: `packages/core/src/extensions/slash-command.ts`
- Test: `packages/core/src/extensions/slash-command.test.ts`

**Interfaces:**
- Covers: KIT-1、KIT-4。
- Produces: `command` 在 `!editor.isEditable` 或 `enabled` 为 false 时返回 false；`allow` 同时拒绝行内 code mark。

- [ ] **Step 1: 写失败测试**

```ts
it('只读后已打开的 slash 命令不再改文档', () => {
  const editor = createEditor('<p></p>');
  const run = openSlash(editor, 'heading1');
  editor.setEditable(false);
  expect(run()).toBe(false);
  expect(editor.getHTML()).toBe('<p></p>');
});

it('行内 code mark 内不打开 slash 面板', () => {
  // 插入 <p><code>/</code></p>，断言 onStart 未触发
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/extensions/slash-command.test.ts -t "只读后|行内 code"`
Expected: FAIL

- [ ] **Step 3: 实现**

- `command` 开头：`if (!editor.isEditable) return false;`，并 `if (!resolveToggle(this.options.enabled, true)) return false;`（`enabled` 允许 boolean/getter）。
- `allow` 增加 `state.selection.$from.marks().some((m) => m.type.spec.code)` 与 `state.storedMarks` 检查。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/extensions/slash-command.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/extensions/slash-command.ts packages/core/src/extensions/slash-command.test.ts
git commit -m "fix(core): slash 命令复查只读与代码态"
```

### Task D2: Slash 面板外部点击与滚动

**Files:**
- Modify: `packages/vue/src/components/UeSlashMenu.vue`
- Modify: `packages/vue/src/UltraEditor.vue`
- Test: `packages/vue/src/components/UeSlashMenu.test.ts`

**Interfaces:**
- Covers: SLASH-UI（KIT-2 + SH-8 + TB-1）。

- [ ] **Step 1: 写失败测试**

```ts
it('外部 mousedown 关闭面板', async () => {
  const wrapper = mount(UeSlashMenu, { props: { visible: true } });
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await nextTick();
  expect(wrapper.emitted('close')).toBeTruthy();
});

it('scroll 时重新定位或关闭', async () => {
  // 监听 window scroll 后断言 emitted('close') 或 x/y 更新
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/components/UeSlashMenu.test.ts -t "外部 mousedown|scroll"`
Expected: FAIL

- [ ] **Step 3: 实现**

`UeSlashMenu` 在 `visible` 时注册 `window mousedown`（capture，排除自身）与 `scroll`/`resize`：

- 外部点击 → `emit('close')`。
- `scroll`/`resize` → 使用父级传入的 `clientRect` 函数重新计算 `x/y`（由 `UltraEditor` 的 `slashRender` 传入 `editor.view.coordsAtPos(range.from)`）；若拿不到则 `emit('close')`。
- 卸载/隐藏时全部移除。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/components/UeSlashMenu.test.ts packages/vue/src/UltraEditor.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/components/UeSlashMenu.vue packages/vue/src/UltraEditor.vue packages/vue/src/components/UeSlashMenu.test.ts
git commit -m "fix(vue): slash 面板外点与滚动处理"
```

### Task D3: 行拖拽残留监听与只读写入

**Files:**
- Modify: `packages/core/src/extensions/table-row.ts`
- Test: `packages/core/src/extensions/table-row.test.ts`

**Interfaces:**
- Covers: TBL-7。
- Produces: 新拖拽开始时先结束旧拖拽；`onUp` 在 `!view.editable` 时只清理不写文档。

- [ ] **Step 1: 写失败测试**

```ts
it('丢失 mouseup 后再次拖拽不会保留旧监听', () => {
  // 第一次 mousedown → 不派发 mouseup → 第二次 mousedown
  // 然后切只读并派发一次 mouseup
  // 断言文档无 height 写入
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/extensions/table-row.test.ts -t "丢失 mouseup"`
Expected: FAIL

- [ ] **Step 3: 实现**

- `mousedown` 开头：`if (dragging) endDrag?.(false);`。
- `onUp` 开头：`if (!view.editable) { detach(); return; }`。
- `cancel` 同时清理 cursor/class。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/extensions/table-row.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/extensions/table-row.ts packages/core/src/extensions/table-row.test.ts
git commit -m "fix(core): 行拖拽结束旧的监听"
```

### Task D4: 表格列宽、复制按钮与行高单位

**Files:**
- Modify: `packages/vue/src/UltraEditor.vue`
- Modify: `packages/core/src/extensions/code-block.ts`
- Modify: `packages/core/src/extensions/table-row.ts`
- Test: `packages/vue/src/UltraEditor.test.ts`、`packages/core/src/extensions/code-block.test.ts`、`table-row.test.ts`

**Interfaces:**
- Covers: TBL-1、TBL-3、TBL-4。

- [ ] **Step 1: 写失败测试**

```ts
it('只读挂载后切可编辑，列宽拖拽插件存在', async () => {
  const wrapper = mount(UltraEditor, { props: { editable: false } });
  await wrapper.setProps({ editable: true });
  const names = wrapper.vm.editor.view.state.plugins.map((p) => String(p.key));
  expect(names.some((n) => n.includes('columnResizing'))).toBe(true);
});

it('无剪贴板时不渲染复制按钮', () => {
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  const editor = createEditor('<pre><code>x</code></pre>');
  expect(editor.view.dom.querySelector('.ue-codeblock__copy')).toBeNull();
});

it('非 px 行高不被按 px 解析', () => {
  const editor = createEditor('<table><tbody><tr style="height: 2em"><td>x</td></tr></tbody></table>');
  expect(editor.getHTML()).not.toContain('height: 2px');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/UltraEditor.test.ts packages/core/src/extensions/code-block.test.ts packages/core/src/extensions/table-row.test.ts -t "列宽拖拽|复制按钮|非 px"`
Expected: FAIL

- [ ] **Step 3: 实现**

- `UltraEditor.vue`：`useEditor({ editable: true, ... })`，在 `onCreate` 中 `editor.setEditable(props.editable)`；`watch(editable)` 保持现有逻辑。
- `code-block.ts`：无 `navigator.clipboard` 时直接不创建/移除 copy 按钮（不依赖 `hidden`）。
- `table-row.ts` 的 `parseHTML`：仅接受 `^\d+(\.\d+)?px$`；其他单位返回 `null`（不写 height），避免 `parseInt` 误判。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/UltraEditor.test.ts packages/core/src/extensions/code-block.test.ts packages/core/src/extensions/table-row.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/UltraEditor.vue packages/core/src/extensions/code-block.ts packages/core/src/extensions/table-row.ts packages/vue/src/UltraEditor.test.ts packages/core/src/extensions/code-block.test.ts packages/core/src/extensions/table-row.test.ts
git commit -m "fix(core): 表格列宽复制与行高单位"
```

### Task D5: 分栏失败不吞查询文本

**Files:**
- Modify: `packages/core/src/extensions/slash-command.ts`
- Modify: `packages/vue/src/components/UeToolbar.vue`
- Test: `packages/core/src/extensions/slash-command.test.ts`

**Interfaces:**
- Covers: TBL-6（≡KIT-3）。

- [ ] **Step 1: 写失败测试**

```ts
it('列内执行 /columns 不删除查询文本', () => {
  const editor = createEditor(columnsHTML());
  const run = openSlash(editor, 'columns');
  const before = editor.getText();
  run();
  expect(editor.getText()).toContain('/columns');
  expect(editor.getText()).toBe(before);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/extensions/slash-command.test.ts -t "列内执行"`
Expected: FAIL（查询文本被删）

- [ ] **Step 3: 实现**

`columns` 条目在执行前先 `if (!editor.can().insertColumns(2)) return false;`，再 `deleteRange + insertColumns`。工具栏按钮复用同一 `can()` 判定；不可用时保持 disabled 并给出 title 提示。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/extensions/slash-command.test.ts packages/vue/src/components/UeToolbar.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/extensions/slash-command.ts packages/vue/src/components/UeToolbar.vue packages/core/src/extensions/slash-command.test.ts
git commit -m "fix(core): 分栏失败保留查询文本"
```

---

## 批次 E：浮层 / 工具栏（P2）

### Task E1: IME 组合态与顶层 Esc

**Files:**
- Create: `packages/core/src/utils/ime.ts`
- Modify: `packages/vue/src/components/UePrompt.vue`、`UeAiPanel.vue`、`UeDialog.vue`
- Test: `packages/core/src/utils/ime.test.ts`、对应组件测试

**Interfaces:**
- Produces: `export function isImeComposing(event: KeyboardEvent): boolean`（`event.isComposing || event.keyCode === 229`）。
- Covers: OV-1、OV-7。

- [ ] **Step 1: 写失败测试**

```ts
it('组合态 Enter 不提交 prompt', async () => {
  const wrapper = mount(UePrompt, { props: { open: true } });
  await wrapper.find('input').setValue('旧');
  const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await wrapper.find('input').trigger('keydown', event);
  expect(wrapper.emitted('confirm')).toBeUndefined();
});

it('对话框 Esc 不连带丢弃 AI 生成', async () => {
  // 打开 AI 面板 running + 打开 UeDialog；派发 Esc
  // 断言 AI 未被 discard，对话框关闭
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/core/src/utils/ime.test.ts packages/vue/src/components/UePrompt.test.ts -t "组合态"`
Expected: FAIL（模块不存在 / 会提交）

- [ ] **Step 3: 实现**

- 新增 `ime.ts` 与测试（覆盖 `isComposing` 与 `keyCode=229`）。
- `UePrompt`/`UeAiPanel` 的 Enter、`UeDialog`/`UePrompt`/`UeAiPanel` 的 Esc 开头 `if (isImeComposing(event)) return;`。
- 新增 `packages/vue/src/composables/useOverlayStack.ts`：`push(id)/pop(id)/isTop(id)`；`UeDialog` 打开时 push、关闭/卸载 pop；`UeAiPanel` 的 window Esc 只在 `isTop('ai-panel')` 时处理。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/core/src/utils/ime.test.ts packages/vue/src/components/UePrompt.test.ts packages/vue/src/components/UeDialog.test.ts packages/vue/src/components/UeAiPanel.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/utils/ime.ts packages/core/src/utils/ime.test.ts packages/vue/src/composables/useOverlayStack.ts packages/vue/src/composables/useOverlayStack.test.ts packages/vue/src/components/UePrompt.vue packages/vue/src/components/UeAiPanel.vue packages/vue/src/components/UeDialog.vue
git commit -m "fix(vue): IME 与顶层 Esc 处理"
```

### Task E2: 对话框滚动锁

**Files:**
- Modify: `packages/vue/src/components/UeDialog.vue`
- Modify: `packages/core/styles/editor.css`
- Test: `packages/vue/src/components/UeDialog.test.ts`

**Interfaces:**
- Covers: OV-2。

- [ ] **Step 1: 写失败测试**

```ts
it('打开时锁 body 滚动，关闭后恢复', async () => {
  const wrapper = mount(UeDialog, { props: { modelValue: true } });
  expect(document.body.style.overflow).toBe('hidden');
  await wrapper.setProps({ modelValue: false });
  expect(document.body.style.overflow).toBe('');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/components/UeDialog.test.ts -t "锁 body"`
Expected: FAIL

- [ ] **Step 3: 实现**

`UeDialog` 打开时记录 `body.style.overflow` 并设 `hidden`；关闭/卸载恢复。用计数支持嵌套（`useOverlayStack` 同文件或独立 `useScrollLock`）。CSS 给 `.ue-dialog` 与 `.ue-dialog__body` 加 `overscroll-behavior: contain`。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/components/UeDialog.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/components/UeDialog.vue packages/core/styles/editor.css packages/vue/src/components/UeDialog.test.ts
git commit -m "fix(vue): 对话框锁定背景滚动"
```

### Task E3: AI 面板 Esc 与重开聚焦

**Files:**
- Modify: `packages/vue/src/components/UeAiPanel.vue`
- Modify: `packages/vue/src/composables/useAi.ts`
- Test: `packages/vue/src/components/UeAiPanel.test.ts`

**Interfaces:**
- Covers: OV-3、OV-8。

- [ ] **Step 1: 写失败测试**

```ts
it('焦点离开输入框后 Esc 仍关闭面板', async () => {
  // prompt 阶段，focus 移到“确定”按钮，派发 window Esc
  // 断言 emitted('update:modelValue', false) 或 state.open=false
});
it('丢弃 prompt 后重开仍聚焦输入框', async () => {
  // start('write') → Esc → start('write') → activeElement === input
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/components/UeAiPanel.test.ts -t "焦点离开|重开仍聚焦"`
Expected: FAIL

- [ ] **Step 3: 实现**

- prompt 阶段在面板根节点注册 `@keydown.esc`（面板 `tabindex="-1"`），或在 open 时聚焦输入框并保留 `@keydown.esc`。
- `useAi.cleanup()` 把 `phase` 重置为 `'idle'`；`start()` 进入 prompt 时强制 `nextTick` 聚焦输入框。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/components/UeAiPanel.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/components/UeAiPanel.vue packages/vue/src/composables/useAi.ts packages/vue/src/components/UeAiPanel.test.ts
git commit -m "fix(vue): AI 面板关闭与重开聚焦"
```

### Task E4: 裁剪器旋转预览与解码失败

**Files:**
- Modify: `packages/vue/src/components/UeCropper.vue`
- Test: `packages/vue/src/components/UeCropper.test.ts`

**Interfaces:**
- Covers: OV-4、OV-6。

- [ ] **Step 1: 写失败测试**

```ts
it('横图旋转 90° 后按旋转包围盒缩放', async () => {
  // natural 800×600，stage 720×288
  // 断言 canvas style 宽高约为 216×288（或按旋转后 min scale）
});
it('源图解码失败时 emit error 并显示错误态', async () => {
  // fetchImage reject + img error
  expect(wrapper.emitted('error')).toBeTruthy();
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/components/UeCropper.test.ts -t "旋转 90|解码失败"`
Expected: FAIL

- [ ] **Step 3: 实现**

- `scale` 计算使用 `rotatedW/H`：`rotate % 180 === 0 ? natural.width : natural.height`。
- `<img>` 增加 `@error="onImageError"`；设置 `error` 状态、emit `error`、禁用旋转/确认。
- 内联 fallback fetch 检查 `response.ok`。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/components/UeCropper.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/components/UeCropper.vue packages/vue/src/components/UeCropper.test.ts
git commit -m "fix(vue): 裁剪旋转适配与错误态"
```

### Task E5: 气泡空选区与节点选区

**Files:**
- Modify: `packages/vue/src/components/UeBubbleMenu.vue`
- Test: `packages/vue/src/components/UeBubbleMenu.test.ts`

**Interfaces:**
- Covers: TB-2、TB-7。

- [ ] **Step 1: 写失败测试**

```ts
it('子菜单打开后选区塌缩则关闭菜单', async () => {
  // 打开 AI 子菜单 → 塌缩选区 → 断言菜单项消失 / ai 不被触发
});
it('NodeSelection 不显示文本格式气泡', async () => {
  // setNodeSelection(hr) → visible=false
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run packages/vue/src/components/UeBubbleMenu.test.ts -t "选区塌缩|NodeSelection"`
Expected: FAIL

- [ ] **Step 3: 实现**

- `update()`：`empty` 分支不再保留 `menuOpen` 的可见性——选区塌缩时 `menuOpen=false` 且 `visible=false`。
- 增加选区类型判断：仅 `TextSelection` 显示；`NodeSelection`/`CellSelection` 隐藏。
- `pick()` 开头再校验 `selection.empty === false`。

- [ ] **Step 4: 验证**

Run: `pnpm vitest run packages/vue/src/components/UeBubbleMenu.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/vue/src/components/UeBubbleMenu.vue packages/vue/src/components/UeBubbleMenu.test.ts
git commit -m "fix(vue): 气泡菜单校验选区类型"
```

---

## 批次 F：发布（P2）

### Task F1: 发布包 engines

**Files:**
- Modify: `packages/core/package.json`
- Modify: `packages/vue/package.json`
- Test: `scripts/smoke-dist.mjs`（增加断言）

**Interfaces:**
- Covers: PKG-1。

- [ ] **Step 1: 加断言（失败）**

在 `smoke-dist.mjs` 读取两个包的 `engines.node`，断言等于根 `package.json:engines.node`。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm test:dist`
Expected: FAIL（无 engines）

- [ ] **Step 3: 实现**

两个包加：

```json
"engines": { "node": "^20.19.0 || >=22.12.0" }
```

- [ ] **Step 4: 验证**

Run: `pnpm test:dist && npm pack --dry-run --workspace @ultra-editor/core`
Expected: PASS，发布清单含 engines

- [ ] **Step 5: 提交**

```bash
git add packages/core/package.json packages/vue/package.json scripts/smoke-dist.mjs
git commit -m "build: 发布包声明 Node 版本"
```

### Task F2: playground 冒烟纳入 verify

**Files:**
- Modify: `package.json`
- Modify: `.github/workflows/ci.yml`（如 verify 已被 CI 调用则无需改）
- Test: 运行 `pnpm verify`

**Interfaces:**
- Covers: PKG-2。

- [ ] **Step 1: 修改脚本**

`verify` 末尾追加 `&& pnpm build:playground`（或把 `build:playground` 拆为 `build + smoke` 后接入，避免重复 build）。

- [ ] **Step 2: 运行**

Run: `pnpm verify`
Expected: PASS，且能看到 playground chunk 断言输出

- [ ] **Step 3: 提交**

```bash
git add package.json
git commit -m "ci: 播放场冒烟纳入验证链"
```

---

## 批次汇总与提交边界

| 批次 | 任务 | 主要文件 | changeset |
|---|---|---|---|
| A | A1–A6 | core/ai-stream, core/ghost-text, providers, vue/useAi, UltraEditor | 需要 |
| B | B1–B9 | core/markdown/parse, serialize | 需要 |
| C | C1–C3 | core/image-upload | 需要 |
| D | D1–D5 | core/slash-command, table-row, code-block, vue/UeSlashMenu, UeToolbar | 需要 |
| E | E1–E5 | core/utils/ime, vue/overlays | 需要 |
| F | F1–F2 | package.json ×2, scripts | 不需要（构建） |

**执行顺序建议**：A → C → B → D → E → F。A 的生成锁与 C 的队列重构会影响后续测试的稳定性；B 与其他批次无耦合，可并行；D/E 依赖 A 的 `locked` 语义。

**每批次完成后**：`pnpm verify` 全绿 + 新增测试覆盖对应条目 + 更新 `final-report.md` 中该条目的状态（可选）。

## 回归测试清单（每个 P1/P2 至少一条）

- A1: 整文档替换后 set/discard 均 no-op。
- A2: 生成中工具栏不写文档、不 emit；discard 后 v-model 不滞留。
- A3: 源码模式三类外部写入不丢内容。
- A4: debounce flush 不含 AI 文本；只读 accept 返回 false。
- A5: 输入使建议失效后重新请求；Esc 后不重排。
- A6: 200 非 SSE 抛错；CRLF 正确分段且不含字面 `\r`。
- B1: 100KB 强调输入 <200ms 且语义不变。
- B2: 嵌套列表后段落保序；惰性续行归最内层。
- B3: 松散列表保持单列表。
- B4: 列表内代码块 ≥2 空行不拆列表。
- B5: 同层混合列表保持嵌套。
- B6: 空首段 + 块不逃出列表。
- B7: 标题尾部 `#` 往返保留。
- B8: link/image title 保留并转义；空 src 仍是图片。
- B9: 嵌套方括号链接；偶数反斜杠代码段。
- C1: 首个 uploadImages 不丢；同 tick 不重复上传。
- C2: clearContent 不抛 RangeError；跨批顺序稳定。
- C3: 只读 flush 不写文档并上报；占位符丢失上报。
- D1: 只读 slash 不执行；行内 code 不开面板。
- D2: 外部点击/滚动关闭或重定位。
- D3: 丢失 mouseup 后无残留写入。
- D4: 只读→可编辑列宽可用；无剪贴板无复制按钮；非 px 行高不误判。
- D5: 列内 /columns 不吞文本。
- E1: 组合态 Enter/Esc 不触发；顶层 Esc 不连带丢弃 AI。
- E2: 打开锁滚动、关闭恢复。
- E3: 焦点离开仍可 Esc；重开聚焦。
- E4: 旋转 90° 适配；解码失败 emit error。
- E5: 选区塌缩关闭；NodeSelection 不显示。
- F1: 发布包 engines 一致。
- F2: verify 包含 playground 冒烟。

## 风险与回滚

- **Markdown 解析器改动最大**：B2/B4/B5 共用 `blocks` 结构，建议同一批次内连续提交；每个任务前后都跑 `parse.test.ts` 全量，避免互相破坏。
- **上传队列重构**：C1 改变插件状态形状，若 `image-upload.test.ts` 中依赖 `pending` 的测试需同步改写；保留旧行为断言（失败回滚、批内顺序）。
- **表格构造期 editable**：A/D4 修改 `useEditor` 初始值，可能影响 SSR/hydration；若出现首帧可编辑闪烁，改为 `onBeforeMount` 里按 `props.editable` 设置，并加组件测试。
- **回滚粒度**：每个任务一个 commit，可按任务 revert；批次之间无数据库/外部状态变更。