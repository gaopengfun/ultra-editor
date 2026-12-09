import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import UeDialog from './UeDialog.vue';

let wrapper: VueWrapper;
let extra: VueWrapper | undefined;

afterEach(() => {
  extra?.unmount();
  extra = undefined;
  wrapper?.unmount();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

const dialog = () => document.body.querySelector<HTMLElement>('.ue-dialog');
const panel = () => document.body.querySelector<HTMLElement>('.ue-dialog__panel');
const closeButton = () => document.body.querySelector<HTMLButtonElement>('.ue-dialog__close');

/** Mount closed, then open — the v-model flow every caller uses. */
async function openDialog(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  wrapper = mount(UeDialog, {
    props: { modelValue: false, closeLabel: '关闭', ...props },
    slots: { default: '<p class="body">正文</p>', ...slots },
    attachTo: document.body
  });
  await wrapper.setProps({ modelValue: true });
  return wrapper;
}

// `keyCode` 是 jsdom 仍接受的遗留字段，但没有出现在 `KeyboardEventInit` 的类型里。
const press = (key: string, init: KeyboardEventInit & { keyCode?: number } = {}) =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));

describe('UeDialog', () => {
  it('renders nothing until it is opened', () => {
    wrapper = mount(UeDialog, {
      props: { modelValue: false, closeLabel: '关闭' },
      attachTo: document.body
    });
    expect(dialog()).toBeNull();
  });

  it('teleports a modal dialog to <body> and renders the default slot in its body', async () => {
    await openDialog({ title: '插入链接' });

    expect(dialog()).not.toBeNull();
    expect(wrapper.element.contains(dialog())).toBe(false);
    expect(dialog()?.getAttribute('role')).toBe('dialog');
    expect(dialog()?.getAttribute('aria-modal')).toBe('true');
    expect(document.body.querySelector('.ue-dialog__body .body')?.textContent).toBe('正文');
  });

  it('labels itself by its title element when a title is given', async () => {
    await openDialog({ title: '插入链接' });

    const id = dialog()?.getAttribute('aria-labelledby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id as string)?.textContent).toBe('插入链接');
  });

  it('leaves aria-labelledby off entirely when there is no title', async () => {
    await openDialog();
    expect(dialog()?.hasAttribute('aria-labelledby')).toBe(false);
  });

  it('defaults to a 480px panel and honours an explicit width', async () => {
    await openDialog();
    expect(panel()?.style.getPropertyValue('--ue-dialog-width')).toBe('480px');

    await wrapper.setProps({ width: '420px' });
    expect(panel()?.style.getPropertyValue('--ue-dialog-width')).toBe('420px');
  });

  it('renders no footer unless a footer slot is supplied', async () => {
    await openDialog();
    expect(document.body.querySelector('.ue-dialog__footer')).toBeNull();

    wrapper.unmount();
    await openDialog({}, { footer: '<button class="ok">确定</button>' });
    expect(document.body.querySelector('.ue-dialog__footer .ok')?.textContent).toBe('确定');
  });

  it('closes on the header close button', async () => {
    await openDialog({ title: '甲', closeLabel: '关闭' });
    expect(closeButton()?.getAttribute('aria-label')).toBe('关闭');
    expect(closeButton()?.title).toBe('关闭');
    closeButton()?.click();

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false]);
  });

  it('has no built-in label to fall back to', async () => {
    // closeLabel 现在是必填的；这里模拟 JS 调用方漏传，确认组件不会自己造一个
    // 英文标签出来。
    await openDialog({ closeLabel: undefined });
    expect(closeButton()?.getAttribute('aria-label')).toBeNull();
  });

  it('closes on a backdrop mousedown but ignores one that started inside the panel', async () => {
    await openDialog();

    panel()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();

    dialog()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false]);
  });

  it('closes on Escape from anywhere on the page', async () => {
    await openDialog();
    press('Escape');

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false]);
  });

  // 组字时的 Escape 是取消候选词，对话框若跟着关掉，用户正在拼的内容就没了。
  it('ignores an Escape that belongs to an IME composition', async () => {
    await openDialog();

    press('Escape', { isComposing: true });
    press('Escape', { keyCode: 229 });

    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });

  // 两个对话框同时开着时，一次 Escape 只能关掉最上面那个——底下那个通常正是
  // 打开上面这个的入口，跟着一起关会让用户丢失上下文。
  it('closes only the top-most dialog on Escape', async () => {
    wrapper = mount(UeDialog, {
      props: { modelValue: true, title: '底层' },
      attachTo: document.body
    });
    extra = mount(UeDialog, {
      props: { modelValue: true, title: '顶层' },
      attachTo: document.body
    });
    const top = extra;
    await new Promise((resolve) => setTimeout(resolve, 0));

    press('Escape');
    expect(top.emitted('update:modelValue')?.at(-1)).toEqual([false]);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();

    // 顶层落下去之后，Escape 才轮到它下面那个。
    await top.setProps({ modelValue: false });
    top.unmount();
    extra = undefined;
    press('Escape');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false]);
  });

  // 两层对话框叠放时，焦点陷阱归栈顶：下层若也响应 Tab，焦点就会被拉回它的
  // 面板，用户在顶层输入框里按 Tab 永远走不出去。
  it('只让栈顶对话框处理 Tab，下层不抢焦点', async () => {
    wrapper = mount(UeDialog, {
      props: { modelValue: true, title: '底层' },
      slots: { default: '<input class="low-mid" /><button class="low-last">底层按钮</button>' },
      attachTo: document.body
    });
    extra = mount(UeDialog, {
      props: { modelValue: true, title: '顶层' },
      slots: { default: '<input class="top-mid" /><button class="top-last">顶层按钮</button>' },
      attachTo: document.body
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 顶层焦点停在中间控件：栈顶不拦截，下层也不该抢走它。
    const mid = document.body.querySelector<HTMLElement>('.top-mid');
    mid?.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true
    });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(mid);
  });

  // 裁切器把对话框放在 `v-if` 后面挂载，且 modelValue 一开始就是 true，
  // 所以 watcher 永远等不到 false→true 的翻转。
  it('wires Escape and initial focus when created already open', async () => {
    wrapper = mount(UeDialog, {
      props: { modelValue: true, title: '裁切' },
      slots: { default: '<p class="body">正文</p>' },
      attachTo: document.body
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.activeElement).toBe(closeButton());

    press('Escape');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false]);
  });

  it('restores focus when the parent unmounts it while open', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    wrapper = mount(UeDialog, {
      props: { modelValue: true },
      attachTo: document.body
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    wrapper.unmount();
    expect(document.activeElement).toBe(trigger);
  });

  it('emits closed and restores focus to whatever opened it', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    await openDialog({ title: '甲' });
    expect(document.activeElement).toBe(closeButton());

    await wrapper.setProps({ modelValue: false });

    expect(wrapper.emitted('closed')).toHaveLength(1);
    expect(document.activeElement).toBe(trigger);
  });

  // The close button is the first focusable in DOM order because it lives in the
  // header, so "focus the first control" would hand every dialog's opening
  // keystroke to a button that dismisses it. Content comes first.
  it('opens with the caret on the first control in the body, not the close button', async () => {
    await openDialog({}, { default: '<input class="url" /><button class="go">确定</button>' });

    expect(document.activeElement).toBe(document.body.querySelector('.url'));
  });

  it('wraps Tab from the last control back to the first', async () => {
    await openDialog({}, { default: '<input class="first" /><button class="last">确定</button>' });
    const last = document.body.querySelector<HTMLElement>('.last');
    last?.focus();

    press('Tab');

    expect(document.activeElement).toBe(closeButton());
  });

  it('wraps Shift+Tab from the first control round to the last', async () => {
    await openDialog({}, { default: '<input class="first" /><button class="last">确定</button>' });
    closeButton()?.focus();

    press('Tab', { shiftKey: true });

    expect(document.activeElement).toBe(document.body.querySelector('.last'));
  });

  it('pulls focus back into the panel when Tab is pressed from outside it', async () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);

    await openDialog({}, { default: '<button class="last">确定</button>' });

    outside.focus();
    press('Tab');
    expect(document.activeElement).toBe(closeButton());

    outside.focus();
    press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(document.body.querySelector('.last'));
  });

  it('still traps Tab when the body holds nothing focusable — the close button is always there', async () => {
    await openDialog({}, { default: '<p>纯文本，没有任何可聚焦的控件</p>' });

    // The header close button is the panel's only focusable, so it is both the
    // first and the last: Tab in either direction has to land back on it.
    expect(document.activeElement).toBe(closeButton());

    press('Tab');
    expect(document.activeElement).toBe(closeButton());

    press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(closeButton());
  });

  it('lets Tab move naturally between controls in the middle of the panel', async () => {
    await openDialog({}, { default: '<input class="mid" /><button class="last">确定</button>' });
    const mid = document.body.querySelector<HTMLElement>('.mid');
    mid?.focus();

    for (const shiftKey of [false, true]) {
      const event = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
        shiftKey
      });
      window.dispatchEvent(event);

      // Only the two ends of the panel are trapped; the middle is the browser's.
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(mid);
    }
  });

  it('leaves any other key alone', async () => {
    await openDialog({}, { default: '<input class="first" />' });
    const input = document.body.querySelector<HTMLElement>('.first');
    input?.focus();

    press('a');

    expect(document.activeElement).toBe(input);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });

  it('stops listening for keys once closed, so Escape no longer fires', async () => {
    await openDialog();
    await wrapper.setProps({ modelValue: false });

    press('Escape');

    // Only the close that the setProps itself represents — no extra emit.
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });

  // 对话框声明了 aria-modal，背景页面就不该还能滚——滚轮和触摸会穿透面板，
  // 把后面的正文一起滚走。
  it('locks page scrolling while open and restores it on close', async () => {
    await openDialog();
    expect(document.body.style.overflow).toBe('hidden');

    await wrapper.setProps({ modelValue: false });
    expect(document.body.style.overflow).toBe('');
  });

  // 宿主页面可能自己给 body 设过 overflow；关闭时恢复这个原值而不是清空。
  it('restores an overflow the host page had already set', async () => {
    document.body.style.overflow = 'scroll';
    await openDialog();
    expect(document.body.style.overflow).toBe('hidden');

    await wrapper.setProps({ modelValue: false });
    expect(document.body.style.overflow).toBe('scroll');
  });

  // 从提示框里再弹确认框时两层对话框同时存在；关掉上面那个时背景必须仍然
  // 锁着，否则用户滚动的还是后面的页面。
  it('keeps the page locked until the last of two dialogs closes', async () => {
    wrapper = mount(UeDialog, {
      props: { modelValue: true, title: '底层' },
      attachTo: document.body
    });
    extra = mount(UeDialog, {
      props: { modelValue: true, title: '顶层' },
      attachTo: document.body
    });
    const top = extra;
    expect(document.body.style.overflow).toBe('hidden');

    await top.setProps({ modelValue: false });
    top.unmount();
    extra = undefined;
    expect(document.body.style.overflow).toBe('hidden');

    await wrapper.setProps({ modelValue: false });
    expect(document.body.style.overflow).toBe('');
  });

  // 将来若多一条绑定入口（例如换一种打开方式），重复 bind 不能让滚动锁计数
  // 多加一次：关闭只释放一次，多出来的那一份会把页面永久锁死。
  it('重复绑定只加锁一次', async () => {
    await openDialog();
    // 从组件外部再走一次内部绑定路径，模拟第二条绑定入口。
    (wrapper.vm as unknown as { bind: () => void }).bind();
    expect(document.body.style.overflow).toBe('hidden');

    await wrapper.setProps({ modelValue: false });
    expect(document.body.style.overflow).toBe('');
  });

  // 通过卸载父组件关闭会跳过 watcher 的 false 分支，滚动锁必须在卸载钩子里
  // 也释放，否则整个页面再也滚不动。
  it('releases the scroll lock when unmounted while open', async () => {
    wrapper = mount(UeDialog, { props: { modelValue: true }, attachTo: document.body });
    expect(document.body.style.overflow).toBe('hidden');

    wrapper.unmount();
    expect(document.body.style.overflow).toBe('');
  });

  it('unbinds its key listener on unmount', async () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    await openDialog();
    wrapper.unmount();

    expect(remove).toHaveBeenCalledWith('keydown', expect.any(Function), true);
    remove.mockRestore();
  });

  // Opening moves focus into the panel a tick late, by which point a dialog torn
  // down in the meantime has no panel left to focus.
  it('survives being torn down before it has finished opening', async () => {
    wrapper = mount(UeDialog, {
      props: { modelValue: false, closeLabel: '关闭' },
      attachTo: document.body
    });

    await wrapper.setProps({ modelValue: true });
    expect(() => wrapper.unmount()).not.toThrow();
  });
});
