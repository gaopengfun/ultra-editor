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

const ghostKey = new PluginKey<GhostPluginState>('ueGhostText');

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
export const GhostText = Extension.create<GhostTextOptions>({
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

          const request = async (editorView: EditorView) => {
            const provider = resolveProvider(options.provider);
            if (!provider || !resolveToggle(options.enabled)) return;
            if (!shouldSuggest(editorView.state, options.minChars)) return;

            const pos = editorView.state.selection.from;
            const context = editorView.state.doc.textBetween(
              Math.max(0, pos - options.contextLength),
              pos,
              '\n\n',
              ' '
            );
            if (!context.trim()) return;

            controller = new AbortController();
            const signal = controller.signal;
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
              if (!isAbortError(error)) {
                // 失败的建议不能留在屏幕上：已经流出的半截文本必须清掉，
                // 否则 Tab 会把不完整的内容插进正文。
                cancel();
                if (!editorView.isDestroyed) {
                  editorView.dispatch(
                    editorView.state.tr.setMeta(ghostKey, { clear: true } satisfies GhostMeta)
                  );
                }
              }
            }
          };

          const schedule = (editorView: EditorView) => {
            cancel();
            if (!resolveToggle(options.enabled) || !resolveProvider(options.provider)) return;
            if (!editorView.editable) return;
            if (!shouldSuggest(editorView.state, options.minChars)) return;
            timer = setTimeout(() => void request(editorView), resolveValue(options.delay));
          };

          return {
            update(editorView, prevState) {
              const current = ghostKey.getState(editorView.state);
              const previous = ghostKey.getState(prevState);

              // A suggestion is on screen: nothing to schedule.
              if (current?.suggestion) return;

              // One just went away — accepted with Tab, dismissed with Esc, or
              // invalidated by an edit / cursor move. Abort whatever is still
              // streaming: Esc changes neither the doc nor the selection, so
              // without this the request runs on and its next chunk puts the
              // dismissed suggestion straight back on screen.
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
