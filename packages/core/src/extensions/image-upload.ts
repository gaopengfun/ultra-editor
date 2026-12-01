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
  id: symbol;
  files: File[];
  pos: number;
}

interface PlaceholderMeta {
  add?: Array<{ id: symbol; pos: number; side: number }>;
  remove?: symbol[];
  /** Set by `uploadImages` on the transaction Tiptap is about to dispatch. */
  start?: UploadStart;
}

interface UploadPluginState {
  decorations: DecorationSet;
  pending?: UploadStart;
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

          // Mark the transaction instead of suppressing it: a chain must still
          // dispatch the edits its other commands made. The plugin starts the
          // uploads once Tiptap has applied this transaction, using the selection
          // it ends with (and the transaction's own final document).
          tr.setMeta(uploadKey, {
            start: { id: Symbol('ue-upload-start'), files: list, pos: tr.selection.from }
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
            // Any later transaction clears the request; the plugin has already
            // queued the uploads by then.
            return { decorations: next, pending: meta?.start };
          }
        },
        view() {
          return {
            update(currentView) {
              const pending = uploadKey.getState(currentView.state)?.pending;
              if (!pending) return;
              // Dispatch from a microtask: starting synchronously would dispatch a
              // placeholder transaction inside ProseMirror's own update.
              queueMicrotask(() => {
                if (currentView.isDestroyed) return;
                startUploads(currentView, pending.files, options, pending.pos);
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

  // Uploads finish in whatever order the network gives them, but the document
  // has to keep the order the user picked. Results are buffered per batch and
  // inserted together, in file order, once every upload has settled. Inserting
  // them one by one cannot guarantee that: at a paragraph edge ProseMirror's
  // fitter moves each image relative to the shared placeholder position, which
  // is exactly how the second file used to end up first.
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
  /** `null` marks a failed upload; a missing key means it is still in flight. */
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

/** Once every upload in the batch has settled, insert the successes in file order. */
function flushBatch(view: EditorView, batch: UploadBatch): void {
  if (batch.results.size < batch.entries.length) return;

  const ids = batch.entries.map((entry) => entry.id);
  // The placeholders all started at one position; any one of them locates it.
  const at = ids.map((id) => placeholderPos(view, id)).find((pos) => pos != null) ?? null;

  const nodes: ProseMirrorNode[] = [];
  batch.entries.forEach((entry) => {
    const url = batch.results.get(entry.id);
    if (url == null) return;
    nodes.push(view.state.schema.nodes.image.create({ src: url, alt: entry.file.name || null }));
  });

  if (at == null || !nodes.length) {
    // The document moved on (or every upload failed): just drop the placeholders.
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
