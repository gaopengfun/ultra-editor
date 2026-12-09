<script lang="ts">
// 普通 script 块只在模块求值时执行一次。放在 `<script setup>` 里的顶层变量
// 每个组件实例都会重新初始化，两个对话框会拿到同一个序号，叠放 id 也就撞了。
let seq = 0;
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { isImeComposing } from '@ultra-editor/core/lean';
import { isTop, pop, push } from '../composables/useOverlayStack';
import { lockScroll, unlockScroll } from '../composables/useScrollLock';

// 组件自己不知道当前语言，所以 `closeLabel` 没有内置默认值：漏传时属性直接
// 省略，而不是在某种语言下冒出一个硬编码的英文。调用方应传入翻译后的文案。
const props = withDefaults(
  defineProps<{ modelValue: boolean; title?: string; width?: string; closeLabel?: string }>(),
  { width: '480px' }
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'closed'): void;
}>();

const panel = ref<HTMLElement>();
const body = ref<HTMLElement>();
const id = (seq += 1);
const titleId = `ue-dialog-title-${id}`;
// 每个对话框拿到自己的叠放 id：同一页面可能同时开着两层（比如从提示框里再弹
// 一个确认框），一次 Escape 只该关掉后来打开的那个。
const overlayId = `ue-dialog-${id}`;
let lastFocused: HTMLElement | null = null;
// 关闭（watcher）和卸载（onBeforeUnmount）都会走到释放逻辑，但一次打开只能
// 释放一次，否则叠放栈、键盘监听和滚动锁都会少释放一份。
let bound = false;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root?: HTMLElement): HTMLElement[] {
  const scope = root ?? panel.value;
  return scope ? Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)) : [];
}

/**
 * Where the caret goes when the dialog opens.
 *
 * Not `focusables()[0]`: the close button sits in the header, so in DOM order it
 * is always first, and a dialog that opens with focus on its own dismiss control
 * eats the user's first keystroke and closes on the first Enter. The content is
 * what the dialog was opened to fill in, so it gets the caret; a dialog with
 * nothing focusable in its body falls back to the close button, then the panel.
 */
function initialFocus(): HTMLElement | undefined {
  return focusables(body.value)[0] ?? focusables()[0] ?? panel.value;
}

function close() {
  emit('update:modelValue', false);
}

// Escape closes; Tab is trapped so keyboard focus can't wander onto the page
// behind an aria-modal dialog (there is no real backdrop to stop it otherwise).
const onKey = (event: KeyboardEvent) => {
  // 组字时的 Enter / Escape 归输入法（选词、取消候选），对话框不该响应。
  if (isImeComposing(event)) return;
  if (event.key === 'Escape') {
    // 只有栈顶的浮层响应 Escape：AI 面板可能在对话框下面跑着生成，两边都响应
    // 会让一次按键既关对话框又丢掉生成内容。
    if (isTop(overlayId)) close();
    return;
  }
  if (event.key !== 'Tab') return;
  // 焦点陷阱也要让栈顶独占：两层对话框时，下层若也把 Tab 拉回自己的面板，
  // 焦点就会在两层之间来回跳，永远走不出上层的输入区。
  if (!isTop(overlayId)) return;
  const items = focusables();
  // The close button is always rendered, so an open panel always holds at least
  // one focusable — this only guards the indexing below.
  /* v8 ignore next 4 */
  if (!items.length) {
    event.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  const outside = !panel.value?.contains(active);
  if (event.shiftKey && (active === first || outside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || outside)) {
    event.preventDefault();
    first.focus();
  }
};

function bind() {
  // 打开与挂载两条路径都可能调到这里；重复绑定会让滚动锁计数多加一次，
  // 而关闭时只释放一次，页面就会永久停在 overflow:hidden。
  if (bound) return;
  lastFocused = document.activeElement as HTMLElement | null;
  push(overlayId);
  window.addEventListener('keydown', onKey, true);
  // 模态对话框打开时锁住页面滚动：没有这层锁，滚轮和触摸会在面板滚到底后
  // 继续把后面的文章滚走，与 aria-modal 的语义矛盾。
  lockScroll();
  bound = true;
  void nextTick(() => initialFocus()?.focus());
}

function release() {
  if (!bound) return;
  bound = false;
  pop(overlayId);
  window.removeEventListener('keydown', onKey, true);
  unlockScroll();
  // 把焦点交还给打开对话框的元素。
  lastFocused?.focus?.();
  lastFocused = null;
}

function unbind() {
  release();
  emit('closed');
}

watch(
  () => props.modelValue,
  (open) => (open ? bind() : unbind())
);

// 对话框可能在创建时就已经打开——裁切器把它放在 `v-if` 后面挂载，且
// `modelValue` 一开始就是 true。没有这次初始绑定，watcher 永远看不到状态
// 翻转，模态框会彻底失去 Escape、焦点陷阱和初始焦点。
onMounted(() => {
  if (props.modelValue) bind();
});

onBeforeUnmount(() => {
  // 通过卸载父组件关闭会跳过 watcher 的 false 分支，叠放栈、键盘监听和滚动锁
  // 都必须在这里也释放，否则下面的浮层永远等不到 Escape、页面也滚不动。焦点
  // 仍应回到它来时的位置。
  release();
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="modelValue"
      class="ue-dialog"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="title ? titleId : undefined"
      @mousedown.self="close"
    >
      <div
        ref="panel"
        class="ue-dialog__panel"
        tabindex="-1"
        :style="{ '--ue-dialog-width': width }"
      >
        <header class="ue-dialog__header">
          <span :id="titleId">{{ title }}</span>
          <button
            type="button"
            class="ue-dialog__close"
            :aria-label="closeLabel"
            :title="closeLabel"
            @click="close"
          >
            <svg class="ue-ico" viewBox="0 0 24 24" aria-hidden="true">
              <line x1="6" y1="6" x2="18" y2="18" />
              <line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </button>
        </header>

        <div ref="body" class="ue-dialog__body">
          <slot />
        </div>

        <footer v-if="$slots.footer" class="ue-dialog__footer">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>
