import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import UeGridPicker from './UeGridPicker.vue';

/** 外部点击监听故意延后一个动画帧绑定。 */
async function settle() {
  await nextTick();
  await nextTick();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

let wrapper: VueWrapper;

afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = '';
});

const hint = ({ rows, cols }: { rows: number; cols: number }) => `${rows} × ${cols}`;

const trigger = () => wrapper.get('button.ue-tb-btn');
/** 面板 Teleport 到 body，不在 `wrapper.element` 里。 */
const panel = () => document.body.querySelector<HTMLElement>('.ue-popover__panel');
const grid = () => document.body.querySelector<HTMLElement>('.ue-grid');
const cells = () => Array.from(document.body.querySelectorAll<HTMLElement>('.ue-grid__cell'));
const lit = () =>
  cells()
    .map((cell, index) => (cell.classList.contains('is-on') ? index : -1))
    .filter((index) => index >= 0);
const caption = () => document.body.querySelector('.ue-grid__label')?.textContent?.trim();

function render(props: Record<string, unknown> = {}) {
  wrapper = mount(UeGridPicker, {
    props: { icon: 'table', title: '表格', cols: 4, hint, ...props },
    attachTo: document.body
  });
  return wrapper;
}

/** Teleport 后不能再用 VTU 的 trigger，直接派发原生事件。 */
const hover = (index: number) =>
  cells()[index].dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));

describe('UeGridPicker', () => {
  it('keeps the panel closed until the trigger is clicked', async () => {
    render();
    expect(panel()).toBeNull();

    await trigger().trigger('click');

    expect(panel()).not.toBeNull();
    expect(trigger().classes()).toContain('is-active');
  });

  it('closes again on a second click of the trigger', async () => {
    render();
    await trigger().trigger('click');
    await trigger().trigger('click');

    expect(panel()).toBeNull();
    expect(trigger().classes()).not.toContain('is-active');
  });

  it('closes on a real second click, where mousedown reaches the window first', async () => {
    render();
    await trigger().trigger('click');
    await settle();

    // 真实点击是 mousedown → mouseup → click。窗口监听此时已绑定，
    // 会先看到 mousedown；它不能把触发器当成「点击外部」。
    trigger().element.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    );
    trigger().element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();

    expect(panel()).toBeNull();
    expect(trigger().classes()).not.toContain('is-active');
  });

  // 面板是 `position: fixed`。只要祖先带 transform / filter / contain，fixed 就
  // 相对该祖先定位，整个面板会偏出一截。Teleport 到 body 才能保证锚点就是视口坐标。
  it('teleports the panel out of a transformed ancestor', async () => {
    const host = document.createElement('div');
    host.style.transform = 'translate(40px, 40px)';
    document.body.appendChild(host);

    wrapper = mount(UeGridPicker, {
      props: { icon: 'table', title: '表格', cols: 4, hint },
      attachTo: host
    });

    const root = wrapper.element as HTMLElement;
    root.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 100,
        right: 140,
        bottom: 124,
        width: 40,
        height: 24,
        x: 100,
        y: 100,
        toJSON: () => ({})
      }) as DOMRect;

    await trigger().trigger('click');
    await nextTick();

    expect(panel()?.parentElement).toBe(document.body);
    expect(host.querySelector('.ue-popover__panel')).toBeNull();
    // 锚在触发器左下角下方 6px，没有被祖先的 transform 再推 40px。
    expect(panel()?.style.left).toBe('100px');
    expect(panel()?.style.top).toBe('130px');
  });

  it('lays out a single row of cells when no row count is given', async () => {
    render({ cols: 5 });
    await trigger().trigger('click');

    expect(cells()).toHaveLength(5);
    expect(grid()?.getAttribute('style')).toContain('repeat(5, 24px)');
  });

  it('moves focus into the grid and walks it with the keyboard', async () => {
    render({ rows: 2, cols: 3 });
    await trigger().trigger('click');
    await nextTick();

    // 打开即聚焦第一个格子，且 Tab 序列里只有一个格子。
    expect(document.activeElement).toBe(cells()[0]);
    expect(cells().filter((cell) => cell.getAttribute('tabindex') === '0')).toHaveLength(1);

    cells()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(cells()[1]);
    cells()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(cells()[4]);
    cells()[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement).toBe(cells()[3]);
  });

  it('walks up, to the row end, and closes on Escape or Tab', async () => {
    render({ rows: 2, cols: 3 });
    await trigger().trigger('click');
    await nextTick();

    cells()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(cells()[3]);
    cells()[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(document.activeElement).toBe(cells()[0]);
    cells()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(cells()[2]);
    cells()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(cells()[1]);
    // 不归它管的键原样放行。
    cells()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(document.activeElement).toBe(cells()[1]);

    // 真实聚焦（Tab 进入网格）也要预览对应尺寸。
    cells()[3].focus();
    await nextTick();
    expect(caption()).toBe('2 × 1');

    cells()[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger().element);
  });

  it('closes before focus leaves the panel with Tab', async () => {
    render({ rows: 2, cols: 2 });
    await trigger().trigger('click');
    await nextTick();

    cells()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await nextTick();
    expect(panel()).toBeNull();
  });

  it('picks the focused cell with Enter', async () => {
    render({ rows: 2, cols: 2 });
    await trigger().trigger('click');
    await nextTick();

    cells()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    cells()[1].click();
    await nextTick();

    expect(wrapper.emitted('pick')).toEqual([[{ rows: 1, cols: 2 }]]);
    expect(document.activeElement).toBe(trigger().element);
  });

  it('exposes the trigger as a dialog popup', async () => {
    render();
    expect(trigger().attributes('aria-haspopup')).toBe('dialog');
    expect(trigger().attributes('aria-expanded')).toBe('false');

    await trigger().trigger('click');
    expect(trigger().attributes('aria-expanded')).toBe('true');
  });

  it('lays out a rows × cols matrix when both bounds are given', async () => {
    render({ rows: 3, cols: 4 });
    await trigger().trigger('click');

    expect(cells()).toHaveLength(12);
    expect(grid()?.getAttribute('role')).toBe('grid');
    expect(grid()?.getAttribute('aria-label')).toBe('表格');
  });

  it('previews an r × c block when the cell at (r, c) is hovered', async () => {
    render({ rows: 3, cols: 4 });
    await trigger().trigger('click');

    // Row 2, column 3 → the zero-based index 6 in a 4-wide grid.
    hover(6);
    await nextTick();

    expect(lit()).toEqual([0, 1, 2, 4, 5, 6]);
  });

  it('lights nothing at all until a cell is hovered', async () => {
    render({ rows: 3, cols: 4 });
    await trigger().trigger('click');

    expect(lit()).toEqual([]);
  });

  it('reads out the hovered size and falls back to the title otherwise', async () => {
    render({ rows: 3, cols: 4 });
    await trigger().trigger('click');
    expect(caption()).toBe('表格');

    hover(6);
    await nextTick();
    expect(caption()).toBe('2 × 3');

    panel()?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    await nextTick();
    expect(caption()).toBe('表格');
    expect(lit()).toEqual([]);
  });

  it('labels every cell with the size it would pick', async () => {
    render({ rows: 2, cols: 2 });
    await trigger().trigger('click');

    expect(cells().map((cell) => cell.getAttribute('aria-label'))).toEqual([
      '1 × 1',
      '1 × 2',
      '2 × 1',
      '2 × 2'
    ]);
  });

  it('emits the picked dimensions and closes', async () => {
    render({ rows: 3, cols: 4 });
    await trigger().trigger('click');
    cells()[6].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();

    expect(wrapper.emitted('pick')).toEqual([[{ rows: 2, cols: 3 }]]);
    expect(panel()).toBeNull();
  });

  it('forgets the previous hover when reopened', async () => {
    render({ rows: 3, cols: 4 });
    await trigger().trigger('click');
    hover(6);
    await nextTick();
    await trigger().trigger('click');
    await trigger().trigger('click');

    expect(lit()).toEqual([]);
    expect(caption()).toBe('表格');
  });

  it('keeps the editor selection by preventing mousedown on the trigger and the cells', async () => {
    render();
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    trigger().element.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);

    await trigger().trigger('click');
    const cellDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    cells()[0].dispatchEvent(cellDown);
    expect(cellDown.defaultPrevented).toBe(true);
  });

  it('refuses to open while disabled, even if a click reaches it anyway', async () => {
    render({ disabled: true });

    expect(trigger().attributes('disabled')).toBeDefined();
    trigger().element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();

    expect(panel()).toBeNull();
    expect(wrapper.emitted('pick')).toBeUndefined();
  });

  it('closes on a mousedown outside itself but survives one inside the panel', async () => {
    render({ rows: 2, cols: 2 });
    await trigger().trigger('click');
    await settle();

    grid()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(panel()).not.toBeNull();

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(panel()).toBeNull();
  });

  it('stops listening for outside clicks once closed and after unmount', async () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    render();

    await trigger().trigger('click');
    await trigger().trigger('click');
    expect(remove).toHaveBeenCalledWith('mousedown', expect.any(Function), true);

    remove.mockClear();
    await trigger().trigger('click');
    wrapper.unmount();
    expect(remove).toHaveBeenCalledWith('mousedown', expect.any(Function), true);
    remove.mockRestore();
  });
});
