import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { createUltraKit } from '../kit';

const TWO_ROWS =
  '<table><tbody>' +
  '<tr><td><p>甲</p></td><td><p>乙</p></td></tr>' +
  '<tr><td><p>丙</p></td><td><p>丁</p></td></tr>' +
  '</tbody></table><p>结尾</p>';

const editors: Editor[] = [];

function makeEditor(content: string) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const instance = new Editor({ element, content, extensions: createUltraKit() });
  editors.push(instance);
  return instance;
}

/**
 * jsdom lays nothing out, so every rect is zero. The plugin's grab zone is real
 * geometry, so a row has to be given one before a drag means anything.
 */
function layout(row: Element, top: number, height: number) {
  row.getBoundingClientRect = () => {
    // 拖拽预览通过 decoration 写到行上的内联高度；浏览器会立即按它重排，
    // jsdom 不会。桩读取内联高度，才能模拟「过期预览撑高后」的真实几何。
    const inline = parseFloat((row as HTMLElement).style.height);
    const actual = Number.isFinite(inline) ? inline : height;
    return {
      top,
      bottom: top + actual,
      height: actual,
      left: 0,
      right: 0,
      width: 0,
      x: 0,
      y: top
    } as DOMRect;
  };
}

function mouse(target: EventTarget, type: string, clientY = 0) {
  target.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientY,
      // 真实的按下/拖动事件 buttons 为 1，松开为 0。插件靠它识别「在窗口外
      // 松开、document 没收到 mouseup」的残留拖拽。
      buttons: type === 'mouseup' ? 0 : 1
    })
  );
}

let editor: Editor;

function rows() {
  return Array.from(editor.view.dom.querySelectorAll('tr'));
}

function marked() {
  return Array.from(editor.view.dom.querySelectorAll('.ue-row-resize-target'));
}

beforeEach(() => {
  document.body.innerHTML = '';
  // prosemirror-tables' column resizer answers the same mouse events and calls
  // posAtCoords, which jsdom cannot serve. Without this it throws over the top of
  // every assertion here.
  document.elementFromPoint = () => null;
  editor = makeEditor(TWO_ROWS);
});

afterEach(() => {
  while (editors.length) {
    const instance = editors.pop();
    if (instance && !instance.isDestroyed) instance.destroy();
  }
});

describe('ResizableTableRow height attribute', () => {
  it('reads an existing inline height back off the DOM', () => {
    editor.commands.setContent(
      '<table><tbody><tr style="height: 80px"><td><p>甲</p></td></tr></tbody></table>'
    );
    expect(editor.getHTML()).toContain('height: 80px');
  });

  it('ignores a row height that is not a pixel number', () => {
    editor.commands.setContent(
      '<table><tbody><tr style="height: auto"><td><p>甲</p></td></tr></tbody></table>'
    );
    expect(editor.getHTML()).not.toContain('height');
  });

  // parseInt('2em') 是 2：非 px 单位会被当成像素写回文档，行高从 2em 变成 2px。
  it.each(['2em', '50%', '1.5rem'])('非 px 行高（%s）不被按 px 解析', (height) => {
    editor.commands.setContent(
      `<table><tbody><tr style="height: ${height}"><td><p>甲</p></td></tr></tbody></table>`
    );

    expect(editor.getHTML()).not.toContain('height');
  });
});

describe('ResizableTableRow drag', () => {
  it('persists a dragged row height as an inline style', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first.querySelector('td')!, 'mousedown', 40);
    mouse(document, 'mousemove', 100);
    mouse(document, 'mouseup', 100);

    // 40px tall, dragged 60px down.
    expect(editor.getHTML()).toContain('height: 100px');
  });

  it('tracks the height on the row itself before the drop commits it', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mousemove', 90);

    expect(first.style.height).toBe('90px');
    // Nothing is written to the document until the pointer comes up.
    expect(editor.getHTML()).not.toContain('height:');

    mouse(document, 'mouseup', 90);
    expect(editor.getHTML()).toContain('height: 90px');
  });

  it('clamps a row dragged past the top to the minimum height', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mouseup', -500);

    expect(editor.getHTML()).toContain('height: 24px');
  });

  it('leaves an automatic row height alone on a click without a drag', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mouseup', 40);

    // 单击只清预览：把自动行高固化成内联值，还会顺带产生一步撤销。
    expect(editor.getHTML()).not.toContain('height:');
    expect(editor.can().undo()).toBe(false);
  });

  it('ends a drag whose mouseup was lost outside the window', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    // 在窗口外松开后 document 收不到 mouseup；回到页面只移动鼠标时 buttons 为 0。
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientY: 90, buttons: 0 }));

    expect(editor.view.dom.classList.contains('ue-row-resizing')).toBe(false);
    expect(editor.getHTML()).not.toContain('height:');
  });

  it('ends a drag when the window loses focus', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mousemove', 90);
    window.dispatchEvent(new Event('blur'));

    expect(editor.view.dom.classList.contains('ue-row-resizing')).toBe(false);
    expect(editor.getHTML()).not.toContain('height:');
  });

  it('marks the resizing editor while the pointer is down', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    expect(editor.view.dom.classList.contains('ue-row-resizing')).toBe(true);

    mouse(document, 'mouseup', 40);
    expect(editor.view.dom.classList.contains('ue-row-resizing')).toBe(false);
    expect(editor.view.dom.style.cursor).toBe('');
  });

  it('cancels the preview when the editor becomes read-only mid-drag', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mousemove', 90);
    editor.setEditable(false);

    // 预览是 decoration，取消它不会碰到文档。
    expect(editor.getHTML()).not.toContain('height');
  });

  it('clears the hover indicator when the editor becomes read-only without a drag', () => {
    const [first] = rows();
    layout(first, 0, 40);

    // 只悬停在行底边：activeRow 已置位，但从未按下鼠标（endDrag 为 null）。
    mouse(first.querySelector('td')!, 'mousemove', 40);
    expect(marked().length).toBeGreaterThan(0);

    editor.setEditable(false);

    expect(marked()).toHaveLength(0);
  });

  it('leaves no document listeners behind once the pointer comes up', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mouseup', 100);

    const committed = editor.view.dom.querySelector('tr')!;
    const height = (committed as HTMLElement).style.height;
    mouse(document, 'mousemove', 400);

    expect((committed as HTMLElement).style.height).toBe(height);
  });

  it('takes its document listeners with it when the editor is destroyed mid-drag', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    editor.destroy();

    // A listener that outlives the view would fire against a dead one.
    expect(() => mouse(document, 'mousemove', 400)).not.toThrow();
    expect(first.style.height).toBe('');
  });

  it('drops a height for a row that was deleted mid-drag', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    editor.commands.setContent('<p>表格没了</p>');
    mouse(document, 'mouseup', 100);

    expect(editor.getHTML()).toBe('<p>表格没了</p>');
  });

  it('drops the height when the dragged row itself is deleted mid-drag', () => {
    editor.commands.setContent(
      '<table><tbody>' +
        '<tr><td><p>甲</p></td></tr>' +
        '<tr><td><p>乙</p></td></tr>' +
        '<tr><td><p>丙</p></td></tr>' +
        '</tbody></table><p>结尾</p>'
    );
    const tableRows = rows();
    tableRows.forEach((row, index) => layout(row, index * 40, 40));

    const $pos = editor.state.doc.resolve(editor.view.posAtDOM(tableRows[0], 0));
    let rowPos = -1;
    for (let depth = $pos.depth; depth > 0; depth--) {
      if ($pos.node(depth).type.name === 'tableRow') {
        rowPos = $pos.before(depth);
        break;
      }
    }
    const rowNode = editor.state.doc.nodeAt(rowPos)!;

    mouse(tableRows[0].querySelector('td')!, 'mousedown', 40);
    // 只删被拖的那一行：映射后的位置仍落在下一行的起点，只查类型是查不出来的。
    editor.view.dispatch(editor.state.tr.delete(rowPos, rowPos + rowNode.nodeSize));
    mouse(document, 'mousemove', 90);
    mouse(document, 'mouseup', 90);

    expect(editor.getHTML()).not.toContain('height:');
  });

  it('ends the previous drag when a new mousedown starts', () => {
    const [first, second] = rows();
    layout(first, 0, 40);
    layout(second, 40, 60);

    // A browser can swallow a mouseup — released outside the window, pressed
    // again. The first drag must be disarmed by the second mousedown, so only
    // the row that was actually grabbed last gets the committed height.
    mouse(first, 'mousedown', 40);
    mouse(second, 'mousedown', 100);
    mouse(document, 'mouseup', 150);

    const [top, bottom] = rows();
    expect(bottom.style.height).toBe('110px');
    expect(top.style.height).toBe('');
  });

  it('丢失 mouseup 后再次拖拽不会保留旧监听', () => {
    const [first, second] = rows();
    layout(first, 0, 40);
    layout(second, 40, 60);

    // 窗口外松开：第一次拖拽的监听仍挂在 document 上，随后用户回到页面，
    // 直接在另一行重新按下。旧拖拽如果不先结束，它的监听就再也没有清理入口。
    mouse(first, 'mousedown', 40);
    mouse(second, 'mousedown', 100);

    // 拖拽途中切成只读，之后唯一一次 mouseup 到达。
    editor.setEditable(false);
    mouse(document, 'mouseup', 150);

    // 残留监听若还在，会以旧拖拽的高度写只读文档。
    expect(editor.getHTML()).not.toContain('height');
  });

  it('新拖拽按在行外时立即清掉旧预览', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mousemove', 90);
    expect(first.style.height).toBe('90px');
    expect(marked().length).toBeGreaterThan(0);

    // 丢失 mouseup 后，下一次按下落在行外的普通区域：旧预览和指示条
    // 必须当场消失，而不是留到下一次 mousemove 才清。
    mouse(editor.view.dom.querySelector(':scope > p')!, 'mousedown', 300);

    expect(first.style.height).toBe('');
    expect(marked()).toHaveLength(0);
  });

  it('新拖拽按在旧预览边缘时以真实行高为基线', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mousemove', 90);
    // 浏览器里行已被 decoration 撑到 90px，用户按着看到的「新边缘」再按一次。
    expect(first.style.height).toBe('90px');

    mouse(first, 'mousedown', 90);
    mouse(document, 'mouseup', 90);

    // 旧预览先清掉，几何回到真实的 40px；90 已不在抓取范围内，不该起
    // 拖拽，更不该把过期的 90px 当成基线写进文档。
    expect(editor.getHTML()).not.toContain('height');
  });

  it('ignores a mousedown that is nowhere near the row edge', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 5);
    mouse(document, 'mousemove', 200);
    mouse(document, 'mouseup', 200);

    expect(first.style.height).toBe('');
    expect(editor.getHTML()).not.toContain('height');
  });

  it.each([1, 2])('ignores a drag started with mouse button %i', (button) => {
    const [first] = rows();
    layout(first, 0, 40);

    // 右键菜单、中键粘贴都不是「调行高」的意图；不校验按键就会在零位移的
    // 一次右键里把当前行高写进文档，还占掉一步撤销。
    const down = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      clientY: 40,
      button
    });
    first.dispatchEvent(down);
    mouse(document, 'mousemove', 100);
    mouse(document, 'mouseup', 100);

    expect(down.defaultPrevented).toBe(false);
    expect(first.style.height).toBe('');
    expect(editor.getHTML()).not.toContain('height');
    expect(editor.can().undo()).toBe(false);
  });

  it('does not start a drag while the editor is read-only', () => {
    const [first] = rows();
    layout(first, 0, 40);
    editor.setEditable(false);

    mouse(first, 'mousemove', 40);
    mouse(first, 'mousedown', 40);
    mouse(document, 'mousemove', 100);
    mouse(document, 'mouseup', 100);

    expect(editor.view.dom.style.cursor).toBe('');
    expect(first.style.height).toBe('');
    expect(editor.getHTML()).not.toContain('height');
  });

  it('cancels an active drag when the editor becomes read-only', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousedown', 40);
    mouse(document, 'mousemove', 90);
    expect(first.style.height).toBe('90px');

    editor.setEditable(false);
    mouse(document, 'mousemove', 140);
    mouse(document, 'mouseup', 140);

    expect(first.style.height).toBe('');
    expect(editor.view.dom.classList.contains('ue-row-resizing')).toBe(false);
    expect(editor.getHTML()).not.toContain('height');
  });
});

describe('ResizableTableRow indicator', () => {
  it('marks every cell of the row under the pointer', () => {
    const [first] = rows();
    layout(first, 0, 40);

    mouse(first, 'mousemove', 41);

    expect(editor.view.dom.style.cursor).toBe('row-resize');
    expect(marked().map((cell) => cell.textContent)).toEqual(['甲', '乙']);
  });

  it('clears the mark when the pointer moves off the table', () => {
    const [first] = rows();
    layout(first, 0, 40);
    mouse(first, 'mousemove', 41);

    mouse(editor.view.dom.querySelector(':scope > p')!, 'mousemove', 41);

    expect(editor.view.dom.style.cursor).toBe('');
    expect(marked()).toHaveLength(0);
  });

  it('clears the mark when the pointer leaves the editor', () => {
    const [first] = rows();
    layout(first, 0, 40);
    mouse(first, 'mousemove', 41);

    mouse(editor.view.dom, 'mouseleave');

    expect(marked()).toHaveLength(0);
    // Already clear — leaving again must not dispatch a second time.
    expect(() => mouse(editor.view.dom, 'mouseleave')).not.toThrow();
    expect(marked()).toHaveLength(0);
  });

  it('keeps the mark on the same row when the document changes above it', () => {
    const [, second] = rows();
    layout(second, 40, 40);
    mouse(second, 'mousemove', 80);

    editor.commands.insertContentAt(0, '<p>插入的段落</p>');

    expect(marked().map((cell) => cell.textContent)).toEqual(['丙', '丁']);
  });

  it('drops the mark when the row it tracked is replaced by other content', () => {
    const [first] = rows();
    layout(first, 0, 40);
    mouse(first, 'mousemove', 41);

    editor.commands.setContent('<p>只剩文字</p>');

    expect(marked()).toHaveLength(0);
  });

  it('drops the mark when the document is emptied under it', () => {
    const [first] = rows();
    layout(first, 0, 40);
    mouse(first, 'mousemove', 41);

    editor.commands.clearContent();

    expect(marked()).toHaveLength(0);
  });

  it('keeps the dragged row marked as the pointer crosses another one', () => {
    const [first, second] = rows();
    layout(first, 0, 40);
    layout(second, 40, 40);

    mouse(first, 'mousemove', 41);
    mouse(first, 'mousedown', 41);
    // Mid-drag the pointer sweeps over the second row's edge; the mark must not
    // jump to it, or the indicator would abandon the row being resized.
    mouse(second, 'mousemove', 80);
    mouse(editor.view.dom, 'mouseleave');

    expect(marked().map((cell) => cell.textContent)).toEqual(['甲', '乙']);

    mouse(document, 'mouseup', 80);
  });
});

describe('ResizableTableRow edge cases', () => {
  it('ignores a table row that belongs to the page rather than the editor', () => {
    document.body.innerHTML = '';
    const table = document.createElement('table');
    table.innerHTML = '<tbody><tr><td></td></tr></tbody>';
    document.body.appendChild(table);

    const cell = table.querySelector('td')!;
    const element = document.createElement('div');
    cell.appendChild(element);
    const nested = new Editor({ element, content: '<p>文字</p>', extensions: createUltraKit() });
    editors.push(nested);

    // The editor is laid out inside someone else's table; its own paragraph must
    // not offer to resize their row.
    layout(table.querySelector('tr')!, 0, 40);
    mouse(nested.view.dom.querySelector('p')!, 'mousemove', 40);

    expect(nested.view.dom.style.cursor).toBe('');
  });

  it('offers no handle for a row that is not part of the document', () => {
    // A <tr> can be injected into the DOM without being in the document — a paste
    // artefact, an extension, a mid-flush browser fixup. It has no row to resize.
    const stray = document.createElement('tr');
    editor.view.dom.querySelector(':scope > p')!.appendChild(stray);

    mouse(stray, 'mousemove', 0);

    expect(editor.view.dom.style.cursor).toBe('');
    expect(marked()).toHaveLength(0);
  });

  it('survives a mouse event that targets a text node', () => {
    const text = editor.view.dom.querySelector('td p')!.firstChild!;

    // A Text has no `closest`; the handler must not assume every target is an element.
    expect(() => mouse(text, 'mousemove', 0)).not.toThrow();
    expect(editor.view.dom.style.cursor).toBe('');
  });
});
