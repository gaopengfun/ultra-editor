import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, shallowRef, type EffectScope } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import { Editor } from '@tiptap/vue-3';
import {
  createTranslator,
  createUltraKit,
  type AIProvider,
  type LocaleName
} from '@ultra-editor/core';
import UeAiPanel from './UeAiPanel.vue';
import UeDialog from './UeDialog.vue';
import { useAi, type AIController } from '../composables/useAi';

/**
 * jsdom ships no layout engine, so `Range` has no `getClientRects` — ProseMirror's
 * `coordsAtPos` (which anchors the panel, and which `focus()` reaches on accept)
 * throws without these two.
 */
const EMPTY_RECT = {
  x: 0,
  y: 0,
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
  toJSON: () => ({})
} as DOMRect;

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => EMPTY_RECT;

function provider(chunks: string[], delay = 0): AIProvider {
  return {
    async *stream(_request, signal) {
      for (const chunk of chunks) {
        if (signal.aborted) return;
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        yield chunk;
      }
    }
  };
}

/**
 * A stream the test releases one chunk at a time, so "mid-generation" is a state
 * the test holds rather than races a timer for. Abort unblocks a waiting chunk and
 * ends the stream — a provider that respects `signal`, as the contract requires.
 */
function paced(chunks: string[]) {
  const gates: Array<() => void> = [];
  let consumed = 0;

  const provider: AIProvider = {
    async *stream(_request, signal) {
      for (const chunk of chunks) {
        await new Promise<void>((resolve) => {
          gates.push(resolve);
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        if (signal.aborted) return;
        yield chunk;
        // Reached only when the engine pulls the next value — i.e. once it has
        // finished handling the chunk above. That is the edge `next()` waits for.
        consumed++;
      }
    }
  };

  async function next() {
    const target = consumed + 1;
    await vi.waitFor(() => expect(gates.length).toBeGreaterThan(0), { interval: 1 });
    gates.shift()?.();
    await vi.waitFor(() => expect(consumed).toBe(target), { interval: 1 });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await nextTick();
  }

  return { provider, next };
}

const failing = (message: string): AIProvider => ({
  async *stream() {
    throw new Error(message);
    // eslint-disable-next-line no-unreachable
    yield '';
  }
});

/** Fails the first run, succeeds the second — what a retry is for. */
function flaky(chunks: string[]): AIProvider {
  let first = true;
  return {
    async *stream() {
      if (first) {
        first = false;
        throw new Error('网络错误');
      }
      for (const chunk of chunks) yield chunk;
    }
  };
}

let scope: EffectScope;
let editor: Editor;
let controller: AIController;
let wrapper: VueWrapper;

function setup(
  options: {
    provider?: AIProvider | null;
    content?: string;
    locale?: LocaleName;
    focusFallback?: () => void;
  } = {}
) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  editor = new Editor({
    element,
    content: options.content ?? '<p>正文</p>',
    extensions: createUltraKit()
  });

  const locale = options.locale ?? 'zh-CN';
  const t = ref(createTranslator(locale));

  scope = effectScope();
  controller = scope.run(() =>
    useAi(shallowRef(editor), ref(options.provider ?? null), t, ref(locale), () => true)
  ) as AIController;

  wrapper = mount(UeAiPanel, {
    attachTo: document.body,
    props: {
      controller,
      t: t.value,
      ...(options.focusFallback ? { focusFallback: options.focusFallback } : {})
    }
  });
}

/** The panel teleports to <body>, so it is never inside `wrapper.element`. */
const panel = () => document.body.querySelector<HTMLElement>('.ue-ai-panel');
const input = () => document.body.querySelector<HTMLInputElement>('.ue-ai-panel .ue-input');
const buttons = () =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('.ue-ai-panel .ue-btn'));
const button = (label: string) => buttons().find((entry) => entry.textContent?.trim() === label);
const labels = () => buttons().map((entry) => entry.textContent?.trim());
const bodyText = () =>
  document.body.querySelector<HTMLElement>('.ue-ai-panel__body')?.textContent?.trim();
const errorText = () =>
  document.body.querySelector<HTMLElement>('.ue-ai-panel__error')?.textContent?.trim();

async function typeInstruction(value: string) {
  const field = input();
  field!.value = value;
  field!.dispatchEvent(new Event('input'));
  await nextTick();
}

const escapeOn = (target: EventTarget, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...init }));

const settled = () => vi.waitFor(() => expect(controller.state.phase).toBe('done'));

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  wrapper.unmount();
  scope.stop();
  editor.destroy();
  vi.unstubAllGlobals();
});

describe('closed', () => {
  it('puts nothing on the page until a task is started', () => {
    setup({ provider: provider(['ok']) });
    expect(panel()).toBeNull();
  });
});

describe('asking for an instruction', () => {
  it('asks what to write before writing anything', async () => {
    setup({ provider: provider(['结果']) });

    controller.start('write');
    await nextTick();

    expect(panel()?.getAttribute('aria-label')).toBe('AI 写一段');
    expect(input()?.placeholder).toBe('告诉 AI 你想写什么…');
    expect(document.body.querySelector('.ue-ai-panel__foot')).toBeNull();
    expect(editor.getHTML()).toBe('<p>正文</p>');
  });

  it('asks how to change the selection for a custom instruction', async () => {
    setup({ provider: provider(['结果']) });

    controller.start('custom');
    await nextTick();

    expect(input()?.placeholder).toBe('告诉 AI 你想怎么改…');
  });

  it('puts the caret straight in the instruction field', async () => {
    setup({ provider: provider(['结果']) });

    controller.start('write');
    await nextTick();
    await nextTick();

    expect(document.activeElement).toBe(input());
  });

  it('refuses to run on a blank instruction', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();

    expect(button('确定')?.disabled).toBe(true);

    await typeInstruction('   ');
    expect(button('确定')?.disabled).toBe(true);

    input()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();

    expect(controller.state.phase).toBe('prompt');
  });

  it('runs the task on Enter once something is typed', async () => {
    setup({ provider: provider(['一段散文']) });
    controller.start('write');
    await nextTick();

    await typeInstruction('写一段散文');
    input()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settled();

    expect(editor.getText()).toContain('一段散文');
  });

  // 组字时 v-model 还没拿到新值，Enter 只是输入法选词：此时提交会生成一段
  // 空指令或上一次的内容，并把面板关掉。
  it('does not submit on Enter while the IME is composing', async () => {
    setup({ provider: provider(['不应生成']) });
    controller.start('write');
    await nextTick();

    await typeInstruction('写一段散文');
    input()?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
    );
    await nextTick();

    expect(controller.state.phase).toBe('prompt');
    expect(panel()).not.toBeNull();
  });

  it('ignores an Escape that belongs to an IME composition', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();

    escapeOn(input()!, { isComposing: true });
    await nextTick();

    expect(panel()).not.toBeNull();
  });

  // 输入框还在焦点里时上面新开了对话框，这一击应先给对话框；面板抢着丢弃会让
  // 用户既失去对话框上下文又丢掉要发的指令。
  it('leaves Escape to a dialog above even when the instruction field has focus', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();

    const dialog = mount(UeDialog, {
      props: { modelValue: true, title: '上方对话框' },
      attachTo: document.body
    });
    await nextTick();

    escapeOn(input()!);
    await nextTick();

    expect(dialog.emitted('update:modelValue')?.at(-1)).toEqual([false]);
    expect(controller.state.open).toBe(true);
    expect(panel()).not.toBeNull();

    dialog.unmount();
  });

  it('runs the task from the confirm button too', async () => {
    setup({ provider: provider(['一段散文']) });
    controller.start('write');
    await nextTick();

    await typeInstruction('写一段散文');
    button('确定')?.click();
    await settled();

    expect(editor.getText()).toContain('一段散文');
  });

  it('closes on Escape out of the instruction field', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();

    escapeOn(input()!);
    await nextTick();

    expect(panel()).toBeNull();
  });

  // 焦点移到「确定」按钮后，按键不再经过输入框；只有面板根节点（tabindex="-1"）
  // 能把这一击接住，否则 prompt 阶段没有任何关闭路径。
  it('closes on Escape from the confirm button', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();

    await typeInstruction('写一段散文');
    const confirm = button('确定')!;
    confirm.focus();
    expect(document.activeElement).toBe(confirm);

    escapeOn(confirm);
    await nextTick();

    expect(panel()).toBeNull();
  });

  it('closes on Escape when the panel itself holds focus', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();

    panel()!.focus();
    escapeOn(panel()!);
    await nextTick();

    expect(panel()).toBeNull();
  });

  // 丢弃 prompt 任务后 phase 仍停在 prompt，重开同类任务时 phase 没有跃迁，
  // 依赖 phase 变化的聚焦会被跳过，焦点落回正文。
  it('puts the caret back in the instruction field when a prompt task is reopened', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(input());

    escapeOn(input()!);
    await nextTick();

    controller.start('write');
    await nextTick();
    await nextTick();

    expect(document.activeElement).toBe(input());
  });

  // prompt 阶段没有关闭按钮/底栏，空指令时「确定」还是禁用的；焦点哪怕已经
  // 离开面板，Esc 也必须能把它关掉。
  it('closes a prompt on an Escape raised on the window', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();

    escapeOn(window);
    await nextTick();

    expect(panel()).toBeNull();
  });

  it('closes a prompt after focus has moved back to the document', async () => {
    setup({ provider: provider(['结果']) });
    controller.start('write');
    await nextTick();

    // 用户点了正文（或工具栏）：keydown 的 target 不再是面板，面板根节点收不到。
    editor.view.dom.focus();
    expect(document.activeElement).toBe(editor.view.dom);

    escapeOn(editor.view.dom);
    await nextTick();

    expect(panel()).toBeNull();
  });
});

describe('generating into the document', () => {
  it('moves focus into the panel and restores it to the editor on close', async () => {
    const stream = paced(['一段']);
    setup({ provider: stream.provider });
    editor.view.dom.focus();

    controller.start('continue');
    await nextTick();
    await nextTick();

    expect(panel()?.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(button('停止'));

    button('丢弃')?.click();
    await nextTick();
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it('falls back to the caller’s focus target when the opener is gone', async () => {
    const stream = paced(['一段']);
    const focusFallback = vi.fn();
    setup({ provider: stream.provider, focusFallback });

    // 打开面板时记录的触发器随后被 v-if 卸载（生成锁收起工具栏就是这样）。
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    controller.start('continue');
    await nextTick();
    await nextTick();
    opener.remove();

    button('丢弃')?.click();
    await nextTick();

    expect(focusFallback).toHaveBeenCalledTimes(1);
  });

  it('closes quietly when the opener is gone and no fallback was given', async () => {
    const stream = paced(['一段']);
    setup({ provider: stream.provider });

    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    controller.start('continue');
    await nextTick();
    await nextTick();
    opener.remove();

    expect(() => button('丢弃')?.click()).not.toThrow();
    await nextTick();

    expect(panel()).toBeNull();
  });

  it('streams the model’s words into the document as they arrive', async () => {
    const stream = paced(['第一句。', '第二句。']);
    setup({ provider: stream.provider });

    controller.start('continue');
    await stream.next();

    expect(editor.getText()).toContain('第一句。');
    expect(editor.getText()).not.toContain('第二句。');
    expect(document.body.querySelector('.ue-ai-panel__spinner')).not.toBeNull();
    expect(panel()?.textContent).toContain('AI 生成中…');
    expect(labels()).toEqual(['停止', '丢弃']);
  });

  it('locks the document while the model is writing into it', async () => {
    const stream = paced(['一段']);
    setup({ provider: stream.provider });

    controller.start('continue');
    await stream.next();
    expect(editor.isEditable).toBe(false);

    await settled();
    button('接受')?.click();
    await nextTick();

    expect(editor.isEditable).toBe(true);
  });

  it('collapses an accepted generation into a single undo step', async () => {
    setup({ provider: provider(['生', '成', '的', '内', '容']) });
    const before = editor.getHTML();

    controller.start('continue');
    await settled();
    button('接受')?.click();
    await nextTick();

    expect(editor.getHTML()).toContain('生成的内容');
    expect(panel()).toBeNull();

    editor.commands.undo();
    expect(editor.getHTML()).toBe(before);
  });

  it('aborts the run and leaves no trace when discarded mid-stream', async () => {
    const stream = paced(['一段生成中的文字', '还没写完的部分']);
    setup({ provider: stream.provider });
    const before = editor.getHTML();

    controller.start('continue');
    await stream.next();
    expect(editor.getText()).toContain('一段生成中的文字');

    button('丢弃')?.click();
    await nextTick();

    expect(editor.getHTML()).toBe(before);
    expect(panel()).toBeNull();
    expect(editor.isEditable).toBe(true);
  });

  it('leaves no trace at all when the generation is discarded', async () => {
    setup({ provider: provider(['生成的内容']) });
    const before = editor.getHTML();

    controller.start('continue');
    await settled();
    button('丢弃')?.click();
    await nextTick();

    expect(editor.getHTML()).toBe(before);
    expect(panel()).toBeNull();
    expect(editor.isEditable).toBe(true);
  });
});

describe('placement', () => {
  it('re-measures and re-clamps when the panel grows', async () => {
    let trigger: ResizeObserverCallback | null = null;
    const observe = vi.fn();
    const disconnect = vi.fn();
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        trigger = callback;
      }
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    setup({ provider: provider(['润色后的正文']) });
    editor.commands.setTextSelection({ from: 1, to: 3 });
    controller.start('improve');
    await settled();
    await nextTick();

    expect(observe).toHaveBeenCalledWith(panel());
    trigger!([], {} as ResizeObserver);
    await nextTick();

    // jsdom 没有布局：面板量出来是 0×0，所以夹取最终只落在锚点自身的边距上。
    expect(panel()?.style.left).toBe('16px');
    expect(panel()?.style.top).toBe('16px');

    // resize 回调可能比面板活得更久；下一次测量找不到任何东西。
    controller.discard();
    await nextTick();
    trigger!([], {} as ResizeObserver);
    await nextTick();
    expect(panel()).toBeNull();
  });

  // 面板尺寸不变、只是窗口变小：ResizeObserver 不会触发，不补 window resize
  // 就会把底栏按钮留在视口外。
  it('re-places itself when the window resizes', async () => {
    setup({ provider: provider(['润色后的正文']) });
    controller.start('continue');
    await settled();
    await nextTick();

    // jsdom 里测量值是 0×0，只有锚点本身参与夹取。
    controller.state.anchor = { x: 900, y: 700 };
    // `place()` 先 await 一个 tick 再写位置，渲染还要再落一帧。
    await vi.waitFor(() => expect(panel()?.style.left).toBe('900px'));
    expect(panel()?.style.top).toBe('700px');

    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 300);
    window.dispatchEvent(new Event('resize'));
    await vi.waitFor(() => expect(panel()?.style.left).toBe('384px'));

    expect(panel()?.style.top).toBe('284px');
  });

  it('does nothing when it closes before the first measurement', async () => {
    setup({ provider: provider(['润色后的正文']) });
    editor.commands.setTextSelection({ from: 1, to: 3 });
    controller.start('improve');
    controller.discard();
    await nextTick();

    expect(panel()).toBeNull();
  });
});

describe('previewing a selection transform', () => {
  it('streams into the panel and leaves the document alone until accepted', async () => {
    setup({ provider: provider(['润色后的正文']) });
    editor.commands.setTextSelection({ from: 1, to: 3 });

    controller.start('improve');
    await settled();

    expect(bodyText()).toBe('润色后的正文');
    expect(editor.getHTML()).toBe('<p>正文</p>');
    expect(labels()).toEqual(['重试', '丢弃', '插入到下方', '替换原文']);
  });

  it('replaces the selection with the suggestion', async () => {
    setup({ provider: provider(['润色后的正文']) });
    editor.commands.setTextSelection({ from: 1, to: 3 });

    controller.start('improve');
    await settled();
    button('替换原文')?.click();
    await nextTick();

    expect(editor.getHTML()).toBe('<p>润色后的正文</p>');
  });

  it('drops the suggestion into a new block below instead, on request', async () => {
    setup({ provider: provider(['润色后的正文']) });
    editor.commands.setTextSelection({ from: 1, to: 3 });

    controller.start('improve');
    await settled();
    button('插入到下方')?.click();
    await nextTick();

    expect(editor.getHTML()).toBe('<p>正文</p><p>润色后的正文</p>');
  });
});

describe('stopping', () => {
  it('keeps the partial text and raises no error when the author stops mid-stream', async () => {
    const stream = paced(['第一段。', '第二段。', '第三段。']);
    setup({ provider: stream.provider });
    editor.commands.setTextSelection({ from: 1, to: 3 });

    controller.start('improve');
    await stream.next();
    expect(bodyText()).toBe('第一段。');

    button('停止')?.click();
    await settled();

    // Stop is an outcome, not a failure: the partial text stands and can be kept.
    expect(errorText()).toBeUndefined();
    expect(bodyText()).toBe('第一段。');
    expect(labels()).toContain('替换原文');
  });
});

describe('failing', () => {
  it('surfaces the provider’s error and offers a retry rather than an accept', async () => {
    setup({ provider: failing('模型不可用') });

    controller.start('continue');
    await vi.waitFor(() => expect(controller.state.phase).toBe('error'));

    expect(errorText()).toBe('模型不可用');
    expect(labels()).toEqual(['重试', '丢弃']);
    expect(editor.isEditable).toBe(true);
  });

  it('falls back to a generic message for an error that carries none', async () => {
    setup({ provider: failing('模型不可用') });

    controller.start('continue');
    await vi.waitFor(() => expect(controller.state.phase).toBe('error'));

    controller.state.error = '';
    await nextTick();

    expect(errorText()).toBe('AI 生成失败，请重试');
  });

  it('runs the task again from the error state', async () => {
    setup({ provider: flaky(['第二次成功']) });

    controller.start('continue');
    await vi.waitFor(() => expect(controller.state.phase).toBe('error'));

    button('重试')?.click();
    await settled();

    expect(errorText()).toBeUndefined();
    expect(editor.getText()).toContain('第二次成功');
  });

  it('reports a missing provider instead of pretending to generate', async () => {
    setup({ provider: null });

    controller.start('continue');
    await nextTick();

    expect(errorText()).toBe('未配置 AI Provider');
  });
});

describe('dismissing', () => {
  it('discards on Escape while generating', async () => {
    const stream = paced(['一段生成中的文字']);
    setup({ provider: stream.provider });
    const before = editor.getHTML();

    controller.start('continue');
    await stream.next();
    expect(editor.getText()).toContain('一段生成中的文字');

    escapeOn(window);
    await nextTick();

    expect(panel()).toBeNull();
    expect(editor.getHTML()).toBe(before);
  });

  // AI 面板与对话框都监听 window 的 Escape；一次按键若两边都响应，对话框关掉
  // 的同时生成也会被丢弃，用户既没确认也没拒绝。只有最上层该响应。
  it('lets a dialog above it take Escape without discarding the generation', async () => {
    const stream = paced(['一段生成中的文字']);
    setup({ provider: stream.provider });

    controller.start('continue');
    await stream.next();

    const dialog = mount(UeDialog, {
      props: { modelValue: true, title: '上方对话框' },
      attachTo: document.body
    });
    await nextTick();

    escapeOn(window);
    await nextTick();

    expect(dialog.emitted('update:modelValue')?.at(-1)).toEqual([false]);
    expect(controller.state.open).toBe(true);
    expect(panel()).not.toBeNull();

    // 对话框落下去之后，Escape 重新归面板所有。
    await dialog.setProps({ modelValue: false });
    dialog.unmount();
    escapeOn(window);
    await nextTick();

    expect(panel()).toBeNull();
  });

  it('ignores an Escape raised mid-composition while the panel owns the keyboard', async () => {
    setup({ provider: provider(['一段']) });
    controller.start('continue');
    await settled();

    escapeOn(window, { isComposing: true });
    await nextTick();

    expect(panel()).not.toBeNull();
  });

  it('stops listening for Escape once it is unmounted', async () => {
    setup({ provider: provider(['一段']) });
    controller.start('continue');
    await settled();

    wrapper.unmount();
    escapeOn(window);

    // The panel is gone but its controller is not: a stray Escape must not reach it.
    expect(controller.state.open).toBe(true);
  });
});

describe('titles', () => {
  it('names the panel after the task it is running', async () => {
    setup({ provider: provider(['x']) });
    editor.commands.setTextSelection({ from: 1, to: 3 });

    controller.start('summarize');
    await settled();

    expect(panel()?.getAttribute('aria-label')).toBe('总结');
  });

  it('falls back to the generic AI title for a task it has no label for', async () => {
    setup({ provider: provider(['x']) });

    controller.start('complete');
    await settled();

    expect(panel()?.getAttribute('aria-label')).toBe('AI 助手');
  });

  it('speaks the locale it is given', async () => {
    const stream = paced(['x']);
    setup({ provider: stream.provider, locale: 'en' });

    controller.start('continue');
    await nextTick();

    expect(panel()?.textContent).toContain('Generating…');
    expect(labels()).toEqual(['Stop', 'Discard']);
  });
});
