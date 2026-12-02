import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';
import {
  DEFAULT_MAX_IMAGE_SIZE,
  DEFAULT_UPLOAD_CONCURRENCY,
  dataUrlUpload,
  formatSize,
  isAcceptedFile,
  resolveUploadConcurrency,
  type OptionSource,
  type UploadHandler
} from '../upload';
import { isBrowser } from '../utils/env';

export type UploadErrorCode = 'too-large' | 'unsupported' | 'failed';

export interface UploadError {
  code: UploadErrorCode;
  file: File | Blob;
  /** Human-readable size / limit, pre-formatted for the message. */
  size: string;
  max: string;
}

export interface ImageUploadOptions {
  upload: UploadHandler;
  maxSize: OptionSource<number>;
  concurrency: OptionSource<number>;
  accept: string[];
  onError?: (error: UploadError) => void;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    imageUpload: {
      /** Upload files and insert them as images at the current selection. */
      uploadImages: (files: File[] | FileList) => ReturnType;
    };
  }
}

interface UploadStart {
  files: File[];
}

interface PlaceholderMeta {
  add?: Array<{ id: symbol; pos: number; side: number }>;
  remove?: symbol[];
  /**
   * 由 `uploadImages` 写在 Tiptap 即将 dispatch 的事务上。用数组而不是单个
   * 请求：一条 chain 可以调用命令多次，它们共享同一个事务，后一次不能覆盖前一次。
   */
  starts?: UploadStart[];
}

interface UploadPluginState {
  decorations: DecorationSet;
  pending?: UploadStart[];
}

const uploadKey = new PluginKey<UploadPluginState>('ueImageUpload');

function placeholderWidget(): HTMLElement {
  const element = document.createElement('span');
  element.className = 'ue-upload-placeholder';
  element.setAttribute('contenteditable', 'false');
  return element;
}

/** Where a given placeholder currently sits, or null if it's been removed. */
function placeholderPos(view: EditorView, id: symbol): number | null {
  const found = uploadKey
    .getState(view.state)!
    .decorations.find(undefined, undefined, (spec) => spec.id === id);
  return found.length ? found[0].from : null;
}

const isImage = (file: File) => file.type.startsWith('image/');

function imagesFromClipboard(items: DataTransferItemList | undefined): File[] {
  if (!items) return [];
  return Array.from(items)
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => !!file && isImage(file));
}

function imagesFromFileList(list: FileList | undefined): File[] {
  if (!list) return [];
  return Array.from(list).filter(isImage);
}

/**
 * Paste and drag-drop image upload with an inline placeholder.
 *
 * The placeholder is a decoration, not a node, so an upload that fails or gets
 * abandoned leaves no debris in the document and never enters the undo history.
 */
export const ImageUpload = Extension.create<ImageUploadOptions>({
  name: 'imageUpload',

  addOptions() {
    return {
      upload: dataUrlUpload,
      maxSize: DEFAULT_MAX_IMAGE_SIZE,
      concurrency: DEFAULT_UPLOAD_CONCURRENCY,
      accept: ['image/'],
      onError: undefined
    };
  },

  addCommands() {
    return {
      uploadImages:
        (files) =>
        ({ editor, tr, dispatch }) => {
          const list = Array.from(files as File[]);
          if (!list.length) return false;
          if (!editor.isEditable) return false;
          // `dispatch` is undefined during a `can()` probe. Uploading there would
          // fire real network requests just to answer "is this possible?".
          if (!dispatch) return true;

          // 标记事务而不是吞掉它：chain 里其他命令的编辑仍要 dispatch。
          // 插件在 Tiptap 应用该事务后启动上传；同一事务可能已排队过其他批次。
          const queued = (tr.getMeta(uploadKey) as PlaceholderMeta | undefined)?.starts ?? [];
          tr.setMeta(uploadKey, {
            starts: [...queued, { files: list }]
          } satisfies PlaceholderMeta);
          return true;
        }
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;

    return [
      new Plugin<UploadPluginState>({
        key: uploadKey,
        state: {
          init: () => ({ decorations: DecorationSet.empty }),
          apply(tr, current) {
            let next = current.decorations.map(tr.mapping, tr.doc);
            const meta = tr.getMeta(uploadKey) as PlaceholderMeta | undefined;
            if (meta?.add && isBrowser()) {
              const missing = meta.add.filter(
                ({ id }) => !next.find(undefined, undefined, (spec) => spec.id === id).length
              );
              next = next.add(
                tr.doc,
                missing.map(({ id, pos, side }) =>
                  Decoration.widget(pos, placeholderWidget(), { id, side })
                )
              );
            }
            if (meta?.remove) {
              meta.remove.forEach((id) => {
                next = next.remove(next.find(undefined, undefined, (spec) => spec.id === id));
              });
            }
            // 后续事务会清空请求；此时插件已经把上传排进微任务了。
            return { decorations: next, pending: meta?.starts };
          }
        },
        view() {
          return {
            update(currentView) {
              const pending = uploadKey.getState(currentView.state)?.pending;
              if (!pending?.length) return;
              // 位置取事务应用后的选区：命令可能在链中间调用，链尾还可能移动选区。
              const pos = currentView.state.selection.from;
              // 从微任务里 dispatch：同步启动会在 ProseMirror 自己的 update 中
              // 再 dispatch 占位符事务。
              queueMicrotask(() => {
                if (currentView.isDestroyed) return;
                pending.forEach(({ files }) => startUploads(currentView, files, options, pos));
              });
            }
          };
        },
        props: {
          decorations: (state) => uploadKey.getState(state)!.decorations,

          handlePaste(view, event) {
            if (!view.editable) return false;
            const files = imagesFromClipboard(event.clipboardData?.items);
            if (!files.length) return false;
            event.preventDefault();
            startUploads(view, files, options, view.state.selection.from);
            return true;
          },

          handleDrop(view, event) {
            if (!view.editable) return false;
            const dragEvent = event as DragEvent;
            const files = imagesFromFileList(dragEvent.dataTransfer?.files);
            if (!files.length) return false;
            event.preventDefault();
            const coords = view.posAtCoords({
              left: dragEvent.clientX,
              top: dragEvent.clientY
            });
            const pos = coords?.pos ?? view.state.selection.from;
            startUploads(view, files, options, pos);
            return true;
          }
        }
      })
    ];
  }
});

function startUploads(
  view: EditorView,
  files: File[],
  options: ImageUploadOptions,
  pos: number
): void {
  const maxSize = typeof options.maxSize === 'function' ? options.maxSize() : options.maxSize;
  const max = formatSize(maxSize);
  const accepted = files.filter((file) => {
    if (!isAcceptedFile(file, options.accept)) {
      options.onError?.({ code: 'unsupported', file, size: formatSize(file.size), max });
      return false;
    }
    if (file.size > maxSize) {
      options.onError?.({ code: 'too-large', file, size: formatSize(file.size), max });
      return false;
    }
    return true;
  });
  if (!accepted.length) return;

  const entries = accepted.map((file, index) => ({
    file,
    id: Symbol('ue-upload'),
    side: index + 1
  }));
  view.dispatch(
    view.state.tr.setMeta(uploadKey, {
      add: entries.map(({ id, side }) => ({ id, pos, side }))
    } satisfies PlaceholderMeta)
  );

  // 上传完成的先后取决于网络，但文档必须保持用户选择的顺序。结果按批次缓冲，
  // 等本批全部落定后再按文件顺序一起插入。逐个插入保证不了顺序：在段落边界，
  // ProseMirror 的 fitter 会相对于共享的占位符位置移动每张图片，第二个文件
  // 跑到第一个前面正是这样发生的。
  const batch: UploadBatch = { entries, results: new Map() };
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const entry = entries[next++];
      await finishUpload(view, entry, batch, options, max);
    }
  };
  const concurrency = Math.min(resolveUploadConcurrency(options.concurrency), entries.length);
  void Promise.all(Array.from({ length: concurrency }, () => worker()));
}

interface UploadEntry {
  file: File;
  id: symbol;
  side: number;
}

interface UploadBatch {
  entries: UploadEntry[];
  /** `null` 表示上传失败；键不存在表示还在进行中。 */
  results: Map<symbol, string | null>;
}

async function finishUpload(
  view: EditorView,
  entry: UploadEntry,
  batch: UploadBatch,
  options: ImageUploadOptions,
  max: string
): Promise<void> {
  const { file, id } = entry;
  let url: string | null = null;
  try {
    url = await options.upload(file, file.name);
  } catch {
    // Reported after the destroyed-view guard below.
  }

  if (view.isDestroyed) return;
  if (url === null) {
    options.onError?.({ code: 'failed', file, size: formatSize(file.size), max });
  }

  batch.results.set(id, url);
  flushBatch(view, batch);
}

/** 本批上传全部落定后，按文件顺序插入成功的那些。 */
function flushBatch(view: EditorView, batch: UploadBatch): void {
  if (batch.results.size < batch.entries.length) return;

  const ids = batch.entries.map((entry) => entry.id);
  // 所有占位符都从同一个位置开始；任意一个都能定位到那里。
  const at = ids.map((id) => placeholderPos(view, id)).find((pos) => pos != null) ?? null;

  const nodes: ProseMirrorNode[] = [];
  batch.entries.forEach((entry) => {
    const url = batch.results.get(entry.id);
    if (url == null) return;
    nodes.push(view.state.schema.nodes.image.create({ src: url, alt: entry.file.name || null }));
  });

  if (at == null || !nodes.length) {
    // 文档已经改变（或所有上传都失败了）：直接丢掉占位符。
    view.dispatch(view.state.tr.setMeta(uploadKey, { remove: ids } satisfies PlaceholderMeta));
    return;
  }

  const siblings = uploadKey
    .getState(view.state)!
    .decorations.find(undefined, undefined, (spec) => !ids.includes(spec.id as symbol));
  const tr = view.state.tr.replaceWith(at, at, nodes);
  const add = siblings.map((decoration) => ({
    id: decoration.spec.id as symbol,
    pos: tr.mapping.map(decoration.from, 1),
    side: decoration.spec.side as number
  }));
  view.dispatch(tr.setMeta(uploadKey, { remove: ids, add } satisfies PlaceholderMeta));
}
