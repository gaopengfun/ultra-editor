import { onScopeDispose, reactive, shallowRef, type Ref } from 'vue';
import type { Editor } from '@tiptap/vue-3';
import type { Transaction } from '@tiptap/pm/state';
import {
  runAITask,
  SELECTION_TASKS,
  type AIProvider,
  type AIRun,
  type AITask,
  type LocaleName,
  type Translator
} from '@ultra-editor/core/lean';

export type AIPhase = 'idle' | 'prompt' | 'running' | 'done' | 'error';
/** `insert` streams into the document; `transform` streams into a preview panel. */
export type AIMode = 'insert' | 'transform';

export interface AIPanelState {
  open: boolean;
  phase: AIPhase;
  mode: AIMode;
  task: AITask;
  instruction: string;
  text: string;
  error: string;
  anchor: { x: number; y: number };
}

/** Tasks that can't run until the user says *what* — a language, a tone, a brief. */
const NEEDS_INSTRUCTION: AITask[] = ['write', 'custom', 'translate', 'changeTone'];

const CONTEXT_LENGTH = 2000;

/** Matches the panel's max width / typical height in the stylesheet. */
const PANEL_WIDTH = 560;
const PANEL_HEIGHT = 240;
const MARGIN = 16;

/**
 * 模型输出里的换行可能来自 Windows 网关（CRLF）。先归一化，段落分隔与行内
 * 换行才和 LF 走同一条路径；否则字面 `\r` 会写进文档，`\r\n\r\n` 也认不出来。
 */
const normalizeNewlines = (text: string) => text.replace(/\r\n?/g, '\n');

/** Model output as block content: one paragraph per blank-line-separated block. */
function blockContent(text: string) {
  return normalizeNewlines(text)
    .split(/\n{2,}/)
    .map((block) => ({
      type: 'paragraph',
      // Every caller trims first, so `split` cannot hand back an empty block here.
      // Kept because an empty text node is invalid in ProseMirror and throws.
      /* v8 ignore next */
      content: block ? [{ type: 'text', text: block.replace(/\n/g, ' ') }] : []
    }));
}

/**
 * Model output as inline content.
 *
 * Replacing a few selected words with a *paragraph* would tear the surrounding
 * paragraph into three, so a selection that lives inside one text block gets
 * inline content back — line breaks become hard breaks, not new blocks.
 */
function inlineContent(text: string) {
  const lines = normalizeNewlines(text).split(/\n+/).filter(Boolean);
  return lines.flatMap((line, index) =>
    index === 0
      ? [{ type: 'text', text: line }]
      : [{ type: 'hardBreak' }, { type: 'text', text: line }]
  );
}

interface Target {
  from: number;
  to: number;
  valid: boolean;
  /** True when the selection sits inside a single text block without filling it. */
  inline: boolean;
  /** Position just after the block holding the selection — where "insert below" goes. */
  blockAfter: number;
}

export interface AIController {
  state: AIPanelState;
  /**
   * 文档是否被一次 insert 生成占着（只读语义）。
   *
   * insert 会把未决的模型输出直接写进文档，所以宿主 chrome 必须据此收起一切
   * 会写文档的入口；transform 只把结果流进面板，不锁。
   */
  locked: Ref<boolean>;
  start: (task: AITask) => void;
  submit: () => void;
  stop: () => void;
  retry: () => void;
  /** 返回是否真的落笔；宿主只读时拒绝接受，返回 `false`。 */
  accept: (placement?: 'replace' | 'below') => boolean;
  discard: () => void;
}

/**
 * Orchestrates one AI generation at a time.
 *
 * Generation into the document goes through the AIStream extension, so a discarded
 * result leaves nothing behind and an accepted one is a single undo step. Selection
 * transforms stream into the panel instead, letting the author compare the
 * suggestion against the original before committing to it.
 */
export function useAi(
  editor: Ref<Editor | undefined>,
  provider: Ref<AIProvider | null | undefined>,
  t: Ref<Translator>,
  locale: Ref<LocaleName>,
  isEditable: () => boolean,
  /**
   * 加锁前的回调：此刻文档里还只有用户自己的内容。宿主用它记下快照，
   * 供「生成中途卸载」时补发锁前排队的编辑。
   */
  beforeInsertLock?: () => void
): AIController {
  const state = reactive<AIPanelState>({
    open: false,
    phase: 'idle',
    mode: 'insert',
    task: 'continue',
    instruction: '',
    text: '',
    error: '',
    anchor: { x: 0, y: 0 }
  });

  let run: AIRun | null = null;
  let target: Target | null = null;
  let context = '';
  // 模板要跟着生成状态重渲染，所以锁必须是响应式的；宿主只读，写入口留在本文件。
  const locked = shallowRef(false);
  let lockedEditor: Editor | null = null;
  let watchedEditor: Editor | null = null;
  let renderFrame: number | null = null;
  let pendingInsertText: string | null = null;
  /**
   * transform 模式的预览文本。和 insert 一样按帧合帧：每个 chunk 都直接赋值
   * 会让面板对整段已生成文本重绘一次，长输出退化成 O(n²)。
   */
  let pendingTransformText: string | null = null;
  /**
   * Bumped whenever a run is abandoned. `abort()` only resolves on a later
   * microtask, so a replaced run still gets its `onAbort`/`onChunk` after its
   * successor has already set `phase` to running — without a token to check, the
   * dead run stomps the live one's state back to `done`.
   */
  let generation = 0;

  function cancelPendingRender() {
    if (renderFrame !== null) cancelAnimationFrame(renderFrame);
    renderFrame = null;
    pendingInsertText = null;
    pendingTransformText = null;
  }

  function flushPendingRender(mine: number) {
    if (renderFrame !== null) cancelAnimationFrame(renderFrame);
    renderFrame = null;
    if (mine !== generation) {
      pendingInsertText = null;
      pendingTransformText = null;
      return;
    }
    if (pendingInsertText !== null) {
      const text = pendingInsertText;
      pendingInsertText = null;
      state.text = text;
      editor.value?.commands.aiStreamSet(text);
    }
    if (pendingTransformText !== null) {
      state.text = pendingTransformText;
      pendingTransformText = null;
    }
  }

  function scheduleInsertRender(text: string, mine: number) {
    pendingInsertText = text;
    if (renderFrame !== null) return;
    renderFrame = requestAnimationFrame(() => flushPendingRender(mine));
  }

  function scheduleTransformRender(text: string, mine: number) {
    pendingTransformText = text;
    if (renderFrame !== null) return;
    renderFrame = requestAnimationFrame(() => flushPendingRender(mine));
  }

  /**
   * The document stays editable while a transform streams into the panel, so the
   * positions captured at start can be anywhere by the time the user accepts.
   * Ride every transaction's mapping to keep them pointing at the same text —
   * otherwise "replace" overwrites an unrelated span, or throws when the captured
   * range now falls outside the document.
   */
  const followEdits = ({ transaction }: { transaction: Transaction }) => {
    if (!target || !transaction.docChanged) return;
    const size = transaction.doc.content.size;
    let from = target.from;
    let to = target.to;
    let blockAfter = target.blockAfter;
    let valid = target.valid;
    // 光标型目标没有可替换的区间。把它当成区间去映射，会在一次整篇替换后
    // 膨胀成整篇新文档，accept 时把宿主刚写入的内容整个换掉。
    const collapsed = from === to;

    for (const map of transaction.mapping.maps) {
      if (collapsed) {
        // 只映射这一个点，并保持塌缩。位置随删除一起消失时目标失效，
        // 不再往新文档里写 AI 结果。
        const mapped = map.mapResult(from, -1);
        if (mapped.deleted) valid = false;
        from = mapped.pos;
        to = mapped.pos;
      } else {
        if (from < to) {
          map.forEach((oldStart, oldEnd) => {
            if (oldEnd > oldStart && oldStart <= from && oldEnd >= to) valid = false;
          });
        }
        const nextFrom = map.map(from, -1);
        const nextTo = map.map(to, 1);
        from = Math.min(nextFrom, nextTo);
        to = Math.max(nextFrom, nextTo);
      }
      blockAfter = map.map(blockAfter, 1);
    }

    if (!collapsed && from === to) valid = false;
    target = {
      ...target,
      valid,
      from: Math.min(from, size),
      to: Math.min(to, size),
      blockAfter: Math.min(blockAfter, size)
    };
  };

  function watchEdits(on: boolean) {
    const instance = editor.value;
    if (!on) {
      watchedEditor?.off('transaction', followEdits);
      watchedEditor = null;
      return;
    }
    if (!instance || watchedEditor === instance) return;
    watchedEditor?.off('transaction', followEdits);
    instance.on('transaction', followEdits);
    watchedEditor = instance;
  }

  function anchorToCursor(instance: Editor) {
    const coords = instance.view.coordsAtPos(instance.state.selection.to);
    state.anchor = {
      x: Math.max(MARGIN, Math.min(coords.left, window.innerWidth - PANEL_WIDTH - MARGIN)),
      y: Math.max(MARGIN, Math.min(coords.bottom + 8, window.innerHeight - PANEL_HEIGHT - MARGIN))
    };
  }

  function capture(instance: Editor) {
    const { from, to, $from, $to } = instance.state.selection;

    const sameBlock = $from.sameParent($to);
    const fillsBlock =
      sameBlock && $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size;

    target = {
      from,
      to,
      valid: true,
      inline: sameBlock && $from.parent.isTextblock && !fillsBlock,
      blockAfter: $to.depth > 0 ? $to.after($to.depth) : to
    };

    context = instance.state.doc.textBetween(Math.max(0, from - CONTEXT_LENGTH), from, '\n\n', ' ');
  }

  /** Locking is only for insert mode, where the model writes into the live document. */
  function lockEditor(on: boolean) {
    const instance = editor.value;
    if (on) {
      locked.value = true;
      lockedEditor = instance!;
      instance!.setEditable(false);
      return;
    }
    if (!locked.value) return;
    locked.value = false;
    // Restore what the host currently wants, not what was true when we locked —
    // `editable` may have been switched to false while the model was writing.
    const targetEditor = lockedEditor!;
    if (!targetEditor.isDestroyed) targetEditor.setEditable(isEditable());
    lockedEditor = null;
  }

  /**
   * Let go of the running generation: stop the stream and disown its callbacks.
   * Always abort — an orphaned stream keeps costing money after nobody is watching.
   */
  function abandon() {
    run?.abort();
    run = null;
    cancelPendingRender();
    generation += 1;
  }

  function execute() {
    const instance = editor.value;
    const ai = provider.value;
    if (!instance || !ai) {
      state.phase = 'error';
      state.error = t.value('ai.noProvider');
      return;
    }

    if (state.mode === 'transform' && (!target || !target.valid)) {
      watchEdits(false);
      state.phase = 'error';
      state.error = t.value('ai.selectionChanged');
      return;
    }

    // 宿主在 prompt 阶段切了只读：insert 会把未接受的模型输出直接写进文档，
    // 只读编辑器不能接受这次生成。
    if (state.mode === 'insert' && !isEditable()) {
      state.phase = 'idle';
      state.open = false;
      state.text = '';
      return;
    }

    // Starting again while one is in flight replaces it; the old one must not be
    // left streaming into the state this run now owns.
    abandon();
    const mine = generation;

    // insert 模式的 prompt 阶段没有 followEdits，文档可能已经变短；越界的
    // `textBetween` 会抛 RangeError，让「确定」按钮静默无响应。
    const docSize = instance.state.doc.content.size;
    const from = target ? Math.min(target.from, docSize) : 0;
    const to = target ? Math.min(target.to, docSize) : 0;
    const selectionText = target
      ? instance.state.doc.textBetween(Math.min(from, to), Math.max(from, to), '\n\n', ' ')
      : '';

    state.phase = 'running';
    state.text = '';
    state.error = '';

    const insert = state.mode === 'insert';
    if (insert) {
      // 先让宿主记下加锁前的文档：一旦开始锁，flush 就会暂缓，而流式输出
      // 会写进同一篇文档，之后再也分不清哪些是用户输入。
      beforeInsertLock?.();
      instance.commands.aiStreamStart();
      lockEditor(true);
    } else {
      watchEdits(true);
    }

    run = runAITask(
      ai,
      {
        task: state.task,
        text: selectionText,
        context,
        instruction: state.instruction || undefined,
        locale: locale.value
      },
      {
        onChunk: (_chunk, accumulated) => {
          /* v8 ignore next -- an abandoned run is routed to onAbort by runAITask */
          if (mine !== generation) return;
          if (insert) scheduleInsertRender(accumulated, mine);
          else scheduleTransformRender(accumulated, mine);
        },
        onDone: () => {
          /* v8 ignore next -- an abandoned run is routed to onAbort by runAITask */
          if (mine !== generation) return;
          flushPendingRender(mine);
          state.phase = 'done';
        },
        // The only handler an abandoned run can still reach: `abort()` settles on a
        // later microtask, by which point its replacement has already set `running`.
        // The other three are unreachable once aborted — runAITask stops pulling
        // chunks and routes the outcome here rather than to done/error.
        onAbort: () => {
          if (mine === generation) {
            flushPendingRender(mine);
            state.phase = 'done';
          }
        },
        onError: (error) => {
          /* v8 ignore next -- an abandoned run is routed to onAbort by runAITask */
          if (mine !== generation) return;
          cancelPendingRender();
          state.phase = 'error';
          state.error = error.message || t.value('ai.failed');
          if (insert) {
            editor.value?.commands.aiStreamDiscard();
            lockEditor(false);
          }
        }
      }
    );

    void run.done.catch(() => {
      // Already surfaced through onError; swallow so it isn't an unhandled rejection.
    });
  }

  function start(task: AITask) {
    const instance = editor.value;
    if (!instance) return;

    const nextMode = SELECTION_TASKS.includes(task) ? 'transform' : 'insert';
    if (state.open) {
      abandon();
      watchEdits(false);
      // 未结束的 insert 生成一律先丢弃：旧区域还在时 aiStreamStart 会返回
      // false（返回值无人检查），新内容就会继续写进上一次的区域，而不是当前选区。
      if (state.mode === 'insert') {
        instance.commands.aiStreamDiscard();
        lockEditor(false);
      }
    }

    capture(instance);
    anchorToCursor(instance);

    state.task = task;
    state.mode = nextMode;
    state.instruction = '';
    state.text = '';
    state.error = '';
    state.open = true;

    if (NEEDS_INSTRUCTION.includes(task)) {
      state.phase = 'prompt';
      if (nextMode === 'transform') watchEdits(true);
      return;
    }
    execute();
  }

  function submit() {
    if (!state.instruction.trim()) return;
    execute();
  }

  function stop() {
    run?.abort();
  }

  function cleanup() {
    abandon();
    watchEdits(false);
    lockEditor(false);
    target = null;
    state.open = false;
    // 回到静止态。prompt 任务被丢弃后若仍停在 prompt，重开同类任务就不是一次
    // 状态跃迁，依赖 phase 变化去聚焦输入框的逻辑会被整段跳过，按键落回正文。
    state.phase = 'idle';
    state.text = '';
    state.instruction = '';
  }

  function accept(placement: 'replace' | 'below' = 'replace'): boolean {
    // 宿主的可编辑意图，而不是 `editor.isEditable`：insert 生成期间编辑器被内部
    // 锁成只读，但那正是接受要处理的合法状态，不能据此拒绝。
    if (!isEditable()) return false;
    const instance = editor.value;
    if (!instance) return false;

    if (state.mode === 'insert') {
      flushPendingRender(generation);
      // 先解锁再接受：`aiStreamAccept` 的第二笔事务是一次普通编辑，会经过
      // `onUpdate` 的锁守卫；锁着接受的话宿主永远收不到最终文档。
      lockEditor(false);
      const wrote = instance.commands.aiStreamAccept();
      cleanup();
      return wrote;
    }

    // transform 的预览按帧合帧；接受前先把最后一帧落进 state，否则读到的是
    // 上一帧的文本。
    flushPendingRender(generation);
    const text = state.text.trim();
    if (!text || !target) {
      cleanup();
      return false;
    }
    if (!target.valid) {
      watchEdits(false);
      state.phase = 'error';
      state.error = t.value('ai.selectionChanged');
      return false;
    }

    // `target` has been ridden through every edit since capture, so these are the
    // live positions of the original selection.
    const { from, to, blockAfter, inline } = target;

    let wrote: boolean;
    if (placement === 'replace') {
      const content = inline ? inlineContent(text) : blockContent(text);
      wrote = instance.chain().focus().insertContentAt({ from, to }, content).run();
    } else {
      // "Below" always means a new block after the one being worked on — never
      // spliced into the middle of the host paragraph.
      wrote = instance.chain().focus().insertContentAt(blockAfter, blockContent(text)).run();
    }
    cleanup();
    return wrote;
  }

  function discard() {
    const instance = editor.value ?? lockedEditor;
    run?.abort();
    if (instance && !instance.isDestroyed) instance.commands.aiStreamDiscard();
    lockEditor(false);
    cleanup();
  }

  /** Throw away the previous attempt — including whatever it wrote — and run again. */
  function retry() {
    abandon();
    if (state.mode === 'insert') {
      editor.value?.commands.aiStreamDiscard();
      lockEditor(false);
    } else {
      watchEdits(false);
    }
    execute();
  }

  // A route change mid-generation must not leave the stream running.
  onScopeDispose(() => {
    abandon();
    watchEdits(false);
    const instance = editor.value ?? lockedEditor;
    if (instance && !instance.isDestroyed) instance.commands.aiStreamDiscard();
    lockEditor(false);
  });

  return { state, locked, start, submit, stop, retry, accept, discard };
}
