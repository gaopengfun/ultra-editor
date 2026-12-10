import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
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
import { isSafeImageUrl } from '../utils/url';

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
  /** 承载这次上传的事务；只有它真正 apply 过，批次才允许被消费。 */
  transaction: Transaction;
  committed: boolean;
}

/**
 * 已从队列取出、等待微任务启动的批次。
 *
 * `pos` 是命令事务落地时的选区；之后同一 tick 里再 dispatch 的事务（例如
 * `clearContent`）会把自己的 mapping 追加进来，微任务据此把位置带到真正
 * 执行时的文档，而不是拿一个已经失效的旧坐标去插入。
 */
interface PendingUpload {
  files: File[];
  pos: number;
  mapping: Mapping;
}

interface PlaceholderMeta {
  add?: Array<{ id: symbol; pos: number; side: number }>;
  remove?: symbol[];
}

interface UploadPluginState {
  decorations: DecorationSet;
}

const uploadKey = /*#__PURE__*/ new PluginKey<UploadPluginState>('ueImageUpload');

/**
 * 每个编辑器实例的上传队列，存在插件闭包里而不是事务 meta 里。
 *
 * TrailingNode 会在同一次 dispatch 里追加一个事务（文档以标题等非段落节点结尾时），
 * 而命令链里的多个命令又共享同一个事务——队列放进 meta 会被后来的事务清掉或覆盖，
 * 导致上传根本不启动。`view.update` 也不保证一个 tick 只跑一次（setEditable /
 * setOptions 会连续触发），所以队列必须“读取即失效”，不能留在 state 里被重复消费。
 */
const uploadQueues = /*#__PURE__*/ new WeakMap<Editor, UploadRequest[]>();

/**
 * 同一个文档位置上的上传批次按照**发起顺序**串行 flush。
 *
 * 上传完成的先后由网络决定，但同一位置的多个批次必须按用户操作顺序落盘，
 * 否则后发起、先完成的批次会抢先占住共享的占位符位置，把先发起的挤到后面。
 * 链按位置分开（不同位置的批次互不影响），并在批次发起时就占位（而不是
 * 完成时），这样先发起的批次即使还没上传完，后发起的也只能排队等它。
 */
interface SlotChain {
  /**
   * 槽当前的占位符位置。占位符会随文档编辑漂移，而新批次是按“此刻的位置”
   * 入队的；只记发起时的坐标会让漂移后的两批各自开槽、绕过顺序保证。
   * 每次 view.update 都用 anchor 占位符的真实位置重新同步它。
   */
  pos: number;
  /** 最近一批的第一个占位符 id，用来在漂移后定位这个槽。 */
  anchor: symbol;
  /** 该位置最后一个待 flush 批次之后的 Promise。 */
  tail: Promise<void>;
  /** 该位置还有多少批次没有 flush 完；归零即可释放这一格。 */
  pending: number;
}

const uploadSlots = /*#__PURE__*/ new WeakMap<EditorView, SlotChain[]>();

/** 视图销毁时需要放行的批次闸门，避免残留的链永久挂起。 */
const viewGates = /*#__PURE__*/ new WeakMap<EditorView, Set<() => void>>();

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

/**
 * 图片是块节点，不能落进代码块（会把代码劈成两半）。光标在代码块里时插到
 * 代码块之后，与「代码块内粘贴 Markdown 保持字面文本」的语义对齐。
 */
function insertionPointFor(view: EditorView, pos: number): number {
  const size = view.state.doc.content.size;
  const at = Math.min(Math.max(pos, 0), size);
  const $pos = view.state.doc.resolve(at);
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === 'codeBlock') return $pos.after(depth);
  }
  return at;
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
export const ImageUpload = /*#__PURE__*/ Extension.create<ImageUploadOptions>({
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

          // 链式命令在方法调用时就执行，但只有 `run()` 才会 dispatch；构建后
          // 从未 run 的链会让批次悬在队列里。批次先标记为未提交，等承载 meta
          // 的事务真正到达 `apply` 才允许消费。
          uploadQueue(editor).push({ files: list, transaction: tr, committed: false });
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
    // 已消费、等待微任务启动的批次。命令事务本身在消费前就已 apply 过，
    // 所以这里只会在它之后的事务上追加 mapping——正是需要映射掉的那些。
    let pending: PendingUpload[] = [];

    return [
      new Plugin<UploadPluginState>({
        key: uploadKey,
        state: {
          init: () => ({ decorations: DecorationSet.empty }),
          apply(tr, current) {
            // 承载上传 meta 的事务真正落地：这条批次才有资格被 `view.update`
            // 消费。没走到这里说明那条链从未 run。
            if (tr.getMeta(uploadKey) === true) {
              queue.forEach((request) => {
                if (request.transaction === tr) request.committed = true;
              });
            }
            if (pending.length) {
              pending.forEach((request) => request.mapping.appendMapping(tr.mapping));
            }
            let next = current.decorations.map(tr.mapping, tr.doc);
            const meta = tr.getMeta(uploadKey) as PlaceholderMeta | true | undefined;
            if (meta && meta !== true) {
              // 先删后加：flush 会把同一位置的兄弟占位符移到插入内容之后，
              // 需要先移除映射出来的旧位置，再按新位置重新加回去。
              if (meta.remove) {
                meta.remove.forEach((id) => {
                  next = next.remove(next.find(undefined, undefined, (spec) => spec.id === id));
                });
              }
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
            }
            // 触发事务（meta 为 true）只负责唤醒 view.update，插件状态里不再存队列。
            return { decorations: next };
          }
        },
        view(view) {
          return {
            update(currentView) {
              // 先同步槽位置再消费队列：占位符随编辑漂移后，槽必须记着它
              // 现在在哪，新批次的 pos 才能匹配到同一条链（否则跨 tick 的两批
              // 会各自开槽，后发起的先完成就把先发起的挤到后面）。
              uploadSlots.get(currentView)?.forEach((slot) => {
                const moved = placeholderPos(currentView, slot.anchor);
                if (moved != null) slot.pos = moved;
              });
              if (!queue.length) return;
              // 读取即失效：同一 tick 里可能触发多次 view.update，不清空会重复上传。
              // 先清空再启动，即使某批文件的 onError 抛错，队列也不会残留。
              // 未提交的批次属于不会 dispatch 的链，直接丢弃，不能留到下一次事务
              // 再唤醒——那会把用户从没要求过的图片插进文档。
              const requests = queue.filter((request) => request.committed);
              queue.length = 0;
              if (!requests.length) return;
              // 这里读到的是整条链 run 完后的最终选区（链尾可能移动过选区），
              // 不会像命令执行时那样停留在链起点。
              const pos = currentView.state.selection.from;
              requests.forEach(({ files }) => {
                const request: PendingUpload = { files, pos, mapping: new Mapping() };
                pending.push(request);
                // 从微任务里启动：同步启动会在 ProseMirror 自己的 update 中再
                // dispatch 占位符事务。
                queueMicrotask(() => {
                  pending = pending.filter((item) => item !== request);
                  if (currentView.isDestroyed) return;
                  // 同一 tick 的后续事务可能把原位置整段删掉（NEW-10：
                  // uploadImages 后紧接 clearContent）。这时硬插会越界或落到
                  // 无关内容里，只能按失败上报，不能静默丢图。
                  const mapped = request.mapping.mapResult(pos);
                  if (mapped.deleted) {
                    reportUnplaceable(files, options);
                    return;
                  }
                  const at = Math.min(mapped.pos, currentView.state.doc.content.size);
                  startUploads(currentView, files, options, at);
                });
              });
            },
            destroy() {
              // 视图销毁后链不会再产生可见效果；放行所有闸门，避免残留 Promise
              // 永久挂在链上。
              viewGates.get(view)?.forEach((open) => open());
            }
          };
        },
        props: {
          decorations: (state) => uploadKey.getState(state)!.decorations,

          handlePaste(view, event) {
            if (!view.editable) return false;
            const clipboard = event.clipboardData;
            const files = imagesFromClipboard(clipboard?.items);
            if (!files.length) return false;
            // 剪贴板同时带富文本（从 Word / 网页复制「段落 + 图片」）时，源应用
            // 已经表达了完整内容；只取图片会把文字静默丢掉。交给默认粘贴。
            if (clipboard?.getData('text/html')) return false;
            event.preventDefault();
            // 与浏览器粘贴一致：图片替换选中的文字。代码块里的选区不删——
            // 图片最终会落到代码块之后，删字只会平白丢内容。
            const { from, to, $from } = view.state.selection;
            if (from !== to && $from.parent.type.name !== 'codeBlock') {
              view.dispatch(view.state.tr.deleteSelection());
            }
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

/**
 * 宿主回调是外部代码，抛错不能打断上传流程：筛选阶段会中断同批其余文件，
 * `reportUnplaceable` 会中断剩余文件的上报，微任务路径还会变成未捕获异常。
 */
function safeOnError(options: ImageUploadOptions, error: UploadError): void {
  try {
    options.onError?.(error);
  } catch {
    // 吞掉宿主错误，保住上传流程。
  }
}

/** 读取动态上限。getter 是宿主代码，晚绑定期间可能抛错，由调用方兜底。 */
function resolveMaxSize(options: ImageUploadOptions): number {
  return typeof options.maxSize === 'function' ? options.maxSize() : options.maxSize;
}

/** 过滤掉不支持或超限的文件，并逐个上报；上限由调用方解析好传入，避免 getter 求值两次。 */
function filterUploadFiles(
  files: File[],
  options: ImageUploadOptions,
  maxSize: number
): { accepted: File[]; max: string } {
  const max = formatSize(maxSize);
  const accepted = files.filter((file) => {
    if (!isAcceptedFile(file, options.accept)) {
      safeOnError(options, { code: 'unsupported', file, size: formatSize(file.size), max });
      return false;
    }
    if (file.size > maxSize) {
      safeOnError(options, { code: 'too-large', file, size: formatSize(file.size), max });
      return false;
    }
    return true;
  });
  return { accepted, max };
}

/**
 * 动态上限解析失败（getter 还未就绪或直接抛错）：不能把异常抛进 paste / drop
 * 的事件回调，也不能留下占位符。按文件类型逐个上报后放弃这一批。
 */
function reportUnresolved(files: File[], options: ImageUploadOptions): void {
  files.forEach((file) => {
    safeOnError(options, {
      code: isAcceptedFile(file, options.accept) ? 'failed' : 'unsupported',
      file,
      size: formatSize(file.size),
      max: ''
    });
  });
}

/** 位置已随同 tick 的后续事务消失：不硬插，按失败上报（NEW-10）。 */
function reportUnplaceable(files: File[], options: ImageUploadOptions): void {
  let maxSize: number;
  try {
    maxSize = resolveMaxSize(options);
  } catch {
    // 落盘前宿主撤回了 getter：同样不能抛到 flush 链上，否则同位置的后一批
    // 会永远等不到这一格。
    reportUnresolved(files, options);
    return;
  }
  const { accepted, max } = filterUploadFiles(files, options, maxSize);
  accepted.forEach((file) => {
    safeOnError(options, { code: 'failed', file, size: formatSize(file.size), max });
  });
}

function startUploads(
  view: EditorView,
  files: File[],
  options: ImageUploadOptions,
  pos: number
): void {
  let maxSize: number;
  let concurrency: number;
  try {
    // 必须在 dispatch 占位符之前解析：getter 抛错时文档里不能留下任何占位符。
    maxSize = resolveMaxSize(options);
    concurrency = resolveUploadConcurrency(options.concurrency);
  } catch {
    reportUnresolved(files, options);
    return;
  }
  const { accepted, max } = filterUploadFiles(files, options, maxSize);
  if (!accepted.length) return;

  // 所有入口（命令 / 粘贴 / 拖放）都在这里统一把代码块内的落点挪到块之后。
  const at = insertionPointFor(view, pos);

  const entries = accepted.map((file, index) => ({
    file,
    id: Symbol('ue-upload'),
    side: index + 1
  }));
  view.dispatch(
    view.state.tr.setMeta(uploadKey, {
      add: entries.map(({ id, side }) => ({ id, pos: at, side }))
    } satisfies PlaceholderMeta)
  );

  // 上传完成的先后取决于网络，但文档必须保持用户选择的顺序。结果按批次缓冲，
  // 等本批全部落定后再按文件顺序一起插入。逐个插入保证不了顺序：在段落边界，
  // ProseMirror 的 fitter 会相对于共享的占位符位置移动每张图片，第二个文件
  // 跑到第一个前面正是这样发生的。
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  let gates = viewGates.get(view);
  if (!gates) {
    gates = new Set();
    viewGates.set(view, gates);
  }
  gates.add(resolveReady);
  const batch: UploadBatch = {
    entries,
    results: new Map(),
    settle() {
      gates.delete(resolveReady);
      resolveReady();
    }
  };

  // 在批次发起时就占住该位置链上的一格：后发起的批次即使先上传完，也要等
  // 这一格放行后才能 flush，文档顺序因此与发起顺序一致（IMG-2）。
  const slots = uploadSlots.get(view) ?? [];
  uploadSlots.set(view, slots);
  const slot = slots.find((candidate) => candidate.pos === at) ?? {
    pos: at,
    anchor: entries[0].id,
    tail: Promise.resolve(),
    pending: 0
  };
  if (!slots.includes(slot)) slots.push(slot);
  // 最新一批的占位符作为锚点：它漂到哪，槽就跟着记到哪。
  slot.pos = at;
  slot.anchor = entries[0].id;
  slot.pending += 1;
  const run = slot.tail
    .then(() => ready)
    .then(() => {
      if (!view.isDestroyed) flushBatch(view, batch, options);
    });
  // 链上不能留下拒绝：一次 flush 抛错会让同一位置的后续批次永远等不到前面
  // 的 Promise。release 同时把用完的格子从表里删掉，避免长期存着 File。
  const release = () => {
    slot.pending -= 1;
    if (slot.pending === 0) slots.splice(slots.indexOf(slot), 1);
  };
  slot.tail = run.then(release, release);

  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const entry = entries[next++];
      await finishUpload(view, entry, batch, options, max);
    }
  };
  const workers = Math.min(concurrency, entries.length);
  void Promise.all(Array.from({ length: workers }, () => worker()));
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
  /** 本批结果全部落定，放行 flush 链上占住的那一格。 */
  settle: () => void;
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
    const result: unknown = await options.upload(file, file.name);
    // 宿主常写 `data?.url`：字段缺失时 resolve 的是 undefined，接口报错时可能是
    // 空串。两者都不是可插入的地址，统一按失败处理，否则会插出 `<img src="">`
    // 或把图片静默丢掉。
    url = typeof result === 'string' && result.trim() ? result : null;
  } catch {
    // Reported after the destroyed-view guard below.
  }

  // 上传回调返回的 URL 也是宿主代码产物，和粘贴进来的 HTML 一样不可信：
  // `javascript:` 或 `data:text/html` 的 src 会原样写进节点属性。按失败处理，
  // 占位符由 flush 统一清掉，不留下半个节点。
  if (url !== null && !isSafeImageUrl(url)) url = null;

  if (view.isDestroyed) return;
  if (url === null) {
    try {
      options.onError?.({ code: 'failed', file, size: formatSize(file.size), max });
    } catch {
      // 回调是宿主代码，抛错不能中断上传记账：否则 worker 退出、settle 永不执行，
      // 同位置的后一批会一直等这一格直到视图销毁。
    }
  }

  batch.results.set(id, url);
  // 最后一个结果落定才放行链；flush 是否执行由链上的发起顺序决定。
  if (batch.results.size === batch.entries.length) batch.settle();
}

/** 上传成功却已无处插入（占位符被删、编辑器转只读）：逐张按失败上报，避免静默丢图。 */
function reportLost(batch: UploadBatch, options: ImageUploadOptions): void {
  // 只上报真正拿到 URL 的文件：上传失败的那些已由 finishUpload 上报过一次。
  reportUnplaceable(
    batch.entries.filter((entry) => batch.results.get(entry.id) != null).map((entry) => entry.file),
    options
  );
}

/** 本批上传全部落定后，按文件顺序插入成功的那些。 */
function flushBatch(view: EditorView, batch: UploadBatch, options: ImageUploadOptions): void {
  const ids = batch.entries.map((entry) => entry.id);
  if (!view.editable) {
    // 上传在途时编辑器切了只读：dispatch 不受 editable 约束，照样会改只读文档。
    // 先清占位符再上报；即便宿主回调抛错，链上的 release 也会放行这一格。
    view.dispatch(view.state.tr.setMeta(uploadKey, { remove: ids } satisfies PlaceholderMeta));
    reportLost(batch, options);
    return;
  }
  // 所有占位符都从同一个位置开始；任意一个都能定位到那里。
  const found = ids.map((id) => placeholderPos(view, id)).find((pos) => pos != null) ?? null;
  // 占位符位置由 DecorationSet 映射得到，理论上总在文档内；再夹一次是为了
  // 即便装饰集与实际文档短暂错位，也不会拿越界位置去 replaceWith（NEW-10）。
  const at = found == null ? null : Math.min(found, view.state.doc.content.size);

  const nodes: ProseMirrorNode[] = [];
  batch.entries.forEach((entry) => {
    const url = batch.results.get(entry.id);
    if (url == null) return;
    nodes.push(view.state.schema.nodes.image.create({ src: url, alt: entry.file.name || null }));
  });

  if (!nodes.length) {
    // 所有上传都失败了，finishUpload 已逐张上报；这里只需清掉占位符。
    view.dispatch(view.state.tr.setMeta(uploadKey, { remove: ids } satisfies PlaceholderMeta));
    return;
  }

  if (at == null) {
    // 占位符被第三方事务整块吞掉（AI 流式生成 replaceWith 替换空块）。不退化到
    // 原位置硬插：那块位置已属于新内容，硬插会把图片塞进刚生成的段落里。
    reportLost(batch, options);
    return;
  }

  const siblings = uploadKey
    .getState(view.state)!
    .decorations.find(undefined, undefined, (spec) => !ids.includes(spec.id as symbol));

  const tr = view.state.tr.replaceWith(at, at, nodes);
  // 与插入点同一位置的兄弟占位符必须排到刚插入的内容之后。DecorationSet
  // 会把替换起点上的 widget 留在原地（assoc 越不过区间起点），同一位置
  // 的后一批就会插到前一批前面——正是 IMG-2 的错序。
  const inserted = new Set(nodes);
  let insertedEnd = tr.mapping.map(at, 1);
  tr.doc.descendants((node, pos) => {
    if (inserted.has(node)) insertedEnd = Math.max(insertedEnd, pos + node.nodeSize);
  });
  const displaced = siblings.filter((decoration) => decoration.from === at);
  const add = displaced.map((decoration) => ({
    id: decoration.spec.id as symbol,
    pos: insertedEnd,
    side: decoration.spec.side as number
  }));
  view.dispatch(
    tr.setMeta(uploadKey, {
      remove: [...ids, ...displaced.map((decoration) => decoration.spec.id as symbol)],
      add
    } satisfies PlaceholderMeta)
  );
}
