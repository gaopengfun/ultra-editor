<script lang="ts">
// 每个实例自己的叠放 id：AI 子菜单开着时，它要压过底下的 AI 结果面板。
let seq = 0;
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Editor } from '@tiptap/vue-3';
import { AllSelection, TextSelection, type Selection } from '@tiptap/pm/state';
import UeIcon from './UeIcon.vue';
import { clampToViewport } from '../composables/useFloating';
import { pop, push } from '../composables/useOverlayStack';
import type { AITask, MessageKey, Translator } from '@ultra-editor/core/lean';

/**
 * Selection bubble. Formatting on the left, the AI menu on the right — AI is a
 * first-class citizen of the selection, not a button parked in the toolbar.
 */
const props = defineProps<{
  editor: Editor;
  tasks: AITask[];
  hasAI: boolean;
  t: Translator;
}>();

const emit = defineEmits<{ (e: 'ai', task: AITask): void }>();

const visible = ref(false);
// 与 `visible` 分开：选区滚出视口时只是不渲染，滚动监听仍要留着，否则滚回来
// 时没有任何事务把气泡叫回来。
const offscreen = ref(false);
const rect = ref({ left: 0, top: 0 });
const menuOpen = ref(false);
const menuAbove = ref(false);
/** 列表向哪一侧展开时的可用高度；null 表示还没测量。 */
const menuMaxHeight = ref<number | null>(null);
const root = ref<HTMLElement>();
const taskMenu = ref<HTMLElement>();
/** 子菜单的叠放 id：Esc 先关子菜单，再轮到下面的 AI 结果面板。 */
const OVERLAY_ID = `ue-bubble-menu-${(seq += 1)}`;

const TASK_LABEL: Record<string, MessageKey> = {
  improve: 'ai.improve',
  translate: 'ai.translate',
  summarize: 'ai.summarize',
  rewrite: 'ai.rewrite',
  expand: 'ai.expand',
  shorten: 'ai.shorten',
  fixGrammar: 'ai.fixGrammar',
  changeTone: 'ai.changeTone',
  continue: 'ai.continue',
  custom: 'ai.custom'
};

const aiTasks = computed(() => props.tasks.filter((task) => task in TASK_LABEL));

const GAP = 8;
/** Last measured size, so a re-show lands in the right place on its first frame. */
let box = { width: 0, height: 0 };

type Coords = { left: number; right: number; top: number; bottom: number };

/**
 * Centre the bubble over the selection, above it by preference.
 *
 * Above is where it stays out of the way of what is being written, but a
 * selection on the first visible line has no room there — and clamping down into
 * the viewport would only park the bubble on top of the words it belongs to, so
 * it flips underneath instead. Sizes are measured rather than assumed: the bar
 * is wider in English than in Chinese, and wider again once a provider adds the
 * AI entry, which is exactly when it starts running off a narrow window.
 */
function positionFor(start: Coords, end: Coords, size: { width: number; height: number }) {
  const above = start.top - size.height - GAP;
  const top = above >= GAP ? above : end.bottom + GAP;
  return clampToViewport({ x: (start.left + end.left) / 2 - size.width / 2, y: top }, size, GAP);
}

/**
 * 能应用文本格式的选区：普通文本选区，以及 Ctrl+A 产生的 AllSelection（它同样
 * 覆盖一整段可格式化的连续文本）。NodeSelection（点中图片/分割线）和
 * CellSelection（表格多选）的 `empty` 同样是 false，但加粗/斜体对它们没有意义。
 */
function isFormattingSelection(selection: Selection): selection is TextSelection | AllSelection {
  return selection instanceof TextSelection || selection instanceof AllSelection;
}

/**
 * 选区包围盒整个落在视口外。
 *
 * 夹取只在选区还看得见时有意义：整段文字都滚出去后，`clampToViewport` 会把
 * 气泡钉在视口边缘，看上去仍依附于那段看不见的文字。
 */
function isOutsideViewport(start: Coords, end: Coords) {
  const left = Math.min(start.left, end.left);
  const right = Math.max(start.right, end.right);
  const top = Math.min(start.top, end.top);
  const bottom = Math.max(start.bottom, end.bottom);
  return bottom < 0 || top > window.innerHeight || right < 0 || left > window.innerWidth;
}

function update() {
  const { editor } = props;
  const { state, view } = editor;
  const { selection } = state;

  // 不拦这里，右击图片会同时弹出图片菜单和文本气泡，Ctrl+A 则连气泡都不出现。
  if (!isFormattingSelection(selection)) {
    menuOpen.value = false;
    visible.value = false;
    return;
  }

  const { from, to, empty } = selection;

  // 选区塌缩时菜单必须一起关掉。此前这里为 menuOpen 保留可见性，结果菜单还挂着，
  // 点任务会在光标处执行，而不是用户原先选中的那一段。
  if (empty) {
    menuOpen.value = false;
    visible.value = false;
    return;
  }

  if (!editor.isEditable || !view.hasFocus()) {
    // Keep the bubble alive while its own menu has focus.
    if (!menuOpen.value) visible.value = false;
    return;
  }

  const start = view.coordsAtPos(from);
  const end = view.coordsAtPos(to);

  offscreen.value = isOutsideViewport(start, end);
  if (offscreen.value) {
    menuOpen.value = false;
    // 仍然标记为可见，好让滚动/缩放监听继续存在，滚回视口时能自己恢复。
    visible.value = true;
    return;
  }

  rect.value = positionFor(start, end, box);
  visible.value = true;

  void nextTick(() => {
    const el = root.value;
    if (!el) return;
    const measured = el.getBoundingClientRect();
    box = { width: measured.width, height: measured.height };
    rect.value = positionFor(start, end, box);
  });
}

/**
 * Hang the task list off whichever side of the bubble has room for it.
 *
 * The bubble is `position: fixed`, so a list that runs past the bottom of the
 * window cannot be scrolled into view — with ten tasks it is tall enough that a
 * selection in the lower half of a phone-sized window puts half of them out of
 * reach for good.
 */
// 焦点通常还在编辑器里（菜单按钮用了 mousedown.prevent），所以 Esc 从 window
// 上收，而不是等它冒泡到气泡根节点。
const onKey = (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  menuOpen.value = false;
};

watch(menuOpen, (open) => {
  if (!open) {
    pop(OVERLAY_ID);
    menuAbove.value = false;
    menuMaxHeight.value = null;
    window.removeEventListener('keydown', onKey);
    return;
  }
  push(OVERLAY_ID);
  window.addEventListener('keydown', onKey);
  void nextTick(() => {
    // Opening the list is what schedules this, and `update()` keeps the bubble
    // mounted for as long as the list is open — so the element is always here by
    // the time the tick runs. Unmounting cancels the watcher job outright rather
    // than arriving here with nothing to measure.
    const el = taskMenu.value;
    /* v8 ignore next */
    if (!el) return;
    const height = el.getBoundingClientRect().height;
    const spaceBelow = window.innerHeight - (rect.value.top + box.height + GAP) - GAP;
    const spaceAbove = rect.value.top - GAP - GAP;
    // 上下都放不下时选空间更大的一侧，再按那侧的高度限高，让列表可滚动。
    menuAbove.value = spaceBelow < height && spaceAbove > spaceBelow;
    menuMaxHeight.value = Math.max(0, menuAbove.value ? spaceAbove : spaceBelow);
  });
});

const menuStyle = computed(() => ({
  left: '0',
  position: 'absolute' as const,
  ...(menuAbove.value ? { bottom: 'calc(100% + 6px)' } : { top: 'calc(100% + 6px)' }),
  ...(menuMaxHeight.value === null
    ? {}
    : { maxHeight: `${menuMaxHeight.value}px`, overflowY: 'auto' as const })
}));

function pick(task: AITask) {
  // `update()` 通常会在选区变化时关掉菜单，但 Vue 摘 DOM 要等下一个 tick，这一帧
  // 里旧菜单项仍可点击。选区一旦塌缩或变成节点/单元格选区，任务就落不到用户想改的
  // 文本上，宁可什么都不做。
  const { selection } = props.editor.state;
  if (!isFormattingSelection(selection) || selection.empty) return;
  menuOpen.value = false;
  visible.value = false;
  emit('ai', task);
}

// A click anywhere outside the bubble dismisses it — including its open AI
// submenu, which `update()` alone leaves stranded (it keeps the bubble alive
// while the menu is open). The bubble's own buttons use mousedown.prevent, so
// they never reach here. Capture phase, mirroring UeColorPicker.
const onOutside = (event: MouseEvent) => {
  if (root.value && !root.value.contains(event.target as Node)) {
    menuOpen.value = false;
    visible.value = false;
  }
};

/** 收起气泡与 AI 子菜单。 */
const dismiss = () => {
  menuOpen.value = false;
  visible.value = false;
};

/**
 * 编辑器失焦后，焦点可能正要进入气泡自身（键盘 Tab）。等焦点落定再判断：
 * 落在气泡内部就保留，否则收起——否则 Tab 到别处后子菜单会一直挂在屏幕上。
 */
const onEditorBlur = () => {
  void nextTick(() => {
    if (props.editor.view.hasFocus()) return;
    if (root.value?.contains(document.activeElement)) return;
    dismiss();
  });
};

/** 焦点从气泡内部移到外部（Tab 走、点到别处）时收起。 */
const onFocusOut = (event: FocusEvent) => {
  if (root.value?.contains(event.relatedTarget as Node | null)) return;
  dismiss();
};

// 气泡是 `position: fixed`，锚定在视口坐标上；但滚动编辑器或页面不会产生
// 事务——没有这段逻辑，它会一直停在选区原先的坐标处。
const onViewportChange = () => update();

watch(visible, (value) => {
  if (value) {
    window.addEventListener('mousedown', onOutside, true);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
  } else {
    window.removeEventListener('mousedown', onOutside, true);
    window.removeEventListener('scroll', onViewportChange, true);
    window.removeEventListener('resize', onViewportChange);
  }
});

// `transaction` alone, not `transaction` + `selectionUpdate`: Tiptap emits the
// former for every dispatch it applies and the latter immediately after, on the
// same dispatch, whenever the selection moved. Listening to both re-ran `update`
// twice for one transaction — and each run measures two document positions, which
// forces layout.
onMounted(() => {
  props.editor.on('transaction', update);
  props.editor.on('blur', onEditorBlur);
});

onBeforeUnmount(() => {
  pop(OVERLAY_ID);
  props.editor.off('transaction', update);
  props.editor.off('blur', onEditorBlur);
  window.removeEventListener('mousedown', onOutside, true);
  window.removeEventListener('scroll', onViewportChange, true);
  window.removeEventListener('resize', onViewportChange);
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible && !offscreen"
      ref="root"
      class="ue-bubble"
      :style="{ left: rect.left + 'px', top: rect.top + 'px' }"
      @focusout="onFocusOut"
    >
      <button
        type="button"
        class="ue-bubble__btn"
        :class="{ 'is-active': editor.isActive('bold') }"
        :title="t('toolbar.bold')"
        @mousedown.prevent
        @click="editor.chain().focus().toggleBold().run()"
      >
        <UeIcon name="bold" />
      </button>
      <button
        type="button"
        class="ue-bubble__btn"
        :class="{ 'is-active': editor.isActive('italic') }"
        :title="t('toolbar.italic')"
        @mousedown.prevent
        @click="editor.chain().focus().toggleItalic().run()"
      >
        <UeIcon name="italic" />
      </button>
      <button
        type="button"
        class="ue-bubble__btn"
        :class="{ 'is-active': editor.isActive('code') }"
        :title="t('toolbar.code')"
        @mousedown.prevent
        @click="editor.chain().focus().toggleCode().run()"
      >
        <UeIcon name="code" />
      </button>

      <template v-if="hasAI && aiTasks.length">
        <span class="ue-tb-divider" />
        <button
          type="button"
          class="ue-bubble__btn ue-bubble__btn--ai"
          :title="t('toolbar.ai')"
          :aria-label="t('toolbar.ai')"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          @mousedown.prevent
          @click="menuOpen = !menuOpen"
        >
          <UeIcon name="ai" />
          {{ t('toolbar.ai') }}
        </button>
      </template>

      <div v-if="menuOpen" ref="taskMenu" class="ue-menu" role="menu" :style="menuStyle">
        <button
          v-for="task in aiTasks"
          :key="task"
          type="button"
          class="ue-menu__item"
          role="menuitem"
          @mousedown.prevent
          @click="pick(task)"
        >
          <UeIcon name="ai" />
          <span class="ue-menu__label">{{ t(TASK_LABEL[task]) }}</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>
