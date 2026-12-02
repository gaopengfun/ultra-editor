import { Extension, type Editor } from '@tiptap/core';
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

interface UploadRequest {
  files: File[];
}

interface PlaceholderMeta {
  add?: Array<{ id: symbol; pos: number; side: number }>;
  remove?: symbol[];
}

interface UploadPluginState {
  decorations: DecorationSet;
}

const uploadKey = new PluginKey<UploadPluginState>('ueImageUpload');

/**
 * 每个编辑器实例的上传队列，存在插件闭包里而不是事务 meta 里。
 *
 * TrailingNode 会在同一次 dispatch 里追加一个事务（文档以标题等非段落节点结尾时），
 * 而命令链里的多个命令又共享同一个事务——队列放进 meta 会被后来的事务清掉或覆盖，
 * 导致上传根本不启动。`view.update` 也不保证一个 tick 只跑一次（setEditable /
 * setOptions 会连续触发），所以队列必须“读取即失效”，不能留在 state 里被重复消费。
 */
const uploadQueues = new WeakMap<Editor, UploadRequest[]>();

function uploadQueue(editor: Editor): UploadRequest[] {
  let queue = uploadQueues.get(editor);
  if (!queue) {
    queue = [];
    uploadQueues.set(editor, queue);
  }
  return queue;
}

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

          uploadQueue(editor).push({ files: list });
          // 只在事务上留一个唤醒标记：队列在插件闭包里，链上的后续命令和
          // TrailingNode 的追加事务都不会把它覆盖或清空。不能在这里另
          // dispatch 事务——那会让 CommandManager 随后应用的 tr 与已变换的
          // state 不匹配（TrailingNode 追加段落时直接抛 RangeError）。
          tr.setMeta(uploadKey, true);
          return true;
        }
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    const queue = uploadQueue(this.editor);

    return [
      new Plugin<UploadPluginState>({
        key: uploadKey,
        state: {
          init: () => ({ decorations: DecorationSet.empty }),
          apply(tr, current) {
            let next = current.decorations.map(tr.mapping, tr.doc);
            const meta = tr.getMeta(uploadKey) as PlaceholderMeta | true | undefined;
            if (meta && meta !== true) {
              if (meta.add && isBrowser()) {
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
              if (meta.remove) {
                meta.remove.forEach((id) => {
                  next = next.remove(next.find(undefined, undefined, (spec) => spec.id === id));
                });
              }
            }
            // 触发事务（meta 为 true）只负责唤醒 view.update，插件状态里不再存队列。
            return { decorations: next };
          }
        },
        view() {
          return {
            update(currentView) {
              if (!queue.length) return;
              // 读取即失效：同一 tick 里可能触发多次 view.update，不清空会重复上传。
              // 先清空再启动，即使某批文件的 onError 抛错，队列也不会残留。
              const requests = queue.splice(0);
              requests.forEach(({ files }) => {
                // 从微任务里启动：同步启动会在 ProseMirror 自己的 update 中再
                // dispatch 占位符事务。位置也在这里取——命令可能在链中间执行，
                // 链尾还可能移动选区，必须等整条链落地后再读。
                queueMicrotask(() => {
                  if (currentView.isDestroyed) return;
                  startUploads(currentView, files, options, currentView.state.selection.from);
                });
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
