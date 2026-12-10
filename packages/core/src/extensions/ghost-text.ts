import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { resolveProvider, resolveToggle, type AIProviderSource, type Toggle } from '../ai/types';
import { isAbortError } from '../ai/engine';
import { isBrowser } from '../utils/env';
import { isAIStreaming } from './ai-stream';

export interface GhostTextOptions {
  /** Accepts a getter, so a provider that arrives after mount still works. */
  provider: AIProviderSource;
  /**
   * Off by default. Autocomplete fires on idle, which means it spends tokens
   * without anyone asking it to — that should be a deliberate choice.
   *
   * Accepts a getter so the host can toggle it at runtime.
   */
  enabled: Toggle;
  /** Idle time before a completion is requested, in ms. */
  delay: number | (() => number);
  /** Minimum characters in the current block before suggesting anything. */
  minChars: number;
  /** How much preceding text to send as context, in characters. */
  contextLength: number;
  locale?: string | (() => string);
  /** Badge shown beside the suggestion, e.g. "Tab to accept". */
  hint: string | (() => string);
}

const resolveValue = <T>(value: T | (() => T)): T =>
  typeof value === 'function' ? (value as () => T)() : value;

interface GhostState {
  text: string;
  pos: number;
}

interface GhostMeta {
  set?: GhostState;
  clear?: true;
}

/**
 * `dismissed` 回答“建议为什么消失”：Esc/Tab 是作者的明确表态，不该马上再问一次；
 * 输入或移动光标只是让旧建议过期，作者还在写，稍后应照常重新请求。
 */
interface GhostPluginState {
  suggestion: GhostState | null;
  dismissed: boolean;
}

const ghostKey = /*#__PURE__*/ new PluginKey<GhostPluginState>('ueGhostText');

export function ghostSuggestion(state: EditorState): GhostState | null {
  return ghostKey.getState(state)?.suggestion ?? null;
}

function ghostWidget(text: string, hint: string): HTMLElement {
  const span = document.createElement('span');
  span.className = 'ue-ghost';
  span.setAttribute('contenteditable', 'false');
  span.textContent = text;

  const badge = document.createElement('span');
  badge.className = 'ue-ghost__hint';
  badge.textContent = hint;
  span.appendChild(badge);

  return span;
}

/** Only suggest at the end of a text block with something already written. */
function shouldSuggest(state: EditorState, minChars: number): boolean {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  if (isAIStreaming(state)) return false;

  // For a TextSelection `empty` means anchor and head sit on the same position,
  // which is exactly when `$cursor` is non-null — so the check above has already
  // ruled this out. Kept as a type narrowing, not as a case that can happen.
  const { $cursor } = selection as TextSelection;
  /* v8 ignore next */
  if (!$cursor) return false;
  if (!$cursor.parent.isTextblock) return false;
  if ($cursor.parent.type.name === 'codeBlock') return false;

  // Mid-block completion would need to reason about the text after the cursor;
  // suggesting only at the end keeps the model's job — and ours — honest.
  if ($cursor.pos !== $cursor.end()) return false;

  return $cursor.parent.textContent.trim().length >= minChars;
}

/**
 * Inline autocomplete: after a pause, the model proposes a continuation which
 * renders as grey ghost text. Tab accepts it, Esc dismisses it, and typing
 * anything at all invalidates it.
 *
 * The suggestion is a decoration, never document content, so an ignored
 * suggestion cannot end up in the saved HTML.
 */
export const GhostText = /*#__PURE__*/ Extension.create<GhostTextOptions>({
  name: 'ghostText',

  addOptions() {
    return {
      provider: null,
      enabled: false,
      delay: 800,
      minChars: 8,
      contextLength: 2000,
      locale: undefined,
      hint: 'Tab'
    };
  },

  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => {
        const suggestion = ghostSuggestion(editor.state);
        if (!suggestion) return false;
        // 宿主可能在生成期间把补全关掉；关闭后不能再接受在途建议。
        if (!resolveToggle(this.options.enabled)) return false;
        editor
          .chain()
          .focus()
          .command(({ tr, dispatch }) => {
            // Guards the dry run Tiptap performs under `editor.can()`. A keyboard
            // shortcut is never dry-run, so nothing reaches this with no dispatch —
            // but a command that mutates during a probe is a trap worth keeping shut.
            /* v8 ignore else */
            if (dispatch) {
              tr.insertText(suggestion.text, suggestion.pos);
              tr.setMeta(ghostKey, { clear: true } satisfies GhostMeta);
            }
            return true;
          })
          .run();
        return true;
      },

      Escape: ({ editor }) => {
        if (!ghostSuggestion(editor.state)) return false;
        editor.view.dispatch(
          editor.state.tr.setMeta(ghostKey, { clear: true } satisfies GhostMeta)
        );
        return true;
      }
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    return [
      new Plugin<GhostPluginState>({
        key: ghostKey,

        state: {
          init: () => ({ suggestion: null, dismissed: false }),
          apply(tr, current) {
            const meta = tr.getMeta(ghostKey) as GhostMeta | undefined;
            // Esc、Tab 接受以及错误清空都走 `clear`：这是“用户主动关闭”，
            // update 里据此跳过重排。
            if (meta?.clear) return { suggestion: null, dismissed: true };
            if (meta?.set) return { suggestion: meta.set, dismissed: false };
            // Any edit or cursor move makes the suggestion stale. 作者仍在写，
            // 记下的是“过期”而不是“关闭”，下一次空闲应当重新请求。
            if (tr.docChanged || tr.selectionSet) {
              return { suggestion: null, dismissed: false };
            }
            return current;
          }
        },

        props: {
          decorations(state) {
            const suggestion = ghostSuggestion(state);
            if (!suggestion || !isBrowser()) return DecorationSet.empty;
            return DecorationSet.create(state.doc, [
              Decoration.widget(
                suggestion.pos,
                () => ghostWidget(suggestion.text, resolveValue(options.hint)),
                { side: 1 }
              )
            ]);
          }
        },

        view() {
          let timer: ReturnType<typeof setTimeout> | undefined;
          let controller: AbortController | undefined;

          const cancel = () => {
            clearTimeout(timer);
            controller?.abort();
            controller = undefined;
          };

          const clearSuggestion = (editorView: EditorView) => {
            // destroy 会先经 cancel() 清掉 controller，所以能走到这里的请求都
            // 还活着；这个判断只是挡住已销毁 view 的最后一道防线。
            /* v8 ignore if -- destroy 已把 controller 置空，正常不可达 */
            if (!editorView.isDestroyed) {
              editorView.dispatch(
                editorView.state.tr.setMeta(ghostKey, { clear: true } satisfies GhostMeta)
              );
            }
          };

          const request = async (editorView: EditorView) => {
            const provider = resolveProvider(options.provider);
            if (!provider || !resolveToggle(options.enabled)) return;
            // 只读切换已经由 view 的 update 统一收尾（取消计时器并中止请求）；
            // 这里再复检一次是防御：请求一旦被排入，也绝不向只读编辑器发出。
            /* v8 ignore if -- update 已同步取消排队请求，正常不可达 */
            if (!editorView.editable) return;
            if (!shouldSuggest(editorView.state, options.minChars)) return;

            const pos = editorView.state.selection.from;
            const context = editorView.state.doc.textBetween(
              Math.max(0, pos - options.contextLength),
              pos,
              '\n\n',
              ' '
            );
            if (!context.trim()) return;

            const requestController = new AbortController();
            controller = requestController;
            const signal = requestController.signal;
            let text = '';

            try {
              for await (const chunk of provider.stream(
                {
                  task: 'complete',
                  text: '',
                  context,
                  locale: options.locale ? resolveValue(options.locale) : undefined
                },
                signal
              )) {
                if (signal.aborted) return;
                // 运行中宿主关掉补全（getter 翻转不产生编辑器事件）：立即收尾，
                // 已经显示的建议也要清掉，否则 Tab 还能把它写进正文。
                if (
                  !resolveToggle(options.enabled) ||
                  resolveProvider(options.provider) !== provider
                ) {
                  cancel();
                  clearSuggestion(editorView);
                  return;
                }
                text += chunk;

                // The document may have moved on while the model was thinking.
                // Belt and braces: moving the cursor sets `selectionSet`, which
                // drives the view update into `cancel()`, so in practice the abort
                // check above catches this first.
                /* v8 ignore next */
                if (editorView.state.selection.from !== pos) return;
                if (!text.trim()) continue;

                editorView.dispatch(
                  editorView.state.tr.setMeta(ghostKey, {
                    set: { text, pos }
                  } satisfies GhostMeta)
                );
              }
            } catch (error) {
              // 旧请求被新请求取代后，它的迟到失败不再属于当前请求：既不能
              // 中止当前请求，也不能清掉新请求已经显示的建议。只有仍持有
              // controller 的请求才处理自己的失败。
              if (!isAbortError(error) && controller === requestController) {
                // 失败的建议不能留在屏幕上：已经流出的半截文本必须清掉，
                // 否则 Tab 会把不完整的内容插进正文。
                cancel();
                clearSuggestion(editorView);
              }
            }
          };

          const schedule = (editorView: EditorView) => {
            cancel();
            if (!resolveToggle(options.enabled) || !resolveProvider(options.provider)) return;
            // 只读由 update 顶部的守卫统一拦截，走到这里的编辑器一定可编辑。
            if (!shouldSuggest(editorView.state, options.minChars)) return;
            timer = setTimeout(() => void request(editorView), resolveValue(options.delay));
          };

          return {
            update(editorView, prevState) {
              const current = ghostKey.getState(editorView.state);
              const previous = ghostKey.getState(prevState);

              // `setEditable` 会经 view.updateState 走到这里：只读切换时，排队中的
              // 计时器、在途请求、已完整显示的建议都要一次收掉，否则只读文档里
              // 会留下一条 Tab 就能插入的灰字。
              if (!editorView.editable) {
                cancel();
                if (current?.suggestion) clearSuggestion(editorView);
                return;
              }

              // A suggestion is on screen: nothing to schedule.
              if (current?.suggestion) return;

              // 建议刚刚消失——可能是 Tab 接受、Esc 关闭，也可能是编辑或移动光标
              // 让它过期。无论哪种都中止还在流的请求：Esc 既不改文档也不改选区，
              // 不中止的话请求会继续跑，下一个分片又把已关闭的建议放回屏幕上。
              if (previous?.suggestion) {
                cancel();
                // 主动关闭后不再追问；输入或移动只是让建议过期，
                // 按 delay 重新排队，否则补全会停摆到下一次编辑。
                if (!current?.dismissed) schedule(editorView);
                return;
              }

              if (
                editorView.state.doc.eq(prevState.doc) &&
                editorView.state.selection.eq(prevState.selection)
              ) {
                return;
              }
              schedule(editorView);
            },
            destroy: cancel
          };
        }
      })
    ];
  }
});
