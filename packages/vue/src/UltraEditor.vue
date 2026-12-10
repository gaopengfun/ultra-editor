<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  toRef,
  watch
} from 'vue';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import type { EditorView } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import {
  createLowlight,
  createTranslator,
  createLeanUltraKit,
  DEFAULT_SLASH_ITEMS,
  dismissSlash,
  docToMarkdown,
  isAIStreamTransaction,
  isSafeImageUrl,
  isSafeLinkUrl,
  loadCommonLanguages,
  markdownToHTML,
  refreshCodeHighlighting,
  resolveUploadOptions,
  rotateImage,
  ULTRA_EDITOR_OPTIONS_META,
  type AITask,
  type ImageAlign,
  type SlashGroup,
  type SlashItem,
  type UploadError
} from '@ultra-editor/core/lean';
import type { SuggestionProps, SuggestionKeyDownProps } from '@tiptap/suggestion';

import UeToolbar from './components/UeToolbar.vue';
import UeImageMenu from './components/UeImageMenu.vue';
import UeTableMenu from './components/UeTableMenu.vue';
import UePrompt from './components/UePrompt.vue';
import UeToasts from './components/UeToasts.vue';
import UeSlashMenu from './components/UeSlashMenu.vue';
import UeBubbleMenu from './components/UeBubbleMenu.vue';
import UeAiPanel from './components/UeAiPanel.vue';

import { usePrompt } from './composables/usePrompt';
import { useToasts } from './composables/useToasts';
import { useAi } from './composables/useAi';
import type { TableAction, UltraEditorProps } from './types';

const loadCropper = () => import('./components/UeCropper.vue');
const UeCropper = defineAsyncComponent(() =>
  loadCropper().then(({ default: component }) => component)
);

const props = withDefaults(defineProps<UltraEditorProps>(), {
  modelValue: '',
  editable: true,
  autofocus: false,
  locale: 'zh-CN',
  toolbar: true,
  statusbar: true,
  // Declared `boolean` props Vue casts to `false` when absent, so every one of
  // them needs its default spelled out here or "not passed" reads as "off".
  markdown: true,
  debounce: 0
});

const emit = defineEmits<{
  (e: 'update:modelValue', html: string): void;
  (e: 'change', html: string): void;
  (e: 'upload-error', error: UploadError): void;
}>();

const t = computed(() => createTranslator(props.locale, props.messages));

const toasts = useToasts();
const prompt = usePrompt();

const upload = computed(() =>
  resolveUploadOptions({
    upload: props.upload,
    fetchImage: props.fetchImage,
    maxSize: props.maxImageSize,
    concurrency: props.uploadConcurrency
  })
);

const provider = computed(() => props.ai?.provider ?? null);
const hasAI = computed(() => !!provider.value);

/**
 * Every selection task, in menu order — the bubble's default when the host names
 * none. Built once here rather than spelled out in the template: this component
 * re-renders on every transaction, and an array built there would arrive at the
 * bubble as a new prop each time, re-running its filtering for an unchanged list.
 */
const ALL_AI_TASKS: AITask[] = [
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

const aiTasks = computed(() => props.ai?.tasks ?? ALL_AI_TASKS);

/* Syntax highlighting -------------------------------------------------------- */

// A host that passes `lowlight` owns the language set outright — we neither add
// to it nor fetch anything. Without one the editor starts with an empty registry
// and pulls lowlight's common grammars in as their own chunk once it is mounted,
// so an app that never shows a code block never downloads 37 syntax parsers,
// while one that does gets a real language picker instead of a lone "plain text".
const lowlight = props.lowlight ?? createLowlight();

onMounted(async () => {
  if (props.lowlight) return;
  try {
    await loadCommonLanguages(lowlight);
  } catch {
    // 语言 chunk 拉取失败不能变成一个未处理的 rejection。代码块的语言菜单会
    // 给出失败提示与重试入口，这里只跳过这次重绘。
    return;
  }
  const instance = editor.value;
  // The import can outlive the component; a torn-down editor has nothing to paint.
  if (instance && !instance.isDestroyed) refreshCodeHighlighting(instance);
});

/* Markdown ------------------------------------------------------------------- */

/**
 * 源码模式：文档变成描述它的 Markdown，放在纯文本 textarea 里，作者离开时再写回。
 *
 * textarea 打开时是权威输入，但不是唯一写入方向：宿主通过 modelValue、
 * setContent、clear 改文档时，`syncSource` 会把文档同步进 textarea。只有作者
 * 在 textarea 里的输入才允许反向写回文档——每次按键都从文档重新推导源码，会把
 * 作者打到一半的内容重新格式化，而这是源码视图绝不能做的事。
 */
const sourceMode = ref(false);
const source = ref('');
const sourceInput = ref<HTMLTextAreaElement>();
// 只有作者亲手在 textarea 里改过，源码才允许反向写回文档。宿主改 modelValue
// 或调 setContent/clear 时两边会被一起同步，这里保持 false——否则退出源码模式
// 时会拿一份陈旧（或同文档等价）的 textarea 内容覆盖宿主刚写入的文档。
const sourceDirty = ref(false);

/**
 * 外部写入落进隐藏的文档后，把源码视图拉到同一份真相，并清掉 dirty。
 *
 * textarea 是作者在源码模式下的权威输入，但它不是*唯一*的写入来源：宿主还会
 * 通过 modelValue、setContent、clear 改文档。两种情况必须同时更新，否则屏幕上
 * 的源码和文档各说各话，退出时旧 textarea 会静默盖掉宿主的写入。
 */
function syncSource() {
  if (!sourceMode.value) return;
  const instance = editor.value;
  /* v8 ignore next -- 外部写入只会在编辑器挂载后发生 */
  if (!instance) return;
  source.value = docToMarkdown(instance.state.doc);
  sourceDirty.value = false;
}

function applySource() {
  // 没有作者编辑时源码视图只是文档的投影，写回去只会产生一笔空事务。
  if (!sourceDirty.value) return;
  const instance = editor.value;
  /* v8 ignore next */
  if (!instance) return;
  // Compared as Markdown, which is the one representation both sides share.
  // Comparing the HTML instead never matches: `markdownToHTML` writes tight list
  // items (`<li>text</li>`) where ProseMirror writes `<li><p>text</p></li>`, so
  // the guard never fired and leaving source mode always wrote the document back
  // — and a write is a document change, which is enough for the trailing-node
  // plugin to append a paragraph nobody typed to anything ending in a list,
  // quote, table or code block.
  if (docToMarkdown(instance.state.doc) === source.value) {
    sourceDirty.value = false;
    return;
  }
  instance.commands.setContent(markdownToHTML(source.value));
  sourceDirty.value = false;
}

function toggleSourceMode() {
  const instance = editor.value;
  /* v8 ignore next */
  if (!instance) return;
  // A debounced apply describes markdown that is about to stop being the source of
  // truth. Left running, it lands after the author is back in the document and
  // overwrites everything they have typed since — the exit path applies the
  // textarea itself, so the pending timer has nothing left to contribute.
  clearTimeout(sourceTimer);
  if (sourceMode.value) {
    applySource();
    sourceMode.value = false;
    instance.commands.focus();
    return;
  }
  // A pending debounced emit describes the document the author is leaving; let it
  // out before the textarea takes over as the thing being edited.
  flushEmit();
  source.value = docToMarkdown(instance.state.doc);
  // 刚进入源码模式：屏幕上这份文本是文档的投影，还不是作者的编辑。
  sourceDirty.value = false;
  sourceMode.value = true;
  void nextTick(() => sourceInput.value?.focus());
}

// Applying on every keystroke keeps `v-model` honest while source mode is open —
// a host reading the model mid-edit gets the document the Markdown describes,
// not the one from before the author switched.
let sourceTimer: ReturnType<typeof setTimeout> | undefined;
const SOURCE_APPLY_DELAY = 300;

function onSourceInput(event?: Event) {
  // 输入法组字期间 textarea 里是拼音中间态，不是作者的最终输入。此刻写回文档
  // 会把半成品 emit 给宿主；compositionend 会再触发一次 input。
  if ((event as InputEvent | undefined)?.isComposing) return;
  sourceDirty.value = true;
  clearTimeout(sourceTimer);
  sourceTimer = setTimeout(applySource, props.debounce || SOURCE_APPLY_DELAY);
}

/* Slash menu ---------------------------------------------------------------- */

const slash = reactive({
  visible: false,
  items: [] as SlashItem[],
  index: 0,
  x: 0,
  y: 0,
  command: null as ((item: SlashItem) => void) | null,
  // suggestion 每次调用都重新量装饰节点，滚动后仍是光标的真实屏幕坐标。
  clientRect: undefined as (() => DOMRect | null) | null | undefined
});

const GROUP_ORDER: SlashGroup[] = ['basic', 'insert', 'ai'];

/**
 * Group the items once, here, and let the menu render the result in order.
 *
 * The keyboard handler indexes into this array, so it has to be the same array the
 * menu paints — if the menu did its own grouping, Enter would fire whichever item
 * happened to sit at that index in the *unsorted* list, not the highlighted one.
 */
function orderSlashItems(items: SlashItem[]): SlashItem[] {
  return GROUP_ORDER.flatMap((group) => items.filter((item) => item.group === group));
}

// Just the caret anchor. Keeping it inside the viewport is the palette's own
// job — it is the only one that knows how tall it currently is.
function anchorFrom(rect: DOMRect | null | undefined) {
  return rect ? { x: rect.left, y: rect.bottom + 6 } : null;
}

function placeSlash(rect: DOMRect | null | undefined) {
  const anchor = anchorFrom(rect);
  if (!anchor) return;
  slash.x = anchor.x;
  slash.y = anchor.y;
}

// 滚动/缩放后面板靠这个函数重新定位：它自己只拿到屏幕点，量不出光标在文档里
// 的新位置。装饰节点已经消失时返回 null，面板会自行关闭。
function slashPosition(): { x: number; y: number } | null {
  /* v8 ignore next -- suggestion 总会提供 clientRect，这里只防御类型层面的 null */
  return anchorFrom(slash.clientRect?.());
}

// Opening and refiltering do the same work; only opening also raises the menu.
const syncSlash = (suggestion: SuggestionProps<SlashItem>) => {
  slash.items = orderSlashItems(suggestion.items);
  slash.index = 0;
  slash.command = (item: SlashItem) => suggestion.command(item);
  slash.clientRect = suggestion.clientRect;
  placeSlash(suggestion.clientRect?.());
};

const slashRender = () => ({
  onStart: (suggestion: SuggestionProps<SlashItem>) => {
    syncSlash(suggestion);
    slash.visible = true;
  },
  onUpdate: syncSlash,
  onKeyDown: ({ event }: SuggestionKeyDownProps) => {
    if (!slash.visible || !slash.items.length) return false;
    if (event.key === 'ArrowDown') {
      slash.index = (slash.index + 1) % slash.items.length;
      return true;
    }
    if (event.key === 'ArrowUp') {
      slash.index = (slash.index - 1 + slash.items.length) % slash.items.length;
      return true;
    }
    if (event.key === 'Enter') {
      slash.command?.(slash.items[slash.index]);
      return true;
    }
    if (event.key === 'Escape') {
      slash.visible = false;
      return true;
    }
    return false;
  },
  onExit: () => {
    slash.visible = false;
    slash.command = null;
    slash.clientRect = null;
  }
});

/* Editor -------------------------------------------------------------------- */

// 生成锁定期的一次性状态：加锁前的文档快照，以及当前是否处于锁中。`flushEmit`
// 在锁中会刻意暂缓，解锁又发生在组件销毁之后，所以卸载时必须靠这份快照补发。
let editorLocked = false;
let lockedSnapshot: string | null = null;

// Registered before `useEditor`, so a pending debounced value is serialized
// before that composable tears down the ProseMirror schema during unmount.
onBeforeUnmount(() => {
  clearTimeout(sourceTimer);
  // Unmounting from source mode must not throw the author's Markdown away.
  if (sourceMode.value) applySource();
  clearTimeout(debounceTimer);
  flushEmit();
  // 生成锁定期卸载：flushEmit 被锁挡回，而解锁发生在本组件销毁之后。用加锁时
  // 的快照补发锁前排队的用户输入；不能用当前文档——里面混着未接受的模型输出。
  if (editorLocked && pending && lockedSnapshot !== null) {
    pending = false;
    lastEmitted = lockedSnapshot;
    emit('update:modelValue', lockedSnapshot);
    emit('change', lockedSnapshot);
  }
});

const editor = useEditor({
  content: props.modelValue,
  // 上游 Table 扩展在构造期用 `editor.isEditable` 决定是否注册 columnResizing
  // 插件。只读构造会让列宽拖拽永久失效（之后再切可编辑也补不回来），所以一律
  // 以可编辑构造，再在视图创建后同步回宿主的真实状态。
  //
  // 用 `onMount` 而不是 `onCreate`：mount 事件在 createView 之后同步触发，只读
  // 编辑器不会留下一个可编辑的首帧；`onCreate` 走的是 setTimeout，宿主会先看到
  // 一个能编辑的 DOM。
  editable: true,
  onMount: ({ editor: instance }) => {
    instance.setEditable(props.editable);
    currentColor.value = (instance.getAttributes('textStyle').color as string) ?? null;
  },
  // 工具栏的色块是「光标处文字颜色」的指示器，不是上次使用的颜色。
  onSelectionUpdate: ({ editor: instance }) => {
    currentColor.value = (instance.getAttributes('textStyle').color as string) ?? null;
  },
  autofocus: props.autofocus,
  extensions: createLeanUltraKit({
    placeholder: () => props.placeholder ?? t.value('editor.placeholder'),
    locale: props.locale,
    messages: props.messages,
    translator: () => t.value,
    lowlight,
    markdownPaste: () => props.markdown,
    upload: {
      // Delegated through the computed so a handler swapped in after mount is honoured.
      upload: (file, filename) => upload.value.upload(file, filename),
      // No `fetchImage` here on purpose: no core extension reads it. Re-encoding an
      // existing image is chrome, so rotate and the cropper call `upload.fetchImage`
      // off the computed directly — see `rotate()` and the `fetch-image` prop below.
      maxSize: () => upload.value.maxSize,
      concurrency: () => upload.value.concurrency
    },
    onUploadError: (error) => {
      emit('upload-error', error);
      const message =
        error.code === 'too-large'
          ? t.value('image.tooLarge', { size: error.size, max: error.max })
          : error.code === 'unsupported'
            ? t.value('image.unsupported')
            : t.value('image.uploadFailed');
      toasts.error(message);
    },
    // Everything dynamic is passed as a getter. The extension list is built once,
    // but the provider may arrive later and the ghost-text toggle can flip at any
    // time — freezing today's values here would make both silently inert.
    ai: {
      provider: () => provider.value,
      slash: {
        enabled: () => props.ai?.slash !== false,
        items: () => props.ai?.slashItems ?? DEFAULT_SLASH_ITEMS,
        onAI: (task) => ai.start(task),
        labelOf: (item) => t.value(item.labelKey),
        hasAI: () => hasAI.value,
        render: slashRender
      },
      ghostText: {
        enabled: () => props.ai?.ghostText === true,
        delay: () => props.ai?.ghostDelay ?? 800,
        locale: () => props.locale,
        hint: () => t.value('ai.ghostHint')
      }
    }
  }),
  editorProps: {
    attributes: {
      class: 'ue-content ue-editor__content'
    },
    // Mod+K 是链接的通行快捷键；Tab 已被列表缩进占用，不能拿来当浮层入口。
    handleKeyDown: (view, event) => {
      /* v8 ignore next -- 只读视图不会把 keydown 交给 ProseMirror props；保留为防御 */
      if (!view.editable) return false;
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        void setLink();
        return true;
      }
      return false;
    },
    handleDOMEvents: {
      // Right-click on an image opens the image menu, on a cell the table menu.
      // Everything else keeps the browser's own context menu.
      contextmenu: (view, event) => {
        if (!view.editable) return false;
        const mouse = event as MouseEvent;
        const pos = imagePosAt(view, mouse);
        if (pos != null) {
          mouse.preventDefault();
          editor.value?.chain().setNodeSelection(pos).run();
          openImageMenu(mouse);
          return true;
        }
        return openTableMenuAt(view, mouse);
      }
    }
  },
  onUpdate: ({ editor: instance, transaction }) => {
    currentColor.value = (instance.getAttributes('textStyle').color as string) ?? null;
    // insert 生成期间文档里是未决的模型输出。任何落在这里的普通事务都不能
    // 把它当成正文交给宿主——丢弃生成后不会再补发 emit，v-model 会永久滞留。
    if (ai.locked.value) return;
    // A runtime-options refresh — a locale change, or grammars arriving and
    // forcing a repaint — rewrites no content. Emitting there would hand the host
    // a `change` for a document nobody touched, and mark a pristine draft dirty.
    if (transaction.getMeta(ULTRA_EDITOR_OPTIONS_META)) return;
    if (transaction.docChanged && !isAIStreamTransaction(transaction)) scheduleEmit();
  }
});

// `t` is passed as the ref, not its current value: the AI panel's strings have to
// follow a locale change like every other component's do.
const ai = useAi(
  editor,
  provider,
  t,
  toRef(props, 'locale'),
  () => props.editable,
  () => {
    // 加锁这一刻文档里还只有用户自己的内容；流式输出落笔之后就无法区分了。
    editorLocked = true;
    /* v8 ignore next -- execute() 已确认 editor.value 存在才会走到加锁 */
    lockedSnapshot = editor.value?.getHTML() ?? null;
  }
);

// 锁期间 `flushEmit` 只暂缓不丢值，解锁时必须把那次待发的 emit 补上，否则
// 宿主 v-model 会永久停在生成前的状态。
watch(
  () => ai.locked.value,
  (locked) => {
    if (locked) return;
    editorLocked = false;
    lockedSnapshot = null;
    flushEmit();
  }
);

// chrome 的每个写入口都会把文档（含未决的生成文本）推给宿主，所以 insert
// 生成期间整体收起，而不是留着按钮等人点了才发现写不进去。
const chromeInteractive = computed(() => props.editable && !ai.locked.value);

watch(t, () => {
  const instance = editor.value;
  /* v8 ignore else -- Vue stops this watcher before useEditor destroys the instance */
  if (instance && !instance.isDestroyed) {
    instance.view.dispatch(instance.state.tr.setMeta(ULTRA_EDITOR_OPTIONS_META, true));
  }
});

/* Two-way binding ------------------------------------------------------------ */

// Track what we last emitted so the incoming-prop watcher can tell "the parent
// echoed our own value back" (ignore) from "the parent set new content" (apply).
let lastEmitted = props.modelValue;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let pending = false;

function flushEmit() {
  // insert 生成期间文档里是未决的模型输出，此刻 emit 等于把它当成正文交给宿主；
  // 但锁前排队的仍是用户真实输入，所以只暂缓、不清 pending —— 解锁后补发一次。
  if (ai.locked.value) return;
  if (!pending) return;
  const instance = editor.value;
  /* v8 ignore next -- this hook is registered before useEditor tears the instance down */
  if (!instance) return;
  pending = false;
  const html = instance.getHTML();
  lastEmitted = html;
  emit('update:modelValue', html);
  emit('change', html);
}

function scheduleEmit() {
  pending = true;
  if (!props.debounce) {
    flushEmit();
    return;
  }
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(flushEmit, props.debounce);
}

function cancelPendingEmit() {
  clearTimeout(debounceTimer);
  debounceTimer = undefined;
  pending = false;
}

watch(
  () => props.modelValue,
  (value) => {
    const instance = editor.value;
    if (!instance || value === lastEmitted) return;
    cancelPendingEmit();
    lastEmitted = value;
    if (value === instance.getHTML()) return;
    // `emitUpdate: false` 只停掉回环，不保留选区：Tiptap 3 的 setContent 整篇
    // 替换后选区会落到插入片段末尾。手动把光标放回原位置（越界时夹到文末）。
    const from = instance.state.selection.from;
    instance.commands.setContent(value || '', { emitUpdate: false });
    const pos = Math.min(from, instance.state.doc.content.size);
    instance.view.dispatch(
      instance.state.tr.setSelection(TextSelection.near(instance.state.doc.resolve(pos)))
    );
    // 源码模式下隐藏的文档和屏幕上的 textarea 必须一起动，退出时才不会互相覆盖。
    syncSource();
  }
);

watch(
  () => props.editable,
  (value) => {
    // 工具栏一消失，源码模式就没有可用的退出入口，而它的 textarea 仍会接受
    // 输入。在编辑器转入只读之前，先应用作者写下的内容并回到文档视图。
    if (!value && sourceMode.value) toggleSourceMode();
    // 只读后斜杠面板既不能执行也不能关闭，留在屏幕上只会让界面看起来仍可用。
    if (!value && slash.visible) onSlashClose();
    // 宿主「可编辑」的意图要让位于生成锁：锁期间文档里是未接受的模型输出。
    // 解锁时 lockEditor(false) 会按宿主当前意图恢复。
    editor.value?.setEditable(value && !ai.locked.value);
  }
);

/* Word count ----------------------------------------------------------------- */

/**
 * JavaScript's `\s`, as code points.
 *
 * Spelled out because the counter walks the text by char code — running a regex
 * would mean handing the whole document back to the engine, which is the cost
 * this loop exists to avoid.
 */
const isSpace = (code: number) =>
  code === 0x20 ||
  (code >= 0x09 && code <= 0x0d) ||
  (code >= 0x2000 && code <= 0x200a) ||
  code === 0xa0 ||
  code === 0x1680 ||
  code === 0x2028 ||
  code === 0x2029 ||
  code === 0x202f ||
  code === 0x205f ||
  code === 0x3000 ||
  code === 0xfeff;

/** `[A-Za-z0-9']` — the apostrophe belongs to the word, so `don't` is one. */
const isWordChar = (code: number) =>
  (code >= 0x61 && code <= 0x7a) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x30 && code <= 0x39) ||
  code === 0x27;

/**
 * Characters and words, in one pass.
 *
 * CJK has no spaces, so characters and Latin words are counted separately — the
 * only count that isn't wrong for one of the two. The four regexes this replaces
 * were correct but allocated a copy of the whole document per `replace` and a
 * one-string-per-character array per `match`: ~3 ms on a 150 KB document, paid
 * every time editor state was republished.
 */
function countText(text: string): { chars: number; words: number } {
  let chars = 0;
  let words = 0;
  let inWord = false;

  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (!isSpace(code)) chars++;

    // U+4E00–U+9FA5. Read one code unit at a time, so an ideograph from an
    // extension plane arrives as two surrogates and counts as neither — which is
    // exactly what the character class it replaces did.
    if (code >= 0x4e00 && code <= 0x9fa5) {
      words++;
      inWord = false;
    } else if (isWordChar(code)) {
      if (!inWord) words++;
      inWord = true;
    } else {
      inWord = false;
    }
  }

  return { chars, words };
}

// The document is the only input, so a caret move — which republishes editor
// state like every other transaction — reuses the previous result rather than
// re-reading a document that did not change.
let countedDoc: ProseMirrorNode | null = null;
let counted = { chars: 0, words: 0 };

const stats = computed(() => {
  const instance = editor.value;
  /* v8 ignore next -- the statusbar only renders once the editor exists */
  if (!instance) return counted;
  const { doc } = instance.state;
  if (doc === countedDoc) return counted;
  countedDoc = doc;
  counted = countText(instance.getText());
  return counted;
});

/* Text colour ---------------------------------------------------------------- */

const currentColor = ref<string | null>(null);

const setColor = (color: string) => {
  currentColor.value = color;
  editor.value?.chain().focus().setColor(color).run();
};

const clearColor = () => {
  currentColor.value = null;
  editor.value?.chain().focus().unsetColor().run();
};

/* Link ----------------------------------------------------------------------- */

async function setLink() {
  const instance = editor.value;
  /* v8 ignore next */
  if (!instance) return;

  const previous = (instance.getAttributes('link').href as string) ?? '';
  const value = await prompt.open({
    title: t.value('link.title'),
    label: t.value('link.label'),
    placeholder: t.value('link.placeholder'),
    value: previous,
    validate: (input) => (!input || isSafeLinkUrl(input) ? null : t.value('link.invalid'))
  });

  if (value === null) return;
  // 对话框开着时宿主可能已切只读；ProseMirror 只拦用户输入，不拦命令。
  const current = editor.value;
  if (!current?.isEditable) return;
  if (!value) {
    current.chain().focus().extendMarkRange('link').unsetLink().run();
    return;
  }
  current.chain().focus().extendMarkRange('link').setLink({ href: value }).run();
}

/* Image ---------------------------------------------------------------------- */

const fileInput = ref<HTMLInputElement>();

const pickImage = () => fileInput.value?.click();

function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement;
  // Copy the files out BEFORE resetting the input. `input.files` is a live
  // FileList that `input.value = ''` empties in place — holding the reference
  // across the reset yields an empty list and the upload silently never happens.
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (files.length) editor.value?.commands.uploadImages(files);
}

function imagePosAt(view: EditorView, event: MouseEvent): number | null {
  const found = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (found && found.inside >= 0) {
    const node = view.state.doc.nodeAt(found.inside);
    if (node?.type.name === 'image') return found.inside;
  }

  const img = (event.target as HTMLElement)?.closest?.('img');
  if (!img) return null;
  try {
    const domPos = view.posAtDOM(img, 0);
    for (const candidate of [domPos, domPos - 1]) {
      if (candidate >= 0 && view.state.doc.nodeAt(candidate)?.type.name === 'image') {
        return candidate;
      }
    }
  } catch {
    // posAtDOM throws on some DOM shapes; falling through is the right answer.
  }
  return null;
}

const imageMenu = reactive({
  visible: false,
  x: 0,
  y: 0,
  align: null as ImageAlign | null,
  hasCaption: false
});

const rotating = ref(false);

function openImageMenu(event: MouseEvent) {
  // 预取失败（chunk 404）不能变成未处理的 rejection；真正点「裁切」时
  // defineAsyncComponent 会重试并走它自己的错误路径。
  void loadCropper().catch(
    /* v8 ignore next -- 预取失败只在部署缺 chunk 时发生，错误路径由异步组件负责 */
    () => {}
  );
  /* v8 ignore next */
  const attrs = editor.value?.getAttributes('image') ?? {};
  imageMenu.align = (attrs.align as ImageAlign) ?? null;
  imageMenu.hasCaption = !!attrs.caption;
  imageMenu.x = event.clientX;
  imageMenu.y = event.clientY;
  imageMenu.visible = true;
}

/**
 * The selected image, resolved from live editor state rather than a position
 * cached when the menu opened — the document can change underneath an open menu.
 */
function selectedImage(): { pos: number; attrs: Record<string, unknown> } | null {
  const instance = editor.value;
  /* v8 ignore next */
  if (!instance || !instance.isEditable) return null;
  const { from } = instance.state.selection;
  const node = instance.state.doc.nodeAt(from);
  if (node?.type.name !== 'image') return null;
  return { pos: from, attrs: node.attrs };
}

interface TrackedImage {
  src: string;
  update: (patch: Record<string, unknown>) => boolean;
  stop: () => void;
}

function trackSelectedImage(): TrackedImage | null {
  const instance = editor.value;
  const selected = selectedImage();
  const src = selected?.attrs.src;
  if (!instance || !selected || typeof src !== 'string') return null;

  let pos = selected.pos;
  let valid = true;
  const follow = ({ transaction }: { transaction: import('@tiptap/pm/state').Transaction }) => {
    if (!transaction.docChanged) return;
    const mapped = transaction.mapping.mapResult(pos, 1);
    pos = mapped.pos;
    if (mapped.deleted) valid = false;
  };
  instance.on('transaction', follow);

  const stop = () => instance.off('transaction', follow);
  return {
    src,
    stop,
    update(patch) {
      const node = instance.state.doc.nodeAt(pos);
      if (
        !valid ||
        instance.isDestroyed ||
        !instance.isEditable ||
        node?.type.name !== 'image' ||
        node.attrs.src !== src
      ) {
        return false;
      }
      return instance.chain().focus().setNodeSelection(pos).updateAttributes('image', patch).run();
    }
  };
}

function updateImage(patch: Record<string, unknown>) {
  const target = selectedImage();
  if (!target) return;
  editor.value?.chain().focus().setNodeSelection(target.pos).updateAttributes('image', patch).run();
}

const setAlign = (align: ImageAlign) => updateImage({ align });

async function setCaption() {
  const target = trackSelectedImage();
  if (!target) return;
  try {
    const value = await prompt.open({
      title: t.value('image.captionTitle'),
      label: t.value('image.captionLabel'),
      value: (selectedImage()?.attrs.caption as string) ?? ''
    });
    if (value !== null) target.update({ caption: value || null, alt: value || null });
  } finally {
    target.stop();
  }
}

/**
 * 上传回调返回的 URL 是宿主代码产出，和文档里粘贴来的 HTML 一样不可信。
 * 旋转 / 裁切都要把它写回节点，写入前必须过与粘贴上传同一份图片白名单，
 * 否则一个坏回调就能把 `javascript:` 塞进文档（序列化时才会被剥离）。
 */
async function uploadBlob(blob: Blob, filename: string): Promise<string> {
  const url = await upload.value.upload(blob, filename);
  if (!isSafeImageUrl(url)) throw new Error('unsafe-url');
  return url;
}

/** 重编码的产物可能已是 JPEG，文件名要跟随实际字节，而不是写死 `.png`。 */
const uploadName = (base: string, blob: Blob) =>
  `${base}.${blob.type === 'image/jpeg' ? 'jpg' : 'png'}`;

async function rotate(degrees: 90 | -90) {
  if (rotating.value) return;
  const target = trackSelectedImage();
  if (!target) return;

  rotating.value = true;
  const notice = toasts.loading(t.value('image.rotating'));
  try {
    const blob = await rotateImage(
      target.src,
      degrees,
      upload.value.fetchImage,
      props.imageProcessingLimits
    );
    if (blob.size > upload.value.maxSize) throw new Error('too-large');

    const url = await uploadBlob(blob, uploadName('rotate', blob));
    if (target.update({ src: url, width: null, height: null })) {
      toasts.success(t.value('image.rotated'));
    }
  } catch {
    toasts.error(t.value('image.rotateFailed'));
  } finally {
    toasts.dismiss(notice);
    target.stop();
    rotating.value = false;
  }
}

const cropper = reactive({ visible: false, src: '' });
let cropTarget: TrackedImage | null = null;

function openCropper() {
  cropTarget?.stop();
  cropTarget = trackSelectedImage();
  if (!cropTarget) return;
  cropper.src = cropTarget.src;
  cropper.visible = true;
}

function setCropperVisible(visible: boolean) {
  cropper.visible = visible;
  if (!visible) {
    cropTarget?.stop();
    cropTarget = null;
  }
}

async function onCropped(blob: Blob) {
  const target = cropTarget;
  cropTarget = null;
  const notice = toasts.loading(t.value('image.uploading'));
  try {
    if (blob.size > upload.value.maxSize) throw new Error('too-large');
    const url = await uploadBlob(blob, uploadName('crop', blob));
    target?.update({ src: url, width: null, height: null });
  } catch {
    toasts.error(t.value('image.uploadFailed'));
  } finally {
    toasts.dismiss(notice);
    target?.stop();
  }
}

/* Table ---------------------------------------------------------------------- */

const tableMenu = reactive({
  visible: false,
  x: 0,
  y: 0,
  canMerge: false,
  canSplit: false,
  cellColor: null as string | null
});

function openTableMenuAt(view: EditorView, event: MouseEvent): boolean {
  const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (!coords) return false;

  const $pos = view.state.doc.resolve(coords.pos);
  let inTable = false;
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === 'table') {
      inTable = true;
      break;
    }
  }
  if (!inTable) return false;

  event.preventDefault();
  // Keep an existing multi-cell selection so "merge" still has something to merge.
  if (!(view.state.selection instanceof CellSelection)) {
    editor.value?.chain().setTextSelection(coords.pos).run();
  }

  const instance = editor.value;
  /* v8 ignore next */
  tableMenu.canMerge = instance?.can().mergeCells() ?? false;
  /* v8 ignore next */
  tableMenu.canSplit = instance?.can().splitCell() ?? false;
  tableMenu.cellColor =
    (instance?.getAttributes('tableHeader').backgroundColor as string | null) ??
    (instance?.getAttributes('tableCell').backgroundColor as string | null) ??
    null;
  tableMenu.x = event.clientX;
  tableMenu.y = event.clientY;
  tableMenu.visible = true;
  return true;
}

function runTableAction(action: TableAction) {
  const instance = editor.value;
  if (!instance?.isEditable) return;
  const chain = instance.chain().focus();
  /* v8 ignore next */
  if (!chain) return;
  const actions: Record<TableAction, () => void> = {
    rowBefore: () => chain.addRowBefore().run(),
    rowAfter: () => chain.addRowAfter().run(),
    colBefore: () => chain.addColumnBefore().run(),
    colAfter: () => chain.addColumnAfter().run(),
    delRow: () => chain.deleteRow().run(),
    delCol: () => chain.deleteColumn().run(),
    merge: () => chain.mergeCells().run(),
    split: () => chain.splitCell().run(),
    headerRow: () => chain.toggleHeaderRow().run(),
    headerCol: () => chain.toggleHeaderColumn().run(),
    delTable: () => chain.deleteTable().run()
  };
  actions[action]();
}

const setCellColor = (color: string) => {
  const instance = editor.value;
  if (!instance?.isEditable) return;
  instance.chain().focus().setCellAttribute('backgroundColor', color).run();
};

const clearCellColor = () => {
  const instance = editor.value;
  if (!instance?.isEditable) return;
  instance.chain().focus().setCellAttribute('backgroundColor', null).run();
};

/* Slash selection ------------------------------------------------------------ */

function onSlashSelect(item: SlashItem) {
  slash.command?.(item);
  slash.visible = false;
}

/**
 * 面板自己关掉（外点、滚动丢失锚点）时，插件不会自动退出：它还在 active，
 * 装饰节点与键盘处理也还在。这里补一次退出，下一次 `/` 才能正常重新打开；
 * Escape 不用走这条路——插件自己会 dispatchExit。
 */
function onSlashClose() {
  slash.visible = false;
  const instance = editor.value;
  /* v8 ignore next -- 关闭事件只会在编辑器挂载后产生 */
  if (!instance) return;
  dismissSlash(instance);
}

/* Public API ----------------------------------------------------------------- */

defineExpose({
  /** The underlying Tiptap instance — an escape hatch for anything not exposed here. */
  editor,
  /* v8 ignore next */
  getHTML: () => editor.value?.getHTML() ?? '',
  /* v8 ignore next */
  getText: () => editor.value?.getText() ?? '',
  getJSON: () => editor.value?.getJSON(),
  /** The document as Markdown. In source mode, exactly what is in the textarea. */
  getMarkdown: () => {
    if (sourceMode.value) return source.value;
    const instance = editor.value;
    /* v8 ignore next -- the exposed API is only reachable while the editor is mounted */
    if (!instance) return '';
    return docToMarkdown(instance.state.doc);
  },
  setMarkdown: (markdown: string) => {
    if (sourceMode.value) {
      source.value = markdown;
      // 宿主塞进来的是新内容，按一次编辑处理，交给下面的 applySource 应用。
      sourceDirty.value = true;
      applySource();
      return;
    }
    editor.value?.commands.setContent(markdownToHTML(markdown));
  },
  setContent: (html: string) => {
    editor.value?.commands.setContent(html || '');
    syncSource();
  },
  focus: () => editor.value?.commands.focus(),
  clear: () => {
    editor.value?.commands.clearContent(true);
    syncSource();
  },
  runAI: (task: AITask) => ai.start(task)
});
</script>

<template>
  <div
    class="ultra-editor"
    :class="{ 'ultra-editor--readonly': !editable }"
    :style="{ '--ue-min-height': minHeight, '--ue-max-height': maxHeight }"
  >
    <UeToolbar
      v-if="editor && toolbar && chromeInteractive"
      :editor="editor"
      :color="currentColor"
      :has-a-i="hasAI"
      :has-markdown="markdown"
      :source-mode="sourceMode"
      :t="t"
      @color="setColor"
      @clear-color="clearColor"
      @link="setLink"
      @image="pickImage"
      @ai="ai.start('continue')"
      @toggle-source="toggleSourceMode"
    />

    <textarea
      v-if="sourceMode"
      ref="sourceInput"
      v-model="source"
      class="ue-markdown"
      :readonly="!editable"
      spellcheck="false"
      :aria-label="t('toolbar.markdown')"
      :placeholder="t('markdown.placeholder')"
      @input="onSourceInput"
    />
    <EditorContent v-show="!sourceMode" class="ue-editor" :editor="editor" />

    <div v-if="statusbar && editor" class="ue-statusbar">
      <span>{{ t('stats.words', { n: stats.words }) }}</span>
      <span>{{ t('stats.chars', { n: stats.chars }) }}</span>
    </div>

    <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onFilePicked" />

    <UeImageMenu
      :visible="imageMenu.visible"
      :x="imageMenu.x"
      :y="imageMenu.y"
      :align="imageMenu.align"
      :has-caption="imageMenu.hasCaption"
      :t="t"
      @rotate="rotate"
      @crop="openCropper"
      @align="setAlign"
      @caption="setCaption"
      @close="imageMenu.visible = false"
    />

    <UeTableMenu
      :visible="tableMenu.visible"
      :x="tableMenu.x"
      :y="tableMenu.y"
      :can-merge="tableMenu.canMerge"
      :can-split="tableMenu.canSplit"
      :cell-color="tableMenu.cellColor"
      :t="t"
      @action="runTableAction"
      @set-color="setCellColor"
      @clear-color="clearCellColor"
      @close="tableMenu.visible = false"
    />

    <UeCropper
      v-if="cropper.visible"
      :model-value="cropper.visible"
      :src="cropper.src"
      :fetch-image="upload.fetchImage"
      :limits="props.imageProcessingLimits"
      :t="t"
      @update:model-value="setCropperVisible"
      @confirm="onCropped"
      @error="toasts.error"
    />

    <UePrompt :controller="prompt" :t="t" />

    <UeSlashMenu
      :visible="slash.visible"
      :x="slash.x"
      :y="slash.y"
      :items="slash.items"
      :index="slash.index"
      :t="t"
      :editor="editor"
      :position="slashPosition"
      @select="onSlashSelect"
      @hover="slash.index = $event"
      @close="onSlashClose"
    />

    <UeBubbleMenu
      v-if="editor && chromeInteractive"
      :editor="editor"
      :tasks="aiTasks"
      :has-a-i="hasAI"
      :t="t"
      @ai="ai.start"
    />

    <UeAiPanel :controller="ai" :t="t" :focus-fallback="() => editor?.commands.focus()" />

    <UeToasts :toasts="toasts.toasts.value" />
  </div>
</template>
