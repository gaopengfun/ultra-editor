<script lang="ts">
// 叠放 id 必须按实例分配：同一页面挂两个编辑器时，一次 Escape 只能关掉最上面那个。
let seq = 0;
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { Editor } from '@tiptap/vue-3';
import UeIcon from './UeIcon.vue';
import { clampToViewport } from '../composables/useFloating';
import { pop, push } from '../composables/useOverlayStack';
import { isBrowser, type SlashItem, type Translator } from '@ultra-editor/core/lean';

/**
 * `items` arrives already grouped (see `orderSlashItems` in UltraEditor) and this
 * component renders it in order, inserting a header when the group changes.
 *
 * It deliberately does NOT re-sort: doing so here would make the rendered order
 * differ from the array the keyboard handler indexes into, so Enter would run a
 * different command than the one highlighted.
 */
const props = defineProps<{
  visible: boolean;
  x: number;
  y: number;
  items: SlashItem[];
  index: number;
  t: Translator;
  /**
   * 滚动或缩放后重新向父级要锚点坐标。面板自己只拿到屏幕点，不知道光标在文档里
   * 的位置，只有持有 suggestion 的一方能重新量出来；返回 null 表示锚点已经不存在。
   */
  position?: () => { x: number; y: number } | null;
  /** 焦点留在编辑器里，`aria-activedescendant` 必须挂在编辑器元素上才有效。 */
  editor?: Editor;
}>();

const emit = defineEmits<{
  (e: 'select', item: SlashItem): void;
  (e: 'hover', index: number): void;
  (e: 'close'): void;
}>();

const GROUP_LABEL = {
  basic: 'slash.group.basic',
  insert: 'slash.group.insert',
  ai: 'slash.group.ai'
} as const;

const rows = computed(() =>
  props.items.map((item, index) => ({
    item,
    index,
    startsGroup: index === 0 || props.items[index - 1].group !== item.group
  }))
);

const element = ref<HTMLElement>();
// 斜杠面板也参与叠放仲裁：它开着时，底下的 AI 面板不能抢走这次 Escape。
const OVERLAY_ID = `ue-slash-${(seq += 1)}`;

/** 编辑器可能先于本组件销毁，`view` 在那一刻已不可读。 */
const editorDom = () =>
  props.editor && !props.editor.isDestroyed ? props.editor.view.dom : undefined;

/** 焦点在编辑器里，combobox 语义只能挂在编辑器 DOM 上。 */
function clearEditorAria() {
  const dom = editorDom();
  if (!dom) return;
  dom.removeAttribute('aria-controls');
  dom.removeAttribute('aria-expanded');
  dom.removeAttribute('aria-activedescendant');
}

watch(
  () => [props.visible, props.index, props.items.length] as const,
  ([visible, index, count]) => {
    const dom = editorDom();
    if (!dom) return;
    if (visible && count > 0) {
      dom.setAttribute('aria-controls', OVERLAY_ID);
      dom.setAttribute('aria-expanded', 'true');
      dom.setAttribute('aria-activedescendant', `${OVERLAY_ID}-${index}`);
    } else {
      clearEditorAria();
    }
  },
  { immediate: true }
);
const placement = ref({ left: props.x, top: props.y });
// 锚点先跟随 props；滚动后父级给出的新坐标也落在这里，避免调用方每次重算时
// 还要经过一次 props 往返才能触发重绘。
const anchor = ref({ x: props.x, y: props.y });

/**
 * Draw at the caret, then measure and pull back inside the viewport.
 *
 * The height has to be measured rather than assumed: filtering the query shrinks
 * the list row by row, and the AI group only exists when a provider is wired up.
 */
async function place() {
  placement.value = { left: anchor.value.x, top: anchor.value.y };
  await nextTick();
  if (!element.value) return;
  placement.value = clampToViewport(anchor.value, element.value.getBoundingClientRect());
}

watch(
  () => [props.visible, props.x, props.y, props.items.length],
  () => {
    if (!props.visible) return;
    anchor.value = { x: props.x, y: props.y };
    void place();
  },
  { immediate: true }
);

// 键盘在矮列表里走时，高亮会被推出可见区；回车执行的是当前高亮那一项，用户
// 却看不见它。`block: 'nearest'` 只滚到刚好露出，不会把列表顶部一路甩走。
// post 刷新：等本轮渲染把新的 is-highlighted 落到 DOM 上再量位置。
watch(
  () => [props.visible, props.index, props.items] as const,
  ([visible, index]) => {
    if (!visible) return;
    const option = element.value?.querySelectorAll<HTMLElement>('[role=option]')[index];
    // jsdom 等没有布局的环境不实现 scrollIntoView；浏览器里它一定在。
    option?.scrollIntoView?.({ block: 'nearest' });
  },
  { immediate: true, flush: 'post' }
);

/* 关闭与重新定位 ------------------------------------------------------------- */

// Tiptap 的 Suggestion 只有 renderer 调 `props.mount()` 时才会替我们挂 outside-click；
// 这个组件从未调用它，面板又是 fixed 定位，页面滚走后会停在旧视口坐标上，所以
// 外点与滚动/缩放的生命周期只能自己管。
const onPointerDown = (event: MouseEvent) => {
  if (element.value?.contains(event.target as Node)) return;
  emit('close');
};

const followAnchor = () => {
  const next = props.position?.();
  if (!next) {
    emit('close');
    return;
  }
  anchor.value = next;
  void place();
};

function bind() {
  /* v8 ignore next -- SSR 下 watcher 不会触发，面板也不会可见 */
  if (!isBrowser()) return;
  window.addEventListener('mousedown', onPointerDown, true);
  window.addEventListener('scroll', followAnchor, true);
  window.addEventListener('resize', followAnchor);
}

function unbind() {
  /* v8 ignore next -- SSR 下从未绑定 */
  if (!isBrowser()) return;
  window.removeEventListener('mousedown', onPointerDown, true);
  window.removeEventListener('scroll', followAnchor, true);
  window.removeEventListener('resize', followAnchor);
}

watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      push(OVERLAY_ID);
      bind();
    } else {
      pop(OVERLAY_ID);
      unbind();
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  clearEditorAria();
  pop(OVERLAY_ID);
  unbind();
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      ref="element"
      :id="OVERLAY_ID"
      class="ue-menu ue-slash"
      :style="{ left: placement.left + 'px', top: placement.top + 'px' }"
      role="listbox"
      :aria-activedescendant="items.length ? `${OVERLAY_ID}-${index}` : undefined"
    >
      <p v-if="!items.length" class="ue-menu__empty">{{ t('slash.empty') }}</p>

      <template v-for="row in rows" :key="row.item.key">
        <div v-if="row.startsGroup" class="ue-menu__group">
          {{ t(GROUP_LABEL[row.item.group]) }}
        </div>
        <button
          type="button"
          class="ue-menu__item"
          role="option"
          :id="`${OVERLAY_ID}-${row.index}`"
          :aria-selected="row.index === index"
          :class="{ 'is-highlighted': row.index === index }"
          @mouseenter="emit('hover', row.index)"
          @mousedown.prevent
          @click="emit('select', row.item)"
        >
          <UeIcon :name="row.item.icon" />
          <span class="ue-menu__label">{{ t(row.item.labelKey) }}</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>
