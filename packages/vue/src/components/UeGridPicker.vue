<script setup lang="ts">
import { nextTick, ref, watch, type ComponentPublicInstance } from 'vue';
import UeIcon from './UeIcon.vue';
import { useFloating } from '../composables/useFloating';

/**
 * Shared grid popover. One row of cells picks a column count; a rows × cols
 * matrix picks a table size — same hover-to-preview interaction, one component.
 */
const props = withDefaults(
  defineProps<{
    icon: string;
    title: string;
    rows?: number;
    cols: number;
    disabled?: boolean;
    /** `{rows}` / `{cols}` / `{n}` are substituted into this template. */
    hint: (value: { rows: number; cols: number }) => string;
  }>(),
  { rows: 1, disabled: false }
);

const emit = defineEmits<{ (e: 'pick', value: { rows: number; cols: number }): void }>();

const open = ref(false);
const hovered = ref({ rows: 0, cols: 0 });
/** 键盘的漫游焦点：整个网格只有一个格子在 Tab 序列里。 */
const focusIndex = ref(0);
const root = ref<HTMLElement>();
const anchor = ref({ x: 0, y: 0 });
const { element, position } = useFloating(
  open,
  anchor,
  () => {
    open.value = false;
  },
  // 触发器在浮层 DOM 之外：真实点击的 mousedown 会先到窗口监听，不能把它当成外部点击。
  // 面板只能由触发器打开，监听器运行时 root 必然已挂载。
  { inside: () => root.value! }
);

/** 模板 ref 的类型很宽松；这里只有面板元素是有意义的。 */
const setPanel = (value: Element | ComponentPublicInstance | null) => {
  element.value = value instanceof HTMLElement ? value : undefined;
};

const isOn = (row: number, col: number) => row <= hovered.value.rows && col <= hovered.value.cols;

// 只会在面板打开后调用（打开后的 nextTick / 面板内的 keydown），element 必然已挂载。
const cellAt = (index: number) =>
  element.value!.querySelectorAll<HTMLElement>('.ue-grid__cell')[index];

/** 打开时把焦点送进网格，但先不点亮任何格子（预览应由交互触发）。 */
let silentFocus = false;

const focusCell = (index: number, preview = true) => {
  const count = props.rows * props.cols;
  focusIndex.value = ((index % count) + count) % count;
  if (preview) {
    hovered.value = {
      rows: Math.floor(focusIndex.value / props.cols) + 1,
      cols: (focusIndex.value % props.cols) + 1
    };
  }
  silentFocus = true;
  cellAt(focusIndex.value).focus();
  silentFocus = false;
};

function toggle() {
  if (props.disabled) return;
  if (!open.value) {
    // 触发器位于 `root` 内部，所以这段代码能执行时它必然存在。
    const rect = root.value!.getBoundingClientRect();
    anchor.value = { x: rect.left, y: rect.bottom + 6 };
  }
  open.value = !open.value;
  hovered.value = { rows: 0, cols: 0 };
}

function pick(row: number, col: number) {
  emit('pick', { rows: row, cols: col });
  open.value = false;
  // 面板里的焦点随 Teleport 内容一起消失；交还给触发器。
  root.value?.querySelector<HTMLElement>('button')?.focus();
}

/**
 * 方向键在网格里移动焦点，Home / End 到行首行尾。
 *
 * 焦点只停在一个格子上：36 个 `tabindex="0"` 会让键盘用户要按几十次 Tab
 * 才能走到面板后面。
 */
function onKeydown(event: KeyboardEvent) {
  const index = focusIndex.value;
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    focusCell(index + 1);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    focusCell(index - 1);
  } else if (event.key === 'ArrowDown') {
    event.preventDefault();
    focusCell(index + props.cols);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    focusCell(index - props.cols);
  } else if (event.key === 'Home') {
    event.preventDefault();
    focusCell(Math.floor(index / props.cols) * props.cols);
  } else if (event.key === 'End') {
    event.preventDefault();
    focusCell(Math.floor(index / props.cols) * props.cols + props.cols - 1);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    open.value = false;
    root.value?.querySelector<HTMLElement>('button')?.focus();
  } else if (event.key === 'Tab') {
    // 让焦点离开面板前先收起，避免它留在被 Teleport 的隐藏内容里。
    open.value = false;
  }
}

function onCellFocus(index: number) {
  focusIndex.value = index;
  if (silentFocus) return;
  hovered.value = { rows: Math.floor(index / props.cols) + 1, cols: (index % props.cols) + 1 };
}

watch(open, (visible) => {
  if (!visible) return;
  hovered.value = { rows: 0, cols: 0 };
  focusIndex.value = 0;
  // 面板刚刚挂载：等 Teleport 的目标落到 DOM 里再聚焦。
  void nextTick(() => focusCell(0, false));
});
</script>

<template>
  <span ref="root" class="ue-popover">
    <button
      type="button"
      class="ue-tb-btn"
      :class="{ 'is-active': open }"
      :title="title"
      :disabled="disabled"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @mousedown.prevent
      @click="toggle"
    >
      <UeIcon :name="icon" />
    </button>

    <!-- 面板是 `position: fixed`。若留在触发器旁边，祖先的 transform / filter /
         contain 会让 fixed 相对祖先定位，锚点坐标整体偏移；Teleport 到 body
         才能保证它按视口坐标摆放。 -->
    <Teleport to="body">
      <div
        v-if="open"
        :ref="setPanel"
        class="ue-popover__panel"
        :style="{ left: position.left + 'px', top: position.top + 'px' }"
        @mouseleave="hovered = { rows: 0, cols: 0 }"
        @keydown="onKeydown"
      >
        <div
          class="ue-grid"
          :style="{ gridTemplateColumns: `repeat(${cols}, 24px)` }"
          role="grid"
          :aria-label="title"
        >
          <div v-for="row in rows" :key="row" class="ue-grid__row" role="row">
            <button
              v-for="col in cols"
              :key="`${row}-${col}`"
              type="button"
              class="ue-grid__cell"
              role="gridcell"
              :tabindex="(row - 1) * cols + (col - 1) === focusIndex ? 0 : -1"
              :class="{ 'is-on': isOn(row, col) }"
              :aria-label="hint({ rows: row, cols: col })"
              @mouseenter="hovered = { rows: row, cols: col }"
              @focus="onCellFocus((row - 1) * cols + (col - 1))"
              @mousedown.prevent
              @click="pick(row, col)"
            />
          </div>
        </div>

        <div class="ue-grid__label">
          {{ hovered.cols ? hint(hovered) : title }}
        </div>
      </div>
    </Teleport>
  </span>
</template>
