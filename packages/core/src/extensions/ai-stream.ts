import { Extension } from '@tiptap/core';
import type { Attrs, Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface AIStreamRange {
  from: number;
  to: number;
  /**
   * 区域是否吞掉了一个空块（`/write` 场景）：接受/丢弃时要把它放回去，
   * 否则撤销会落在一份悄悄丢了段落（或标题、代码块）的文档上。
   */
  consumedEmptyBlock?: boolean;
  /**
   * 被吞掉空块的快照。撤销时按原类型重建空标题、空代码块；没有快照的旧范围
   * 退化为空段落。仅当 `consumedEmptyBlock` 为 true 时存在。
   */
  originalBlock?: { type: string; attrs: Attrs };
  /**
   * 上一次渲染的累积文本。流式输出是追加的，下一次只需在尾部增量渲染，
   * 不必把整篇重新解析一遍。
   */
  renderedText?: string;
}

interface StreamMeta {
  set?: AIStreamRange;
  clear?: true;
}

const aiStreamKey = /*#__PURE__*/ new PluginKey<AIStreamRange | null>('ueAiStream');

export const AI_STREAM_TRANSACTION_META = 'ueAiStreamTransaction';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    aiStream: {
      /** Open a streaming region at the cursor (or replacing the selection). */
      aiStreamStart: () => ReturnType;
      /**
       * Render the accumulated text into the streaming region. Idempotent.
       *
       * 每次调用都会重新解析整段累积文本。请用 requestAnimationFrame 合帧、
       * 每帧最多调用一次——逐 chunk 调用会让长文本退化成 O(N²)。
       */
      aiStreamSet: (text: string) => ReturnType;
      /** Keep the generated text, as a single undoable step. */
      aiStreamAccept: () => ReturnType;
      /** Remove the generated text and leave the document as it was. */
      aiStreamDiscard: () => ReturnType;
    };
  }
}

/** Where the AI is currently writing, or null when it isn't. */
export function aiStreamRange(state: EditorState): AIStreamRange | null {
  return aiStreamKey.getState(state) ?? null;
}

export function isAIStreaming(state: EditorState): boolean {
  return aiStreamRange(state) !== null;
}

/** Whether a transaction only renders or rolls back a provisional AI result. */
export function isAIStreamTransaction(transaction: Transaction): boolean {
  return transaction.getMeta(AI_STREAM_TRANSACTION_META) === true;
}

/**
 * Turn plain model output into block nodes. Models emit prose with blank lines
 * between paragraphs and single newlines inside them, so that's what we honour —
 * a single `insertText` would bake the newlines in as literal characters.
 */
function textToNodes(text: string, schema: EditorState['schema']): ProseMirrorNode[] {
  const paragraph = schema.nodes.paragraph;
  const hardBreak = schema.nodes.hardBreak;

  // 有的网关会把换行改写成 CRLF；先统一成 `\n`，否则 `\r\n\r\n` 匹配不上
  // 段落分隔，字面 `\r` 还会作为普通字符写进文档。
  const normalized = text.replace(/\r\n?/g, '\n');

  return normalized.split(/\n{2,}/).map((block) => {
    const lines = block.split('\n');
    const content: ProseMirrorNode[] = [];
    lines.forEach((line, index) => {
      if (index > 0 && hardBreak) content.push(hardBreak.create());
      if (line) content.push(schema.text(line));
    });
    return paragraph.create(null, content);
  });
}

/**
 * Writes bypass history: the whole generation lands as one step on accept.
 *
 * `skipTrailingNode` 是给 StarterKit 的 trailing-node 插件的：文档以空代码块 /
 * 标题结尾时，它会因为一次文档变化补一个段落。流式渲染与丢弃都不是作者的
 * 编辑，补出来的段落会让「丢弃后不留痕迹」变成一句空话。
 */
const silent = (tr: Transaction) =>
  tr
    .setMeta('addToHistory', false)
    .setMeta(AI_STREAM_TRANSACTION_META, true)
    .setMeta('skipTrailingNode', true);

/**
 * What the streaming region should contain to be back where it started: nothing,
 * or the empty block the region swallowed on the way in.
 */
function undoTarget(state: EditorState, range: AIStreamRange): ProseMirrorNode[] {
  if (!range.consumedEmptyBlock) return [];
  const block = range.originalBlock;
  // 新范围一定带快照；旧范围（升级前创建）没有，退回空段落。
  /* v8 ignore next -- 同一编辑会话内产生的范围必然带快照 */
  if (!block) return [state.schema.nodes.paragraph.create()];
  // 快照来自同一个 schema（范围只存在于本次编辑会话），类型必然存在。
  return [state.schema.nodes[block.type].create(block.attrs)];
}

/**
 * Where a generation should be written, expressed at block granularity.
 *
 * This matters more than it looks. Writing paragraphs at an *inline* cursor makes
 * ProseMirror split the host block to fit them, which (a) leaves an orphaned
 * fragment outside the range we're tracking and (b) makes the range's end
 * unpredictable, so discarding no longer removes exactly what was added. Anchored
 * to a block edge, the nodes go in verbatim and the range arithmetic is exact.
 *
 * An empty block (the `/write` case — the slash text was just deleted) is
 * replaced outright; a block with content is appended after, so a continuation
 * never lands in the middle of the author's sentence.
 */
function blockTarget(state: EditorState): AIStreamRange {
  const $pos = state.doc.resolve(state.selection.to);

  let depth = $pos.depth;
  while (depth > 0 && !$pos.node(depth).isTextblock) depth--;

  if (depth === 0) {
    const pos = state.selection.to;
    return { from: pos, to: pos };
  }

  const block = $pos.node(depth);
  const start = $pos.before(depth);
  const end = $pos.after(depth);

  return block.content.size === 0
    ? {
        from: start,
        to: end,
        consumedEmptyBlock: true,
        originalBlock: { type: block.type.name, attrs: block.attrs }
      }
    : { from: end, to: end };
}

/**
 * 事务是否整篇替换了文档：setContent / setMarkdown / clear / modelValue 同步
 * 和源码模式切换都走这条路径。区间被 mapping 扩成全文后就失去意义——后续
 * chunk 会覆盖宿主刚写入的内容，accept/discard 也会改掉新文档。识别出整篇
 * 替换直接作废区间，比事后修正可靠。
 */
function replacesWholeDoc(tr: Transaction, oldDoc: ProseMirrorNode): boolean {
  return tr.steps.some((step) => {
    if (!(step instanceof ReplaceStep)) return false;
    return step.from === 0 && step.to === oldDoc.content.size;
  });
}

/**
 * The document side of AI generation: a region that the model streams into,
 * visibly marked, which the user can then keep or throw away.
 *
 * The generated text is written with history disabled and only replayed as a
 * real edit when accepted, so a rejected generation leaves no trace and an
 * accepted one is a single Ctrl-Z away — rather than a hundred of them, one per
 * streamed chunk.
 */
export const AIStream = /*#__PURE__*/ Extension.create({
  name: 'aiStream',

  addCommands() {
    return {
      // Tiptap hands each command the transaction it is going to dispatch; `dispatch`
      // itself is only a marker (it is undefined during `can()` probes). Commands
      // therefore mutate `tr` — building a fresh `state.tr` and dispatching that
      // silently does nothing.
      aiStreamStart:
        () =>
        ({ state, tr, dispatch }) => {
          if (aiStreamRange(state)) return false;
          if (dispatch) {
            silent(tr).setMeta(aiStreamKey, { set: blockTarget(state) } satisfies StreamMeta);
          }
          return true;
        },

      aiStreamSet:
        (text) =>
        ({ state, tr, dispatch }) => {
          const range = aiStreamRange(state);
          if (!range) return false;
          if (dispatch) {
            // 网关可能把换行改写成 CRLF。增量判定、`\n\n` 边界与写入文档必须
            // 看同一份归一化文本，否则跨 chunk 的段落分隔会被当成行内文本。
            const normalized = text.replace(/\r\n?/g, '\n');
            const previous = range.renderedText;
            // 流式文本是追加的；只有尾块会变，前面的段落已经定型。
            const appendOnly = previous !== undefined && normalized.startsWith(previous);
            const delta = previous === undefined ? normalized : normalized.slice(previous.length);
            // 区间里的节点只由 `textToNodes` 写出来（都是段落）；空区间没有尾块。
            const hasRegion = range.from < range.to;
            const boundary = previous?.lastIndexOf('\n\n') ?? -1;

            if (
              appendOnly &&
              hasRegion &&
              !(previous!.endsWith('\n') && delta.startsWith('\n')) &&
              !delta.includes('\n\n')
            ) {
              // 仍在同一段里：只把新增的行内内容接到段尾，代价与 delta 成正比。
              const inline = textToNodes(delta, state.schema)[0].content;
              if (inline.size) silent(tr).insert(range.to - 1, inline);
            } else if (appendOnly && hasRegion && boundary >= 0) {
              // 当前段落已经定型；只重画它和新增的块，前面的段落不动。
              const tail = normalized.slice(boundary + 2);
              const lastSize = state.doc.resolve(range.to).nodeBefore!.nodeSize;
              // 走到这里 delta 必非空（要么跨段、要么含空行），tail 不可能为空。
              silent(tr).replaceWith(
                range.to - lastSize,
                range.to,
                textToNodes(tail, state.schema)
              );
            } else {
              // 首次渲染，或宿主改写了累积文本：整段重画。
              silent(tr).replaceWith(
                range.from,
                range.to,
                normalized ? textToNodes(normalized, state.schema) : []
              );
            }

            // Take the end from the transaction's own mapping rather than summing
            // node sizes: if ProseMirror adjusts the slice to fit, the mapping is
            // right and the arithmetic is not.
            tr.setMeta(aiStreamKey, {
              set: {
                from: range.from,
                to: tr.mapping.map(range.to, 1),
                consumedEmptyBlock: range.consumedEmptyBlock,
                originalBlock: range.originalBlock,
                // 存归一化后的文本，下一次增量比较才与写入文档的内容一致。
                renderedText: normalized
              }
            } satisfies StreamMeta);
          }
          return true;
        },

      aiStreamAccept:
        () =>
        ({ state, tr, dispatch, view }) => {
          const range = aiStreamRange(state);
          if (!range) return false;
          if (!dispatch || !view) return true;

          // Accept needs two transactions — a history-less rollback and a real
          // edit — so it drives the view itself and tells Tiptap not to dispatch
          // the (now stale) transaction it prepared.
          tr.setMeta('preventDispatch', true);

          // Lift the generated nodes straight out of the document: no second copy
          // of the text to keep in sync, and marks and structure survive exactly.
          const generated = view.state.doc.slice(range.from, range.to).content;

          const restored = undoTarget(view.state, range);
          const restoredSize = restored.reduce((size, node) => size + node.nodeSize, 0);

          const rollback = silent(view.state.tr.replaceWith(range.from, range.to, restored));
          rollback.setMeta(aiStreamKey, { clear: true } satisfies StreamMeta);
          view.dispatch(rollback);

          if (generated.size === 0) return true;

          // Re-applied as one ordinary edit, so undo removes the whole passage at
          // once instead of unwinding it one streamed chunk at a time — and lands
          // back on the pre-generation document, empty paragraph included.
          view.dispatch(
            view.state.tr.replaceWith(range.from, range.from + restoredSize, generated)
          );
          return true;
        },

      aiStreamDiscard:
        () =>
        ({ state, tr, dispatch }) => {
          const range = aiStreamRange(state);
          if (!range) return false;
          if (dispatch) {
            silent(tr)
              .replaceWith(range.from, range.to, undoTarget(state, range))
              .setMeta(aiStreamKey, { clear: true } satisfies StreamMeta);
          }
          return true;
        }
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<AIStreamRange | null>({
        key: aiStreamKey,
        state: {
          init: () => null,
          apply(tr, current) {
            const meta = tr.getMeta(aiStreamKey) as StreamMeta | undefined;
            if (meta?.clear) return null;
            if (meta?.set) return meta.set;
            if (!current) return null;
            // 宿主整篇换文档时区间同步作废，命令层看到 null 就不会再写文档。
            if (replacesWholeDoc(tr, tr.before)) return null;
            return {
              from: tr.mapping.map(current.from, -1),
              to: tr.mapping.map(current.to, 1),
              // Carry the flag through the mapping: any foreign transaction (a
              // click's selection change is enough) lands here, and dropping it
              // would make accept/discard forget to restore the swallowed block.
              consumedEmptyBlock: current.consumedEmptyBlock,
              originalBlock: current.originalBlock,
              // 增量渲染的基线同样要跟着区间活下来。
              renderedText: current.renderedText
            };
          }
        },
        props: {
          decorations(state) {
            const range = aiStreamKey.getState(state);
            if (!range || range.from === range.to) return DecorationSet.empty;
            return DecorationSet.create(state.doc, [
              Decoration.inline(range.from, range.to, { class: 'ue-ai-streamed' })
            ]);
          }
        }
      })
    ];
  }
});
