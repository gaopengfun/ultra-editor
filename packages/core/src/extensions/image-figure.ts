import { Image } from '@tiptap/extension-image';
import { mergeAttributes, ResizableNodeView } from '@tiptap/core';
import type { Editor, ResizableNodeViewDirection } from '@tiptap/core';
import { isSafeImageUrl } from '../utils/url';
import { isBrowser } from '../utils/env';

/**
 * 每个编辑器只挂一个 `update` 监听，节点视图把自己的同步函数登记进来。
 *
 * 之前每张图片各挂一个 `editor.on('update')`：30 张图就是 30 个回调，图片再多
 * 每次按键都要逐个写 8 个手柄的 `hidden`。集中成一个监听后，开销与图片数
 * 解耦（遍历仍在集合里的节点视图）。
 */
const editableSyncs = new WeakMap<Editor, Set<() => void>>();

function onEditorUpdate(editor: Editor, sync: () => void): () => void {
  let syncs = editableSyncs.get(editor);
  if (!syncs) {
    syncs = new Set();
    editableSyncs.set(editor, syncs);
    editor.on('update', () => syncs!.forEach((fn) => fn()));
  }
  syncs.add(sync);
  return () => syncs!.delete(sync);
}

export type ImageAlign = 'left' | 'center' | 'right';

export interface ImageResizeConfig {
  enabled: boolean;
  directions?: ResizableNodeViewDirection[];
  minWidth?: number;
  minHeight?: number;
  alwaysPreserveAspectRatio?: boolean;
}

const JUSTIFY: Record<string, string> = {
  left: 'flex-start',
  center: 'center',
  right: 'flex-end'
};

/**
 * 让编辑态的 node view 与 `content.css` 的对齐方式保持一致。
 *
 * 发布后的页面会让左右对齐的 figure 浮动，正文因此能绕排；若编辑态只做块级
 * 布局，作者看到的排版就会和马上要发布的页面不一样。居中和未知取值仍保持块级。
 */
function alignContainer(container: HTMLElement, align: string | null): void {
  container.style.justifyContent = align ? (JUSTIFY[align] ?? 'flex-start') : '';
  const floated = align === 'left' || align === 'right';
  container.style.cssFloat = floated ? align : '';
  container.style.margin =
    align === 'left' ? '0 1em 0.6em 0' : align === 'right' ? '0 0 0.6em 1em' : '';
}

/**
 * Image with alignment, caption and 8-anchor drag resizing.
 *
 * Alignment and caption are not plain attributes: they are folded into a
 * `<figure>` / `data-align` on render and parsed back out, so the serialised
 * HTML stays semantic instead of carrying editor-only bookkeeping.
 */
export const ImageFigure = /*#__PURE__*/ Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      align: {
        default: null,
        renderHTML: () => ({}),
        parseHTML: (el: HTMLElement) => el.getAttribute('data-align') || null
      },
      caption: {
        default: null,
        renderHTML: () => ({}),
        parseHTML: () => null
      }
    };
  },

  renderHTML({ node, HTMLAttributes }) {
    const align = node.attrs.align as string | null;
    const caption = node.attrs.caption as string | null;
    const imgAttrs = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes);

    // Last line of defence: a `javascript:` src must never reach the output HTML,
    // no matter how it got into the document (paste, setContent, programmatic).
    const src = imgAttrs.src;
    if (typeof src === 'string' && !isSafeImageUrl(src)) {
      delete imgAttrs.src;
    }

    if (caption) {
      const figureAttrs: Record<string, string> = { class: 'ue-figure' };
      if (align) figureAttrs['data-align'] = align;
      return ['figure', figureAttrs, ['img', imgAttrs], ['figcaption', {}, caption]];
    }
    if (align) {
      return ['img', mergeAttributes(imgAttrs, { 'data-align': align })];
    }
    return ['img', imgAttrs];
  },

  parseHTML() {
    return [
      {
        tag: 'figure.ue-figure, figure.tiptap-figure',
        priority: 60,
        getAttrs: (el) => {
          const figure = el as HTMLElement;
          const img = figure.querySelector('img');
          if (!img) return false;
          const src = img.getAttribute('src');
          if (src && !isSafeImageUrl(src)) return false;
          const figcaption = figure.querySelector('figcaption');
          return {
            src,
            alt: img.getAttribute('alt'),
            title: img.getAttribute('title'),
            width: img.getAttribute('width'),
            height: img.getAttribute('height'),
            align: figure.getAttribute('data-align'),
            caption: figcaption?.textContent || null
          };
        }
      },
      {
        tag: this.options.allowBase64 ? 'img[src]' : 'img[src]:not([src^="data:"])',
        getAttrs: (el) => {
          const src = (el as HTMLElement).getAttribute('src');
          return src && !isSafeImageUrl(src) ? false : null;
        }
      }
    ];
  },

  addNodeView() {
    const resize = this.options.resize;
    if (!resize || !resize.enabled || !isBrowser()) return null;

    const { directions, minWidth, minHeight, alwaysPreserveAspectRatio } = resize;
    const editor = this.editor;
    const extensionName = this.name;
    const optionHTMLAttributes = this.options.HTMLAttributes;

    return ({ node, getPos, HTMLAttributes }) => {
      let liveNode = node;
      const el = document.createElement('img');
      el.draggable = false;

      // The node view replaces renderHTML on the editing surface, so the <figcaption>
      // that renderHTML emits never appears while writing. Without this, adding a
      // caption looks like it did nothing — the text only shows up after save.
      const caption = document.createElement('figcaption');
      caption.className = 'ue-figcaption';
      caption.contentEditable = 'false';

      const syncCaption = (value: string | null) => {
        caption.textContent = value ?? '';
        caption.style.display = value ? '' : 'none';
      };
      const syncAttribute = (name: 'alt' | 'title', value: unknown) => {
        if (value == null) el.removeAttribute(name);
        else el.setAttribute(name, String(value));
      };
      const merged = mergeAttributes(optionHTMLAttributes, HTMLAttributes);
      Object.entries(merged).forEach(([key, value]) => {
        if (value == null) return;
        if (key === 'width' || key === 'height' || key === 'align' || key === 'caption') return;
        if (key === 'src') return;
        el.setAttribute(key, value as string);
      });
      if (typeof merged.src === 'string' && isSafeImageUrl(merged.src)) el.src = merged.src;

      // Tiptap 3.27 subscribes and unsubscribes with two different bound
      // functions. Keep its subscription off the real editor and own one stable
      // listener below until upstream can remove the workaround.
      const resizeEditor = {
        on: () => resizeEditor,
        off: () => resizeEditor
      } as unknown as Editor;

      const nodeView = new ResizableNodeView({
        element: el,
        editor: resizeEditor,
        node,
        getPos,
        onResize: (width: number, height: number) => {
          el.style.width = `${width}px`;
          el.style.height = `${height}px`;
        },
        onCommit: (width: number, height: number) => {
          if (!editor.isEditable) return;
          const pos = getPos();
          if (pos === undefined) return;
          editor
            .chain()
            .setNodeSelection(pos)
            .updateAttributes(extensionName, { width, height })
            .run();
        },
        onUpdate: (updatedNode) => {
          if (updatedNode.type !== node.type) return false;
          liveNode = updatedNode;
          const container = nodeView.dom as HTMLElement;
          alignContainer(container, updatedNode.attrs.align as string | null);
          const nextSrc = updatedNode.attrs.src;
          if (
            typeof nextSrc === 'string' &&
            isSafeImageUrl(nextSrc) &&
            el.getAttribute('src') !== nextSrc
          ) {
            el.src = nextSrc;
          }
          el.style.width = updatedNode.attrs.width ? `${updatedNode.attrs.width}px` : '';
          el.style.height = updatedNode.attrs.height ? `${updatedNode.attrs.height}px` : '';
          // alt / title 是宿主可以直接改的属性（例如设置说明文字时一起写 alt）；
          // 不同步的话，编辑态会一直显示旧值，直到重新解析文档才更新。
          syncAttribute('alt', updatedNode.attrs.alt);
          syncAttribute('title', updatedNode.attrs.title);
          syncCaption(updatedNode.attrs.caption as string | null);
          return true;
        },
        options: {
          directions,
          // 只传配置过的维度：`width/height: undefined` 会覆盖库自己的默认值 8，
          // 非等比缩放时 `Math.max(undefined, 尺寸)` 得到 NaN，拖拽静默失效。
          min: {
            ...(minWidth != null ? { width: minWidth } : {}),
            ...(minHeight != null ? { height: minHeight } : {})
          },
          preserveAspectRatio: alwaysPreserveAspectRatio === true
        }
      });

      const container = nodeView.dom as HTMLElement;
      const internals = nodeView as unknown as {
        handleMouseUp: () => void;
        handleTouchMove: (event: TouchEvent) => void;
      };
      const handles = Array.from(container.querySelectorAll<HTMLElement>('[data-resize-handle]'));

      const stopTouchResize = () => {
        internals.handleMouseUp();
        document.removeEventListener('touchmove', internals.handleTouchMove);
        document.removeEventListener('touchend', stopTouchResize);
        document.removeEventListener('touchcancel', stopTouchResize);
      };
      // 只在一次触摸拖拽期间挂 document 级监听；空闲时不占全局监听。
      const startTouchResize = () => {
        document.addEventListener('touchend', stopTouchResize);
        document.addEventListener('touchcancel', stopTouchResize);
      };
      const syncEditable = () => {
        handles.forEach((handle) => {
          handle.hidden = !editor.isEditable;
        });
        if (editor.isEditable || container.dataset.resizeState !== 'true') return;
        stopTouchResize();
        el.style.width = liveNode.attrs.width ? `${liveNode.attrs.width}px` : '';
        el.style.height = liveNode.attrs.height ? `${liveNode.attrs.height}px` : '';
      };

      const unregisterSync = onEditorUpdate(editor, syncEditable);
      // capture：库的 handleResizeStart 会 stopPropagation，冒泡阶段收不到。
      container.addEventListener('touchstart', startTouchResize, {
        passive: true,
        capture: true
      });
      syncEditable();

      const destroy = nodeView.destroy.bind(nodeView);
      nodeView.destroy = () => {
        unregisterSync();
        container.removeEventListener('touchstart', startTouchResize, { capture: true });
        document.removeEventListener('touchend', stopTouchResize);
        document.removeEventListener('touchcancel', stopTouchResize);
        document.removeEventListener('touchmove', internals.handleTouchMove);
        destroy();
      };

      alignContainer(container, node.attrs.align as string | null);

      // The resize wrapper lays its children out in a row; letting it wrap and
      // giving the caption a full-width basis drops it onto its own line under
      // the image, where a caption belongs.
      container.style.flexWrap = 'wrap';
      container.appendChild(caption);
      syncCaption(node.attrs.caption as string | null);

      // Hide until decoded so a half-loaded image doesn't flash at the wrong size.
      container.style.visibility = 'hidden';
      container.style.pointerEvents = 'none';
      const reveal = () => {
        container.style.visibility = '';
        container.style.pointerEvents = '';
      };
      el.onload = reveal;
      el.onerror = reveal;
      if (el.complete) reveal();

      return nodeView;
    };
  }
});

/** Default resize configuration — all eight anchors, aspect ratio locked. */
export const DEFAULT_IMAGE_RESIZE: ImageResizeConfig = {
  enabled: true,
  directions: [
    'left',
    'right',
    'top',
    'bottom',
    'top-left',
    'top-right',
    'bottom-left',
    'bottom-right'
  ],
  minWidth: 60,
  alwaysPreserveAspectRatio: true
};
