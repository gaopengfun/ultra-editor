import { TableRow } from '@tiptap/extension-table';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';

const MIN_ROW_HEIGHT = 24;
const GRAB_ZONE = 5;
/** 小于这个位移只算单击，不把自动行高固化成内联值。 */
const ROW_DRAG_THRESHOLD = 2;

interface RowResizeState {
  activeRow: number | null;
  /** 拖拽期间预览的行高。落下之前绝不写入文档。 */
  previewHeight: number | null;
}

interface RowResizeMeta {
  activeRow: number | null;
  previewHeight?: number | null;
}

const rowResizeKey = /*#__PURE__*/ new PluginKey<RowResizeState>('ueTableRowResizing');

type Drag = {
  row: HTMLTableRowElement;
  rowPos: number;
  /**
   * 拖拽开始时的行节点。
   *
   * 位置会随事务映射漂移；只校验「映射后的位置仍是 tableRow」挡不住「这一行被
   * 删掉、下一行顶上来」——高度会写到另一行。ProseMirror 的持久结构保证未受
   * 影响的节点保持同一引用，所以引用相等就是身份校验。
   */
  node: ProseMirrorNode;
  startY: number;
  startHeight: number;
} | null;

/** Is the pointer within grabbing distance of a row's bottom edge? */
function rowBorderAt(view: EditorView, event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  const row = target?.closest?.('tr') as HTMLTableRowElement | null;
  if (!row || !view.dom.contains(row)) return null;

  const rect = row.getBoundingClientRect();
  if (Math.abs(event.clientY - rect.bottom) > GRAB_ZONE) return null;

  let rowPos: number | null = null;
  try {
    const $pos = view.state.doc.resolve(view.posAtDOM(row, 0));
    for (let depth = $pos.depth; depth > 0; depth--) {
      if ($pos.node(depth).type.name === 'tableRow') {
        rowPos = $pos.before(depth);
        break;
      }
    }
    // `posAtDOM` only throws for DOM outside the editor, which the `view.dom.contains`
    // check above has already ruled out. Kept because it is the documented failure
    // mode, and a stray row is exactly what this function exists to survive.
  } catch {
    /* v8 ignore next */
    return null;
  }
  if (rowPos == null) return null;
  return { row, rowPos };
}

/**
 * Mark every cell of the active row so CSS can draw the indicator bar on the
 * cell's bottom edge. Anchoring to cells (not the row) means the bar tracks the
 * row height live during the drag — same trick ProseMirror's column handle uses.
 */
function rowDecorations(doc: ProseMirrorNode, state: RowResizeState): DecorationSet {
  const { activeRow, previewHeight } = state;
  if (activeRow == null) return DecorationSet.empty;
  const rowNode = doc.nodeAt(activeRow);
  if (!rowNode || rowNode.type.name !== 'tableRow') return DecorationSet.empty;

  const decorations: Decoration[] = [];
  // 通过 decoration 给行加样式，而不是直接写它的 DOM 节点，ProseMirror 的
  // MutationObserver 就不会把每个拖拽帧当成带外编辑并重建该行（此前这会让
  // `drag.row` 在第一次 mousemove 之后就脱离文档）。
  if (previewHeight != null) {
    decorations.push(
      Decoration.node(activeRow, activeRow + rowNode.nodeSize, {
        style: `height: ${previewHeight}px`
      })
    );
  }
  let offset = activeRow + 1;
  rowNode.forEach((cell) => {
    decorations.push(
      Decoration.node(offset, offset + cell.nodeSize, { class: 'ue-row-resize-target' })
    );
    offset += cell.nodeSize;
  });
  return DecorationSet.create(doc, decorations);
}

/** `getState` 的类型允许返回空；本插件的 `init()` 总会提供状态。 */
const rowState = (state: EditorState): RowResizeState =>
  rowResizeKey.getState(state) as RowResizeState;

function rowResizingPlugin() {
  let dragging: Drag = null;
  // Tracked so an editor destroyed mid-drag can take its document listeners with
  // it — otherwise they outlive the view and fire against a dead one.
  let endDrag: ((clearPreview?: boolean) => void) | null = null;

  return new Plugin<RowResizeState>({
    key: rowResizeKey,

    view(editorView) {
      return {
        update(view) {
          if (view.editable) return;
          endDrag?.();
          // 只悬停、未拖拽时 activeRow 也会置位；只读后必须清掉，
          // 否则指示条会一直留在只读编辑器上。
          if (rowState(view.state).activeRow != null) {
            view.dispatch(view.state.tr.setMeta(rowResizeKey, null));
          }
          view.dom.style.cursor = '';
          view.dom.classList.remove('ue-row-resizing');
        },
        destroy() {
          // 视图正在销毁，已经没有可以 dispatch 的目标了。
          endDrag?.(false);
          editorView.dom.style.cursor = '';
          editorView.dom.classList.remove('ue-row-resizing');
        }
      };
    },
    state: {
      init: () => ({ activeRow: null, previewHeight: null }),
      apply(tr, current) {
        const meta = tr.getMeta(rowResizeKey) as RowResizeMeta | null | undefined;
        if (meta === null) return { activeRow: null, previewHeight: null };
        if (meta !== undefined) {
          // 悬停更新不携带高度；它不能留下上一次的预览。
          return { activeRow: meta.activeRow, previewHeight: meta.previewHeight ?? null };
        }
        if (current.activeRow != null && tr.docChanged) {
          return { activeRow: tr.mapping.map(current.activeRow), previewHeight: null };
        }
        return current;
      }
    },
    props: {
      decorations(state) {
        return rowDecorations(state.doc, rowState(state));
      },
      handleDOMEvents: {
        mousemove(view, event) {
          if (!view.editable) {
            view.dom.style.cursor = '';
            return false;
          }
          if (dragging) return false;
          const info = rowBorderAt(view, event);
          view.dom.style.cursor = info ? 'row-resize' : '';
          const current = rowState(view.state).activeRow;
          const next = info ? info.rowPos : null;
          if (next !== current) {
            view.dispatch(view.state.tr.setMeta(rowResizeKey, { activeRow: next }));
          }
          return false;
        },

        mouseleave(view) {
          if (dragging) return false;
          if (rowState(view.state).activeRow != null) {
            view.dispatch(view.state.tr.setMeta(rowResizeKey, null));
          }
          return false;
        },

        mousedown(view, event) {
          if (!view.editable) return false;
          // 只有左键是「调行高」。右键菜单、中键粘贴都会触发 mousedown，零位移
          // 的一次右键若照常起拖，松手时会把当前行高写进文档并占掉一步撤销。
          if (event.button !== 0) return false;
          // 窗口外松开会让 mouseup 丢失，上一次拖拽的 document 监听仍然挂着。
          // `endDrag` 只有一个槽位，再起拖拽前必须先结束旧的，否则旧监听既无法
          // 被后续的只读切换清理，也不会在销毁时解绑。这里必须连预览一起清掉：
          // 它在 `rowBorderAt` 与 `startHeight` 读取之前执行，清掉后边缘判定和
          // 高度基线才取到真实几何，而不是 decoration 撑出来的假高度。
          if (dragging) endDrag?.();
          const info = rowBorderAt(view, event);
          if (!info) return false;
          const rowNode = view.state.doc.nodeAt(info.rowPos);
          /* v8 ignore next -- rowBorderAt 只返回文档里的 tableRow 位置 */
          if (!rowNode) return false;
          event.preventDefault();

          const drag: NonNullable<Drag> = {
            row: info.row,
            rowPos: info.rowPos,
            node: rowNode,
            startY: event.clientY,
            startHeight: info.row.getBoundingClientRect().height
          };
          dragging = drag;

          view.dom.classList.add('ue-row-resizing');
          if (rowState(view.state).activeRow !== info.rowPos) {
            view.dispatch(view.state.tr.setMeta(rowResizeKey, { activeRow: info.rowPos }));
          }

          const heightAt = (e: MouseEvent) =>
            Math.max(MIN_ROW_HEIGHT, Math.round(drag.startHeight + (e.clientY - drag.startY)));

          // 通过插件状态 + node decoration 做预览。直接写 `<tr>` 的样式会被
          // ProseMirror 自己的 MutationObserver 在帧绘制前撤销，整个拖拽因此
          // 没有任何反馈。
          const onMove = (e: MouseEvent) => {
            // 在窗口外松开时 document 收不到 mouseup，拖拽会一直挂着：回到页面
            // 只移动鼠标就继续改行高。buttons 为 0 说明按键已经松开，就地收尾。
            if (e.buttons === 0) {
              endDrag?.();
              return;
            }
            /* v8 ignore next -- mousedown 会先于任何 move 事件设置 activeRow */
            const rowPos = rowState(view.state).activeRow ?? drag.rowPos;
            // 被拖的行在拖拽期间被删除/替换：映射后的位置可能落在别的行上，
            // 预览和提交都不能继续。
            if (view.state.doc.nodeAt(rowPos) !== drag.node) {
              endDrag?.();
              return;
            }
            view.dispatch(
              view.state.tr.setMeta(rowResizeKey, {
                activeRow: rowPos,
                previewHeight: heightAt(e)
              })
            );
          };

          // 窗口失焦同样会吞掉 mouseup（切到别的应用、弹系统对话框）。
          const onBlur = () => endDrag?.();

          const detach = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            window.removeEventListener('blur', onBlur);
            dragging = null;
            endDrag = null;
          };

          const cancel = (clearPreview = true) => {
            const hadActiveRow = rowState(view.state).activeRow != null;
            detach();
            view.dom.style.cursor = '';
            view.dom.classList.remove('ue-row-resizing');
            if (clearPreview && hadActiveRow) {
              view.dispatch(view.state.tr.setMeta(rowResizeKey, null));
            }
          };

          const onUp = (e: MouseEvent) => {
            detach();

            const moved = Math.abs(e.clientY - drag.startY) >= ROW_DRAG_THRESHOLD;
            view.dom.style.cursor = '';
            view.dom.classList.remove('ue-row-resizing');

            // 拖拽期间编辑器可能已被切成只读。正常路径下插件的 update 会先
            // 结束拖拽并解绑监听，走不到这里；这是对残留监听的最后一道防线：
            // 只清理指示器，绝不把高度写进只读文档。
            /* v8 ignore if -- 只读切换时 view.update 已经 endDrag，正常不可达 */
            if (!view.editable) {
              if (rowState(view.state).activeRow != null) {
                view.dispatch(view.state.tr.setMeta(rowResizeKey, null));
              }
              return;
            }

            // Prefer the plugin's mapped position — the doc may have changed under
            // us mid-drag, which would leave the captured position pointing at the
            // wrong row (or at nothing).
            /* v8 ignore next -- 只有外部重置插件状态才会清空标记；正常拖拽到 mouseup 时必定还在 */
            const rowPos = rowState(view.state).activeRow ?? drag.rowPos;
            let tr = view.state.tr.setMeta(rowResizeKey, null);
            // 没有真正拖动就别写文档：单击会把自动行高固化成内联值，还白得一步
            // 撤销。只 dispatching 预览清除即可。
            if (moved) {
              const node = view.state.doc.nodeAt(rowPos);
              // 身份必须还是拖拽时的那一行：否则说明它已被删除，高度会写到
              // 顶替上来的下一行。
              if (node && node.type.name === 'tableRow' && node === drag.node) {
                tr = tr.setNodeMarkup(rowPos, undefined, { ...node.attrs, height: heightAt(e) });
              }
            }
            view.dispatch(tr);
          };

          endDrag = cancel;
          document.addEventListener('mousemove', onMove);
          document.addEventListener('mouseup', onUp);
          window.addEventListener('blur', onBlur);
          return true;
        }
      }
    }
  });
}

/** Table rows with a draggable bottom edge; the height persists as an inline style. */
export const ResizableTableRow = /*#__PURE__*/ TableRow.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      height: {
        default: null as number | null,
        parseHTML: (el: HTMLElement) => {
          // 只认像素。parseInt('2em') 是 2，会把 2em / 50% / 1.5rem 静默当成
          // 2px / 50px / 1px 写回文档，行高被无声改写；其它单位一律不写 height。
          const match = /^\d+(\.\d+)?px$/.exec(el.style.height.trim());
          return match ? parseFloat(match[0]) : null;
        },
        renderHTML: (attributes: Record<string, unknown>) => {
          const height = attributes.height as number | null;
          return height ? { style: `height: ${height}px` } : {};
        }
      }
    };
  },

  addProseMirrorPlugins() {
    return [rowResizingPlugin()];
  }
});
