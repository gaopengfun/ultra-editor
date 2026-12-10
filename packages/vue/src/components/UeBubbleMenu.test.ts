import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import { Editor } from '@tiptap/vue-3';
import { AllSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { createTranslator, createUltraKit, type AITask } from '@ultra-editor/core';
import UeBubbleMenu from './UeBubbleMenu.vue';

/**
 * jsdom ships no layout engine, so `Range` has no `getClientRects` at all —
 * ProseMirror's `coordsAtPos`, which the bubble calls to place itself, throws
 * without these two.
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

/** `@tiptap/vue-3` publishes editor state two animation frames after a transaction. */
async function flush() {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await nextTick();
}

const ALL_TASKS: AITask[] = [
  'improve',
  'translate',
  'summarize',
  'rewrite',
  'expand',
  'shorten',
  'fixGrammar',
  'changeTone',
  'custom'
];

let editor: Editor;
let wrapper: VueWrapper;

function mountBubble(props: { tasks?: AITask[]; hasAI?: boolean } = {}) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  editor = new Editor({ element, content: '<p>正文</p>', extensions: createUltraKit() });

  wrapper = mount(UeBubbleMenu, {
    attachTo: document.body,
    props: {
      editor,
      tasks: props.tasks ?? ALL_TASKS,
      hasAI: props.hasAI ?? false,
      t: createTranslator('zh-CN')
    }
  });
  return wrapper;
}

const bubble = () => document.body.querySelector<HTMLElement>('.ue-bubble');
const bubbleButton = (title: string) =>
  document.body.querySelector<HTMLButtonElement>(`.ue-bubble__btn[title="${title}"]`);

/**
 * A pointer press is mousedown-then-click. The bubble's buttons swallow the
 * mousedown half on purpose — that is what stops the press from collapsing the
 * selection they are about to act on — so a test that only clicks skips it.
 */
function press(element: HTMLElement | null | undefined) {
  element?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  element?.click();
}

/**
 * Focus the contenteditable directly: Tiptap's `focus()` command defers the real
 * `view.focus()` into an animation frame, and the bubble only shows itself for a
 * view that already `hasFocus()`.
 */
async function select(from: number, to: number) {
  editor.view.dom.focus();
  editor.commands.setTextSelection({ from, to });
  await nextTick();
}

beforeEach(() => {
  document.body.innerHTML = '';
  vi.stubGlobal('innerWidth', 1000);
  vi.stubGlobal('innerHeight', 800);
  // The bubble has to have a size for its own placement math to mean anything.
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.classList?.contains('ue-bubble')) {
      return { width: 200, height: 40, left: 0, top: 0, right: 200, bottom: 40 } as DOMRect;
    }
    if (this.getAttribute?.('role') === 'menu') {
      return { width: 160, height: 310, left: 0, top: 0, right: 160, bottom: 310 } as DOMRect;
    }
    return measure.call(this);
  });
  mountBubble();
});

afterEach(() => {
  wrapper.unmount();
  editor.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('visibility', () => {
  it('stays hidden while the selection is empty', async () => {
    await select(2, 2);
    expect(bubble()).toBeNull();
  });

  it('appears once text is actually selected', async () => {
    await select(1, 3);
    expect(bubble()).not.toBeNull();
  });

  it('disappears when the selection collapses again', async () => {
    await select(1, 3);
    expect(bubble()).not.toBeNull();

    await select(2, 2);
    expect(bubble()).toBeNull();
  });

  it('disappears when the editor loses focus', async () => {
    await select(1, 3);

    editor.view.dom.blur();
    await nextTick();

    expect(bubble()).toBeNull();
  });

  it('stays away in a read-only editor, where none of its actions apply', async () => {
    editor.setEditable(false);
    await select(1, 3);

    expect(bubble()).toBeNull();
  });

  // TB-7：`empty` 为 false 不代表这是文本选区。点中图片/分割线得到
  // NodeSelection，表格里框选多个单元格得到 CellSelection，两者都不该弹出
  // 加粗/斜体——否则右击图片会同时出现图片菜单和文本气泡。
  it('NodeSelection 不显示文本格式气泡', async () => {
    await select(1, 3);
    expect(bubble()).not.toBeNull();

    editor.view.dom.focus();
    editor.commands.setNodeSelection(0);
    await nextTick();

    expect(bubble()).toBeNull();
  });

  // Mod-a 绑定 `selectAll`，产生的是 AllSelection 而不是 TextSelection；它覆盖的
  // 仍是可格式化的连续文本，气泡必须照常出现。
  it('全选（AllSelection）仍显示文本格式气泡', async () => {
    editor.view.dom.focus();
    editor.commands.selectAll();
    await nextTick();

    expect(editor.view.state.selection).toBeInstanceOf(AllSelection);
    expect(bubble()).not.toBeNull();
  });

  it('CellSelection 不显示文本格式气泡', async () => {
    await select(1, 3);
    expect(bubble()).not.toBeNull();

    editor.commands.insertTable({ rows: 2, cols: 2 });
    const cells: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') cells.push(pos);
    });

    editor.view.dom.focus();
    editor.view.dispatch(
      editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[0], cells[1]))
    );
    await nextTick();

    expect(bubble()).toBeNull();
  });

  it('centres itself above the selection', async () => {
    // jsdom has no layout, so the real coordinates have to be supplied.
    vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos) =>
      pos === 1
        ? { left: 200, right: 210, top: 100, bottom: 120 }
        : { left: 300, right: 310, top: 100, bottom: 120 }
    );

    await select(1, 3);
    await nextTick();

    // Midpoint 250 less half of a 200-wide bubble; 100 less its height and the gap.
    expect(bubble()?.style.left).toBe('150px');
    expect(bubble()?.style.top).toBe('52px');
  });

  // Drawn above the selection, a bubble anchored to the first visible line hangs
  // off the top of the window where none of its buttons can be reached.
  it('re-anchors after the page scrolls or the window resizes', async () => {
    const coords = vi
      .spyOn(editor.view, 'coordsAtPos')
      .mockImplementation((pos) =>
        pos === 1
          ? { left: 200, right: 210, top: 100, bottom: 120 }
          : { left: 300, right: 310, top: 100, bottom: 120 }
      );

    await select(1, 3);
    await nextTick();
    coords.mockClear();

    // 这两个事件都不会产生 ProseMirror 事务。
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('resize'));

    expect(coords).toHaveBeenCalledTimes(4);
  });

  it('flips below the selection when there is no room above it', async () => {
    vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos) =>
      pos === 1
        ? { left: 200, right: 210, top: 20, bottom: 36 }
        : { left: 300, right: 310, top: 20, bottom: 36 }
    );

    await select(1, 3);
    await nextTick();

    expect(bubble()?.style.top).toBe('44px');
  });

  it('keeps itself inside the viewport when the selection sits at the very edge', async () => {
    // 选区只有前半段在视口外：仍要夹回边界。整个选区都在视口外时才隐藏，
    // 见下方「scrolled fully out」用例。
    vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos) =>
      pos === 1
        ? { left: -80, right: -80, top: 4, bottom: 20 }
        : { left: 120, right: 120, top: 4, bottom: 20 }
    );

    await select(1, 3);
    await nextTick();

    expect(bubble()?.style.left).toBe('8px');
    expect(bubble()?.style.top).toBe('28px');
  });

  // 选区整个滚出视口后，夹取会给气泡一个贴着视口边缘的坐标，看起来仍依附于一
  // 段根本看不见的文字。四个方向都应当直接隐藏，滚回来再重新出现。
  it('hides itself when the selection has scrolled fully out of the viewport', async () => {
    const coords = vi
      .spyOn(editor.view, 'coordsAtPos')
      .mockImplementation((pos) =>
        pos === 1
          ? { left: 200, right: 210, top: 100, bottom: 120 }
          : { left: 300, right: 310, top: 100, bottom: 120 }
      );

    await select(1, 3);
    expect(bubble()).not.toBeNull();

    const OUTSIDE = [
      { left: 200, right: 210, top: -60, bottom: -40 }, // 上方
      { left: 200, right: 210, top: 900, bottom: 920 }, // 下方
      { left: -120, right: -110, top: 100, bottom: 120 }, // 左侧
      { left: 1200, right: 1210, top: 100, bottom: 120 } // 右侧
    ];

    for (const point of OUTSIDE) {
      coords.mockReturnValue(point);
      window.dispatchEvent(new Event('scroll'));
      await nextTick();
      expect(bubble()).toBeNull();
    }

    // 滚回视口：监听仍在，气泡应当重新出现。
    coords.mockImplementation((pos) =>
      pos === 1
        ? { left: 200, right: 210, top: 100, bottom: 120 }
        : { left: 300, right: 310, top: 100, bottom: 120 }
    );
    window.dispatchEvent(new Event('scroll'));
    await nextTick();

    expect(bubble()).not.toBeNull();
  });

  // The editor can be torn down with a selection still live, between the bubble
  // being drawn at the selection and being measured.
  it('gives up measuring itself if it is torn down first', async () => {
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({
      left: 200,
      right: 210,
      top: 300,
      bottom: 320
    });

    editor.view.dom.focus();
    editor.commands.setTextSelection({ from: 1, to: 3 });
    wrapper.unmount();
    await nextTick();
    await nextTick();

    expect(bubble()).toBeNull();
  });

  it('pulls itself off the right edge rather than overflowing it', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos) =>
      pos === 1
        ? { left: 380, right: 385, top: 300, bottom: 320 }
        : { left: 390, right: 395, top: 300, bottom: 320 }
    );

    await select(1, 3);
    await nextTick();

    // 400 − 200 wide − 8 gap.
    expect(bubble()?.style.left).toBe('192px');
  });
});

describe('measurement', () => {
  it('measures the selection once per transaction, not once per event it fires', async () => {
    await select(1, 3);

    const coordsAtPos = vi.spyOn(editor.view, 'coordsAtPos');
    // A selection that genuinely moves — `selectionUpdate` only fires when it did.
    await select(2, 3);

    // Two positions — the selection's start and its end. Tiptap emits `transaction`
    // for every dispatch and `selectionUpdate` on top of it whenever the selection
    // moved, so listening to both makes the bubble re-measure the same transaction
    // twice, and every measurement forces layout.
    expect(coordsAtPos).toHaveBeenCalledTimes(2);
  });
});

describe('formatting', () => {
  const MARKS = [
    { title: '加粗', tag: 'strong' },
    { title: '斜体', tag: 'em' },
    { title: '行内代码', tag: 'code' }
  ];

  it.each(MARKS)('wraps the selected range in $tag and lights $title', async ({ title, tag }) => {
    await select(1, 3);
    expect(bubbleButton(title)?.classList.contains('is-active')).toBe(false);

    press(bubbleButton(title));
    await flush();

    expect(editor.getHTML()).toBe(`<p><${tag}>正文</${tag}></p>`);
    expect(bubbleButton(title)?.classList.contains('is-active')).toBe(true);
  });
});

describe('keyboard', () => {
  const buttons = () =>
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('[data-ue-bubble-button]'));
  const taskItems = () =>
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('[data-ue-bubble-task]'));
  const key = (target: EventTarget, name: string, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
    );

  it('exposes a toolbar role and a single tab stop', async () => {
    await select(1, 3);

    expect(bubble()?.getAttribute('role')).toBe('toolbar');
    expect(bubble()?.getAttribute('aria-label')).toBe('选中文字操作');
    expect(buttons().filter((button) => button.tabIndex === 0)).toHaveLength(1);
  });

  it('focuses the toolbar with Alt+F10 and walks it with arrows', async () => {
    await select(1, 3);

    key(window, 'F10', { altKey: true });
    expect(document.activeElement).toBe(buttons()[0]);

    key(buttons()[0], 'ArrowRight');
    expect(document.activeElement).toBe(buttons()[1]);
    await nextTick();
    expect(buttons()[1].tabIndex).toBe(0);
    key(buttons()[1], 'End');
    expect(document.activeElement).toBe(buttons()[2]);
    await nextTick();
    expect(buttons()[2].tabIndex).toBe(0);
    // 不归工具栏管的键原样放行。
    key(buttons()[2], 'a');
    // 未配置 AI：从最后一个按钮继续向右回绕到第一个。
    key(buttons()[2], 'ArrowRight');
    expect(document.activeElement).toBe(buttons()[0]);
    key(buttons()[0], 'ArrowLeft');
    expect(document.activeElement).toBe(buttons()[2]);
    key(buttons()[0], 'Home');
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it('brings the bubble back once the selection changes after Escape', async () => {
    await select(1, 3);
    key(window, 'F10', { altKey: true });
    key(window, 'Escape');
    await flush();
    expect(bubble()).toBeNull();

    // 同一个选区不应被焦点事务叫回来；真正改了选区才恢复。
    await select(1, 2);
    expect(bubble()).not.toBeNull();
  });

  it('leaves the bubble alone on Escape when the editor still owns focus', async () => {
    await select(1, 3);
    editor.view.dom.focus();

    key(window, 'Escape');
    await nextTick();

    // 焦点不在气泡里：这次 Escape 属于编辑器，不能收起气泡。
    expect(bubble()).not.toBeNull();
  });

  it('closes on Escape and returns focus to the editor', async () => {
    await select(1, 3);
    key(window, 'F10', { altKey: true });
    expect(document.activeElement).toBe(buttons()[0]);

    key(window, 'Escape');
    await flush();

    expect(bubble()).toBeNull();
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it('walks the AI task list with arrows and returns focus when it closes', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(document.body.querySelector<HTMLButtonElement>('.ue-bubble__btn--ai'));
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(taskItems()[0]);

    key(taskItems()[0], 'ArrowDown');
    expect(document.activeElement).toBe(taskItems()[1]);
    key(taskItems()[1], 'ArrowUp');
    expect(document.activeElement).toBe(taskItems()[0]);
    key(taskItems()[0], 'End');
    expect(document.activeElement).toBe(taskItems().at(-1));
    key(taskItems().at(-1)!, 'Home');
    expect(document.activeElement).toBe(taskItems()[0]);
    // 不归菜单管的键原样放行。
    key(taskItems()[0], 'a');

    key(window, 'Escape');
    await nextTick();
    expect(document.body.querySelector('.ue-bubble .ue-menu')).toBeNull();
    expect(document.activeElement).toBe(
      document.body.querySelector<HTMLButtonElement>('.ue-bubble__btn--ai')
    );
  });

  it('closes the task list from an outside click without stealing focus', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(document.body.querySelector<HTMLButtonElement>('.ue-bubble__btn--ai'));
    await nextTick();
    await nextTick();
    editor.view.dom.focus();

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();

    expect(document.body.querySelector('.ue-bubble .ue-menu')).toBeNull();
    expect(document.activeElement).toBe(editor.view.dom);
  });
});

describe('AI menu', () => {
  const aiButton = () => document.body.querySelector<HTMLButtonElement>('.ue-bubble__btn--ai');
  const menuItems = () =>
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('.ue-bubble .ue-menu__item'));

  it('offers no AI entry without a provider', async () => {
    await select(1, 3);

    expect(bubble()).not.toBeNull();
    expect(aiButton()).toBeNull();
  });

  it('offers no AI entry when the host configured no recognisable task', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true, tasks: ['nonsense' as AITask] });

    await select(1, 3);

    expect(aiButton()).toBeNull();
  });

  it('lists exactly the tasks the host configured', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true, tasks: ['improve', 'translate'] });
    await select(1, 3);

    press(aiButton());
    await nextTick();

    expect(aiButton()?.getAttribute('aria-haspopup')).toBe('menu');
    expect(aiButton()?.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.querySelector('.ue-bubble .ue-menu')?.getAttribute('role')).toBe('menu');
    expect(menuItems().every((item) => item.getAttribute('role') === 'menuitem')).toBe(true);
    expect(menuItems().map((item) => item.textContent?.trim())).toEqual(['润色', '翻译']);
  });

  // The bubble is `position: fixed`, so a task list hanging off the bottom of the
  // window cannot be scrolled to — the tasks below the fold are simply gone.
  it('opens the task list upwards when it would not fit below', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({
      left: 200,
      right: 210,
      top: 700,
      bottom: 720
    });
    await select(1, 3);
    await nextTick();

    press(aiButton());
    await nextTick();
    await nextTick();
    await nextTick();

    const menu = document.body.querySelector<HTMLElement>('.ue-bubble .ue-menu');
    expect(menu?.style.bottom).toBe('calc(100% + 6px)');
    expect(menu?.style.top).toBe('');
  });

  it('keeps the task list below the bubble when there is room for it', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({
      left: 200,
      right: 210,
      top: 100,
      bottom: 120
    });
    await select(1, 3);
    await nextTick();

    press(aiButton());
    await nextTick();
    await nextTick();
    await nextTick();

    const menu = document.body.querySelector<HTMLElement>('.ue-bubble .ue-menu');
    expect(menu?.style.top).toBe('calc(100% + 6px)');
    expect(menu?.style.bottom).toBe('');
  });

  it('closes the task list on Escape without closing the bubble', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);
    press(aiButton());
    await nextTick();
    expect(document.body.querySelector('.ue-bubble .ue-menu')).not.toBeNull();

    // 其它键不关菜单。
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    await nextTick();
    expect(document.body.querySelector('.ue-bubble .ue-menu')).not.toBeNull();

    // 焦点通常还在编辑器里（菜单按钮用了 mousedown.prevent），所以按键从 window
    // 上收。
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();

    expect(document.body.querySelector('.ue-bubble .ue-menu')).toBeNull();
    expect(bubble()).not.toBeNull();
  });

  it('caps the task list to the roomier side when it fits on neither', async () => {
    wrapper.unmount();
    editor.destroy();
    vi.stubGlobal('innerHeight', 500);
    mountBubble({ hasAI: true });
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({
      left: 200,
      right: 210,
      top: 248,
      bottom: 268
    });
    await select(1, 3);
    await nextTick();

    press(aiButton());
    await nextTick();
    await nextTick();
    await nextTick();

    const menu = document.body.querySelector<HTMLElement>('.ue-bubble .ue-menu');
    // 310px 的列表上下都放不下：选空间更大的下方（244px），并让它可滚动。
    expect(menu?.style.top).toBe('calc(100% + 6px)');
    expect(menu?.style.maxHeight).toBe('244px');
    expect(menu?.style.overflowY).toBe('auto');
  });

  it('hands the picked task to the host and gets out of the way', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(aiButton());
    await nextTick();

    const translate = menuItems().find((item) => item.textContent?.trim() === '翻译');
    expect(translate).toBeDefined();
    press(translate);
    await nextTick();

    expect(wrapper.emitted('ai')).toEqual([['translate']]);
    expect(bubble()).toBeNull();
  });

  it('closes the menu again on a second click of the AI button', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(aiButton());
    await nextTick();
    await nextTick();
    expect(menuItems()).not.toHaveLength(0);

    press(aiButton());
    await nextTick();
    expect(menuItems()).toHaveLength(0);
    expect(aiButton()?.getAttribute('aria-expanded')).toBe('false');
  });

  // TB-2：`update()` 曾经因为 menuOpen 而保留气泡，选区塌缩后菜单还挂着，
  // 点任务会在光标处执行——用户以为是在改原文。
  it('子菜单打开后选区塌缩则关闭菜单', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(aiButton());
    await nextTick();
    expect(menuItems()).not.toHaveLength(0);

    await select(2, 2);

    expect(bubble()).toBeNull();
    expect(menuItems()).toHaveLength(0);
  });

  // `update()` 关菜单是同步改 ref、Vue 摘 DOM 却要等下一个 tick。这一帧里旧
  // 菜单项仍挂在文档上，点击照样会调到 `pick()`——选区已经塌缩，任务不能执行。
  it('does not run a task once the selection has collapsed behind the menu', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(aiButton());
    await nextTick();

    // 不 await：让 DOM 留在原地，复现“塌缩后仍能点到旧菜单项”的那一帧。
    editor.commands.setTextSelection({ from: 2, to: 2 });
    const translate = menuItems().find((item) => item.textContent?.trim() === '翻译');
    expect(translate).toBeDefined();
    press(translate);
    await nextTick();

    expect(wrapper.emitted('ai')).toBeUndefined();
    expect(bubble()).toBeNull();
  });

  // 同一帧的另一种竞态：选区被换成节点选区（如点中图片）。任务同样不该执行。
  it('does not run a task once the selection has become a node selection behind the menu', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(aiButton());
    await nextTick();

    editor.commands.setNodeSelection(0);
    const translate = menuItems().find((item) => item.textContent?.trim() === '翻译');
    expect(translate).toBeDefined();
    press(translate);
    await nextTick();

    expect(wrapper.emitted('ai')).toBeUndefined();
    expect(bubble()).toBeNull();
  });

  it('keeps the bubble alive while its own menu holds the focus', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(aiButton());
    await nextTick();

    // 键盘用户 Tab 进菜单：焦点落在气泡内部，气泡不能从菜单底下消失。
    menuItems()[0]?.focus();
    await nextTick();

    expect(bubble()).not.toBeNull();
    expect(menuItems()).not.toHaveLength(0);
  });

  it('keeps the menu while focus moves between its items', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(aiButton());
    await nextTick();

    menuItems()[0]?.focus();
    menuItems()[1]?.focus();
    await nextTick();

    expect(menuItems()).not.toHaveLength(0);
  });

  it('closes the menu and bubble when focus leaves it', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(aiButton());
    await nextTick();
    menuItems()[0]?.focus();

    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    await nextTick();

    expect(bubble()).toBeNull();
  });

  it('keeps the bubble when the editor regains focus before the deferred check', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    // blur 后延迟到下一个 tick 才判断焦点落点；期间回到编辑器就不该收。
    editor.view.dom.blur();
    editor.view.dom.focus();
    await nextTick();

    expect(bubble()).not.toBeNull();
  });
});

describe('dismissal', () => {
  it('closes bubble and menu together on a click anywhere outside', async () => {
    wrapper.unmount();
    editor.destroy();
    mountBubble({ hasAI: true });
    await select(1, 3);

    press(document.body.querySelector<HTMLButtonElement>('.ue-bubble__btn--ai'));
    await nextTick();

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();

    expect(bubble()).toBeNull();
  });

  it('survives a click on its own buttons', async () => {
    await select(1, 3);

    bubbleButton('加粗')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();

    expect(bubble()).not.toBeNull();
  });

  it('takes itself down and stops listening when the editor chrome unmounts', async () => {
    await select(1, 3);
    expect(bubble()).not.toBeNull();

    wrapper.unmount();
    await nextTick();
    expect(bubble()).toBeNull();

    // A live editor must not be able to resurrect a bubble nobody is rendering.
    await select(1, 2);
    expect(bubble()).toBeNull();
  });
});
