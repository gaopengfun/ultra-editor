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
const menuId = (seq += 1);
/** 子菜单的叠放 id：Esc 先关子菜单，再轮到下面的 AI 结果面板。 */
const OVERLAY_ID = `ue-bubble-menu-${menuId}`;
const TASK_MENU_ID = `ue-bubble-tasks-${menuId}`;
/** 工具栏的漫游焦点：整个气泡只占一个 Tab 停靠点。 */
const focusIndex = ref(0);
/**
 * 主动把焦点移进气泡的这一刻，编辑器 blur 会同步触发一次事务；此时
 * `document.activeElement` 还在切换途中（body），不能让 update() 提前收起气泡。
 */
let keepVisible = false;
/**
 * Esc 收起气泡后，同一个选区不应立刻把它叫回来；等选区真正变化再恢复。
 * 记下被 dismiss 的区间，`update()` 每次事务比对。
 */
let dismissedRange: { from: number; to: number } | null = null;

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

  if (dismissedRange) {
    if (dismissedRange.from === from && dismissedRange.to === to) {
      menuOpen.value = false;
      visible.value = false;
      return;
    }
    dismissedRange = null;
  }

  if (!editor.isEditable || !view.hasFocus()) {
    // 焦点进入气泡本身（菜单或工具栏的键盘路径）时不能收起它；离开气泡由
    // `onFocusOut` 负责。
    if (!menuOpen.value && !keepVisible && !root.value?.contains(document.activeElement)) {
      visible.value = false;
    }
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
const toolbarButtons = () =>
  Array.from(root.value!.querySelectorAll<HTMLButtonElement>('[data-ue-bubble-button]'));

const menuItems = () =>
  Array.from(taskMenu.value!.querySelectorAll<HTMLButtonElement>('[data-ue-bubble-task]'));

/** 焦点移到工具栏的第 `index` 个按钮，越界自动回绕。 */
function focusToolbar(index: number) {
  const buttons = toolbarButtons();
  /* v8 ignore next -- 气泡可见时至少渲染三个格式按钮 */
  if (!buttons.length) return;
  const next = ((index % buttons.length) + buttons.length) % buttons.length;
  focusIndex.value = next;
  keepVisible = true;
  buttons[next].focus();
  keepVisible = false;
}

/**
 * 方向键在工具栏里漫游。
 *
 * 焦点停在子菜单里时交给子菜单自己处理（它的 keydown 先跑，冒泡到这里要放行）。
 */
function onToolbarKeydown(event: KeyboardEvent) {
  if (taskMenu.value?.contains(event.target as Node)) return;
  const buttons = toolbarButtons();
  /* v8 ignore next -- 同上：工具栏至少有三个按钮 */
  if (!buttons.length) return;
  const current = Math.max(0, buttons.indexOf(document.activeElement as HTMLButtonElement));
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    focusToolbar(current + 1);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    focusToolbar(current - 1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    focusToolbar(0);
  } else if (event.key === 'End') {
    event.preventDefault();
    focusToolbar(buttons.length - 1);
  }
}

/** 子菜单内部的方向键导航。 */
function onMenuKeydown(event: KeyboardEvent) {
  const items = menuItems();
  /* v8 ignore next -- 菜单只在有任务项时渲染 */
  if (!items.length) return;
  const current = Math.max(0, items.indexOf(document.activeElement as HTMLButtonElement));
  const move = (index: number) => {
    event.preventDefault();
    items[((index % items.length) + items.length) % items.length].focus();
  };
  if (event.key === 'ArrowDown') move(current + 1);
  else if (event.key === 'ArrowUp') move(current - 1);
  else if (event.key === 'Home') move(0);
  else if (event.key === 'End') move(items.length - 1);
}

/**
 * 气泡可见期间的窗口级键盘处理。
 *
 * - `Alt+F10`（CKEditor / Gutenberg 的约定）把焦点送进工具栏，`Tab` 不负责进入：
 *   编辑器内容本身是一个 Tab 停靠点，Tab 逐项穿越浮层既跳脱又和列表缩进冲突。
 * - `Esc` 先关子菜单，再收起气泡并把焦点还给编辑器。
 */
const onWindowKey = (event: KeyboardEvent) => {
  /* v8 ignore next -- 监听只在气泡可见时绑定 */
  if (!visible.value) return;
  if (event.key === 'Escape') {
    if (menuOpen.value) {
      event.preventDefault();
      menuOpen.value = false;
      return;
    }
    if (root.value?.contains(document.activeElement)) {
      event.preventDefault();
      const { from, to } = props.editor.state.selection;
      dismissedRange = { from, to };
      dismiss();
      // 直接聚焦 DOM：Tiptap 的 focus 命令会推迟到下一帧，Escape 收起后焦点
      // 会短暂掉回 body；`view.focus()` 在无布局环境（jsdom）里又会被跳过。
      props.editor.view.dom.focus();
    }
    return;
  }
  if (event.altKey && event.key === 'F10') {
    event.preventDefault();
    focusToolbar(focusIndex.value);
  }
};

watch(menuOpen, (open) => {
  if (!open) {
    pop(OVERLAY_ID);
    menuAbove.value = false;
    menuMaxHeight.value = null;
    // 子菜单项随渲染一起消失；把焦点交还触发器，别让它掉回 body。
    if (taskMenu.value?.contains(document.activeElement)) {
      root.value?.querySelector<HTMLButtonElement>('.ue-bubble__btn--ai')?.focus();
    }
    return;
  }
  push(OVERLAY_ID);
  void nextTick(() => {
    // 打开即把焦点送进第一项：键盘用户按 Enter 打开后可以直接用方向键选。
    menuItems()[0]?.focus();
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
    focusIndex.value = 0;
    window.addEventListener('mousedown', onOutside, true);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    // capture：焦点还在编辑器里时也要先看到 Alt+F10 / Esc。
    window.addEventListener('keydown', onWindowKey, true);
  } else {
    window.removeEventListener('mousedown', onOutside, true);
    window.removeEventListener('scroll', onViewportChange, true);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('keydown', onWindowKey, true);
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
  window.removeEventListener('keydown', onWindowKey, true);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible && !offscreen"
      ref="root"
      class="ue-bubble"
      role="toolbar"
      :aria-label="t('toolbar.selection')"
      :style="{ left: rect.left + 'px', top: rect.top + 'px' }"
      @focusout="onFocusOut"
      @keydown="onToolbarKeydown"
    >
      <button
        type="button"
        class="ue-bubble__btn"
        data-ue-bubble-button
        :tabindex="focusIndex === 0 ? 0 : -1"
        :class="{ 'is-active': editor.isActive('bold') }"
        :title="t('toolbar.bold')"
        @focus="focusIndex = 0"
        @mousedown.prevent
        @click="editor.chain().focus().toggleBold().run()"
      >
        <UeIcon name="bold" />
      </button>
      <button
        type="button"
        class="ue-bubble__btn"
        data-ue-bubble-button
        :tabindex="focusIndex === 1 ? 0 : -1"
        :class="{ 'is-active': editor.isActive('italic') }"
        :title="t('toolbar.italic')"
        @focus="focusIndex = 1"
        @mousedown.prevent
        @click="editor.chain().focus().toggleItalic().run()"
      >
        <UeIcon name="italic" />
      </button>
      <button
        type="button"
        class="ue-bubble__btn"
        data-ue-bubble-button
        :tabindex="focusIndex === 2 ? 0 : -1"
        :class="{ 'is-active': editor.isActive('code') }"
        :title="t('toolbar.code')"
        @focus="focusIndex = 2"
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
          data-ue-bubble-button
          :tabindex="focusIndex === 3 ? 0 : -1"
          :title="t('toolbar.ai')"
          :aria-label="t('toolbar.ai')"
          aria-haspopup="menu"
          :aria-controls="TASK_MENU_ID"
          :aria-expanded="menuOpen"
          @focus="focusIndex = 3"
          @mousedown.prevent
          @click="menuOpen = !menuOpen"
        >
          <UeIcon name="ai" />
          {{ t('toolbar.ai') }}
        </button>
      </template>

      <div
        v-if="menuOpen"
        :id="TASK_MENU_ID"
        ref="taskMenu"
        class="ue-menu"
        role="menu"
        :style="menuStyle"
        @keydown="onMenuKeydown"
      >
        <button
          v-for="task in aiTasks"
          :key="task"
          type="button"
          class="ue-menu__item"
          data-ue-bubble-task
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
