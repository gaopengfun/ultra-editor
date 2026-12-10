import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TextSelection } from '@tiptap/pm/state';
import { createUltraKit } from '../kit';
import { AIAbortError } from '../ai/engine';
import type { AIProvider, AIProviderSource, AIRequest, Toggle } from '../ai/types';
import { GhostText, ghostSuggestion } from './ghost-text';

const CONTENT = '<p>正文内容</p>';
const DELAY = 10;
const GAP = 5;
const HINT = 'Tab 采纳';

interface GhostOptions {
  enabled?: Toggle;
  delay?: number | (() => number);
  minChars?: number;
  contextLength?: number;
  hint?: string;
}

function makeEditor(provider: AIProviderSource, ghost: GhostOptions = {}, content = CONTENT) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  return new Editor({
    element,
    content,
    extensions: createUltraKit({
      ai: {
        provider,
        ghostText: { enabled: true, delay: DELAY, minChars: 3, hint: HINT, ...ghost }
      }
    })
  });
}

/**
 * Yields its chunks a timer apart so a test can act mid-stream — and is
 * deliberately deaf to `signal`: it keeps producing after an abort, which is the
 * only way the extension's own abort handling becomes observable.
 */
function fake(chunks: string[], gap = GAP) {
  const seen: AIRequest[] = [];
  const stream = vi.fn(async function* (request: AIRequest): AsyncGenerator<string> {
    seen.push(request);
    for (const chunk of chunks) {
      await new Promise((resolve) => setTimeout(resolve, gap));
      yield chunk;
    }
  });
  return { provider: { stream } satisfies AIProvider, stream, seen };
}

function failing(error: unknown) {
  // eslint-disable-next-line require-yield
  const stream = vi.fn(async function* (): AsyncGenerator<string> {
    await Promise.resolve();
    throw error;
  });
  return { provider: { stream } satisfies AIProvider, stream };
}

/** The end of the only text block in a single-block fixture. */
const endOf = (target: Editor) => target.state.doc.content.size - 1;

const ghostEl = (target: Editor) => target.view.dom.querySelector('.ue-ghost');

/** Tab and Escape live in a keymap plugin — go through the view's prop chain so
 *  the handler's own return value (handled / fell through) is visible. */
function press(target: Editor, key: string): boolean {
  const event = new KeyboardEvent('keydown', { key });
  return target.view.someProp('handleKeyDown', (handler) => handler(target.view, event)) === true;
}

/** Fires the idle timer and lets every chunk of a `fake` stream land. */
const settle = () => vi.advanceTimersByTimeAsync(DELAY + GAP * 10);

let editor: Editor;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
});

afterEach(() => {
  editor.destroy();
  vi.useRealTimers();
});

describe('GhostText', () => {
  it('has no suggestion until the model proposes one', () => {
    editor = makeEditor(null);
    expect(ghostSuggestion(editor.state)).toBeNull();
  });

  it('proposes a completion once the author has been idle for `delay`', async () => {
    const { provider, stream, seen } = fake(['续写', '内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    expect(stream).not.toHaveBeenCalled();

    await settle();

    expect(stream).toHaveBeenCalledTimes(1);
    expect(seen[0]).toEqual({
      task: 'complete',
      text: '',
      context: '正文内容',
      locale: 'zh-CN'
    });
    // Chunks are deltas, so the widget shows everything streamed so far.
    expect(ghostSuggestion(editor.state)).toEqual({ text: '续写内容', pos: 5 });
  });

  it('omits locale when the standalone extension has none configured', async () => {
    const { provider, seen } = fake(['续写']);
    const element = document.createElement('div');
    document.body.appendChild(element);
    editor = new Editor({
      element,
      content: CONTENT,
      extensions: [
        StarterKit,
        GhostText.configure({
          provider,
          enabled: true,
          delay: DELAY,
          minChars: 3,
          contextLength: 2000,
          hint: HINT
        })
      ]
    });

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(seen[0]?.locale).toBeUndefined();
  });

  it('draws the suggestion as a widget carrying the configured hint', async () => {
    const { provider } = fake(['续写内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    const ghost = ghostEl(editor);
    expect(ghost).not.toBeNull();
    expect(ghost?.textContent).toContain('续写内容');
    expect(ghost?.getAttribute('contenteditable')).toBe('false');
    expect(ghost?.querySelector('.ue-ghost__hint')?.textContent).toBe(HINT);
  });

  it('keeps the suggestion out of the document, so an ignored one cannot be saved', async () => {
    const { provider } = fake(['续写内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(ghostEl(editor)).not.toBeNull();
    expect(editor.getHTML()).toBe(CONTENT);
    expect(editor.getHTML()).not.toContain('续写内容');
  });

  it('sends no more than `contextLength` characters of preceding text', async () => {
    const { provider, seen } = fake(['续写']);
    editor = makeEditor(provider, { contextLength: 2 });

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(seen[0]?.context).toBe('内容');
  });

  it('skips chunks that carry no text yet', async () => {
    const { provider } = fake(['   ', '续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));

    await vi.advanceTimersByTimeAsync(DELAY + GAP);
    expect(ghostEl(editor)).toBeNull();

    await vi.advanceTimersByTimeAsync(GAP * 2);
    expect(ghostEl(editor)?.textContent).toContain('续写');
  });
});

describe('GhostText guards', () => {
  it('does not suggest for a ranged selection', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection({ from: 1, to: 4 });
    await settle();

    expect(stream).not.toHaveBeenCalled();
    expect(ghostEl(editor)).toBeNull();
  });

  it('does not suggest when a node is selected instead of a cursor placed', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider, {}, `${CONTENT}<hr>`);

    editor.commands.setNodeSelection(6);
    await settle();

    expect(stream).not.toHaveBeenCalled();
    expect(ghostEl(editor)).toBeNull();
  });

  it('does not suggest when the cursor is not inside a text block', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    // Nothing Tiptap ships puts a cursor here — `setTextSelection` clamps to a
    // text position — but a host dispatching its own selection can. ProseMirror
    // only warns about the non-inline parent, it does not refuse the selection.
    const { doc } = editor.state;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, 0)));
    await settle();

    expect(stream).not.toHaveBeenCalled();
  });

  it('does not suggest while the AI is streaming into the document', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    // `aiStreamStart` touches neither the document nor the selection, so the idle
    // timer the cursor move just scheduled survives it and runs into the guard.
    editor.commands.aiStreamStart();
    await settle();

    expect(stream).not.toHaveBeenCalled();
    expect(ghostEl(editor)).toBeNull();
  });

  it('does not suggest inside a code block', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider, {}, '<pre><code>const a = 1</code></pre>');

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(stream).not.toHaveBeenCalled();
    expect(ghostEl(editor)).toBeNull();
  });

  it('does not suggest in the middle of a block', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(3);
    await settle();

    expect(stream).not.toHaveBeenCalled();
    expect(ghostEl(editor)).toBeNull();
  });

  it('does not suggest until the block holds `minChars` characters', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider, { minChars: 5 });

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(stream).not.toHaveBeenCalled();
    expect(ghostEl(editor)).toBeNull();
  });

  it('does not suggest when the text before the cursor is only whitespace', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider, { minChars: 0 }, '<p>&nbsp;&nbsp;&nbsp;</p>');

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(stream).not.toHaveBeenCalled();
  });

  it('does not suggest in a read-only editor', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.setEditable(false);
    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(stream).not.toHaveBeenCalled();
    expect(ghostEl(editor)).toBeNull();
  });

  it('abandons a queued request when the editor turns read-only before it fires', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    // 只读切换会经 view.updateState 触发 update，由那里的守卫取消排队中的计时器。
    editor.setEditable(false);
    await settle();

    expect(stream).not.toHaveBeenCalled();
    expect(ghostEl(editor)).toBeNull();
  });

  it('stops an in-flight request when the editor turns read-only mid-stream', async () => {
    const { provider } = fake(['续写', '内容', '还有']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await vi.advanceTimersByTimeAsync(DELAY + GAP);
    expect(ghostSuggestion(editor.state)?.text).toBe('续写');

    // 请求在途时切只读，update 里会同步中止请求。
    editor.setEditable(false);
    await settle();

    // 只读后不能再应用分片；已显示的灰字也要清掉，否则 Tab 能往只读文档里插字。
    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });

  it('clears a fully displayed suggestion when the editor turns read-only', async () => {
    const { provider } = fake(['续写内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    expect(ghostEl(editor)).not.toBeNull();

    // 流已结束，没有后续分片可供复检；清理只能发生在 update 里。
    editor.setEditable(false);

    // 同步清掉：只读文档里不能留下一条 Tab 仍可插入的建议。
    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });

  it('does not suggest without a provider', async () => {
    editor = makeEditor(null);

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });
});

describe('GhostText accept and dismiss', () => {
  it('inserts the suggestion into the document on Tab', async () => {
    const { provider } = fake(['续写内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(press(editor, 'Tab')).toBe(true);
    expect(editor.getHTML()).toBe('<p>正文内容续写内容</p>');
    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });

  it('leaves Tab to other handlers when no suggestion is pending', () => {
    editor = makeEditor(null);

    editor.commands.setTextSelection(endOf(editor));

    expect(press(editor, 'Tab')).toBe(false);
    expect(editor.getHTML()).toBe(CONTENT);
  });

  it('discards the suggestion on Escape and leaves the document alone', async () => {
    const { provider } = fake(['续写内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(press(editor, 'Escape')).toBe(true);
    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
    expect(editor.getHTML()).toBe(CONTENT);
  });

  it('leaves Escape to other handlers when no suggestion is pending', () => {
    editor = makeEditor(null);

    editor.commands.setTextSelection(endOf(editor));

    expect(press(editor, 'Escape')).toBe(false);
  });

  it('aborts the request on Escape, so a later chunk cannot bring the suggestion back', async () => {
    const { provider } = fake(['续写', '内容', '还有']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await vi.advanceTimersByTimeAsync(DELAY + GAP);
    expect(ghostSuggestion(editor.state)?.text).toBe('续写');

    press(editor, 'Escape');
    expect(ghostSuggestion(editor.state)).toBeNull();

    // Escape moves neither the document nor the cursor, so nothing else would
    // stop the still-running stream from painting the dismissed suggestion again.
    await settle();

    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
    expect(editor.getHTML()).toBe(CONTENT);
    expect(editor.state.selection.from).toBe(5);
  });

  it('drops the suggestion as soon as the author types', async () => {
    const { provider } = fake(['续写内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    expect(ghostEl(editor)).not.toBeNull();

    editor.commands.insertContent('新');

    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });

  it('drops the suggestion when the cursor moves', async () => {
    const { provider } = fake(['续写内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    expect(ghostEl(editor)).not.toBeNull();

    editor.commands.setTextSelection(1);

    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });
});

describe('GhostText rescheduling', () => {
  it('requests a fresh completion after typing invalidates the suggestion', async () => {
    const { provider, stream } = fake(['续写', '内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    expect(stream).toHaveBeenCalledTimes(1);

    editor.commands.insertContent('新');
    await settle();

    // 输入让旧建议失效，但作者仍在写：补全得按 delay 重新排上队，
    // 而不是停摆到下一次文档变化。
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('requests a fresh completion after the cursor moves to another suggestible spot', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider, {}, '<p>正文内容</p><p>第二段也够长</p>');

    // 第一段末尾（4 个字符之后）先拿到一条建议。
    editor.commands.setTextSelection(5);
    await settle();
    expect(stream).toHaveBeenCalledTimes(1);

    // 光标移到第二段末尾，旧建议失效；新位置同样可补全，应当重新请求。
    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('does not reschedule after Escape dismissed the suggestion', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    expect(stream).toHaveBeenCalledTimes(1);

    expect(press(editor, 'Escape')).toBe(true);
    await settle();

    // 主动关闭是明确的“不要”：不应当再排一次请求。
    expect(stream).toHaveBeenCalledTimes(1);
    expect(ghostEl(editor)).toBeNull();
  });

  it('does not reschedule after Tab accepted the suggestion', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    expect(stream).toHaveBeenCalledTimes(1);

    // 让 view 已经持有焦点：Tab 处理里的 `focus()` 会因此直接返回，
    // 不再排一个空闲帧去 scrollIntoView —— jsdom 没有 Range 的布局方法。
    editor.view.dom.focus();
    expect(press(editor, 'Tab')).toBe(true);
    await settle();

    // 接受建议后正文已经变了，但那是用户主动结束本轮补全，不该立刻再问一次。
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('resumes suggesting on the edit after an Escape', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    press(editor, 'Escape');
    await settle();
    expect(stream).toHaveBeenCalledTimes(1);

    // Esc 只抑制“这次失效”，下一次真实输入之后补全要恢复。
    editor.commands.insertContent('新');
    await settle();

    expect(stream).toHaveBeenCalledTimes(2);
  });
});

describe('GhostText runtime getters', () => {
  it('reads the idle delay when scheduling, not only when the editor is built', async () => {
    const { provider, stream } = fake(['续写']);
    let delay = 100;
    editor = makeEditor(provider, { delay: () => delay });

    editor.commands.setTextSelection(endOf(editor));
    await vi.advanceTimersByTimeAsync(20);
    expect(stream).not.toHaveBeenCalled();

    delay = 1;
    editor.commands.insertContent('。');
    await vi.advanceTimersByTimeAsync(1 + GAP * 2);

    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('reads the enabled toggle on every idle tick, so it can be flipped after mount', async () => {
    const { provider, stream } = fake(['续写']);
    let on = false;
    editor = makeEditor(provider, { enabled: () => on });

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    expect(stream).not.toHaveBeenCalled();

    on = true;
    editor.commands.insertContent('。');
    await settle();

    expect(stream).toHaveBeenCalledTimes(1);
    expect(ghostEl(editor)?.textContent).toContain('续写');
  });

  it('starts suggesting once a provider arrives after the editor was built', async () => {
    const { provider, stream } = fake(['续写']);
    let current: AIProvider | null = null;
    editor = makeEditor(() => current);

    editor.commands.setTextSelection(endOf(editor));
    await settle();
    expect(stream).not.toHaveBeenCalled();

    current = provider;
    editor.commands.insertContent('。');
    await settle();

    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('abandons the scheduled request when the provider is taken away before it fires', async () => {
    const { provider, stream } = fake(['续写']);
    let current: AIProvider | null = provider;
    editor = makeEditor(() => current);

    editor.commands.setTextSelection(endOf(editor));
    // Taken away without touching the document: the timer is already ticking, so
    // only the request's own re-read can catch this.
    current = null;
    await settle();

    expect(stream).not.toHaveBeenCalled();
  });

  it('abandons the scheduled request when autocomplete is switched off before it fires', async () => {
    const { provider, stream } = fake(['续写']);
    let on = true;
    editor = makeEditor(provider, { enabled: () => on });

    editor.commands.setTextSelection(endOf(editor));
    on = false;
    await settle();

    expect(stream).not.toHaveBeenCalled();
  });

  it('drops an in-flight suggestion when autocomplete is switched off mid-stream', async () => {
    const { provider } = fake(['续写', '内容']);
    let on = true;
    editor = makeEditor(provider, { enabled: () => on });

    editor.commands.setTextSelection(endOf(editor));
    // 第一个 chunk 已经把建议画到屏幕上。
    await vi.advanceTimersByTimeAsync(DELAY + GAP);
    expect(ghostEl(editor)).not.toBeNull();

    // 宿主直接翻转 getter，没有任何编辑器事件。在下一个 chunk 到达前按 Tab：
    // 复检必须拒绝，不能把在途建议写进正文。
    on = false;
    press(editor, 'Tab');
    expect(editor.getHTML()).toBe(CONTENT);

    // 下一个 chunk 到达时收尾，屏幕上的建议也要清掉。
    await vi.advanceTimersByTimeAsync(GAP);
    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });
});

describe('GhostText failures', () => {
  it('stays invisible when the provider fails', async () => {
    const { provider, stream } = failing(new Error('boom'));
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(stream).toHaveBeenCalledTimes(1);
    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
    expect(editor.getHTML()).toBe(CONTENT);
  });

  it('clears a partially streamed suggestion when the provider then fails', async () => {
    // 先吐出一段再抛错：已显示的灰字必须消失，否则 Tab 会把碎片插进正文。
    const provider: AIProvider = {
      async *stream() {
        yield '半截';
        throw new Error('boom');
      }
    };
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
    expect(press(editor, 'Tab')).toBe(false);
    expect(editor.getHTML()).toBe(CONTENT);
  });

  it('ignores a late failure from a request that a newer one replaced', async () => {
    let call = 0;
    const provider: AIProvider = {
      async *stream() {
        call += 1;
        if (call === 1) {
          // 旧请求故意无视 abort、更晚才失败：它的 catch 不能动新请求的建议。
          await new Promise((resolve) => setTimeout(resolve, 200));
          throw new Error('迟到失败');
        }
        yield '新建议';
      }
    };
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await vi.advanceTimersByTimeAsync(DELAY); // 旧请求已在途
    editor.commands.insertContent('新'); // 旧请求作废，新请求排队
    await vi.advanceTimersByTimeAsync(DELAY + GAP); // 新请求已显示建议
    expect(ghostSuggestion(editor.state)?.text).toBe('新建议');

    await vi.advanceTimersByTimeAsync(300); // 旧请求此刻才抛错

    expect(ghostSuggestion(editor.state)?.text).toBe('新建议');
    expect(ghostEl(editor)).not.toBeNull();
  });

  it('stays quiet when a failure lands after the editor is destroyed', async () => {
    let reject: ((error: Error) => void) | undefined;
    const provider: AIProvider = {
      // eslint-disable-next-line require-yield
      async *stream() {
        await new Promise<void>((_resolve, fail) => {
          reject = fail;
        });
      }
    };
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    // 请求已经发出，但还没有任何结果。
    await vi.advanceTimersByTimeAsync(DELAY);
    editor.destroy();
    reject?.(new Error('boom'));
    await settle();

    // 唯一要求：向已销毁的 view dispatch 不能变成未处理的 rejection。
    expect(reject).toBeDefined();
  });

  it('treats a provider abort as an outcome rather than a failure', async () => {
    const { provider, stream } = failing(new AIAbortError());
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    await settle();

    expect(stream).toHaveBeenCalledTimes(1);
    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });

  it('drops the chunks when the cursor has moved on while the model was thinking', async () => {
    const { provider } = fake(['续写内容']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    // The request is running, but no chunk has landed yet.
    await vi.advanceTimersByTimeAsync(DELAY);
    editor.commands.setTextSelection(1);
    await settle();

    expect(ghostSuggestion(editor.state)).toBeNull();
    expect(ghostEl(editor)).toBeNull();
  });

  it('cancels the scheduled request when the editor is destroyed', async () => {
    const { provider, stream } = fake(['续写']);
    editor = makeEditor(provider);

    editor.commands.setTextSelection(endOf(editor));
    editor.destroy();
    await settle();

    expect(stream).not.toHaveBeenCalled();
  });
});
