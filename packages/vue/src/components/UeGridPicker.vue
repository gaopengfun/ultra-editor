<script setup lang="ts">
import { ref, type ComponentPublicInstance } from 'vue';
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
}
</script>

<template>
  <span ref="root" class="ue-popover">
    <button
      type="button"
      class="ue-tb-btn"
      :class="{ 'is-active': open }"
      :title="title"
      :disabled="disabled"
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
      >
        <div
          class="ue-grid"
          :style="{ gridTemplateColumns: `repeat(${cols}, 16px)` }"
          role="grid"
          :aria-label="title"
        >
          <template v-for="row in rows" :key="row">
            <button
              v-for="col in cols"
              :key="`${row}-${col}`"
              type="button"
              class="ue-grid__cell"
              :class="{ 'is-on': isOn(row, col) }"
              :aria-label="hint({ rows: row, cols: col })"
              @mouseenter="hovered = { rows: row, cols: col }"
              @mousedown.prevent
              @click="pick(row, col)"
            />
          </template>
        </div>

        <div class="ue-grid__label">
          {{ hovered.cols ? hint(hovered) : title }}
        </div>
      </div>
    </Teleport>
  </span>
</template>
