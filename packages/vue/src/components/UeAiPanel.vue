<script lang="ts">
// 模块级计数器：`<script setup>` 里的顶层变量每个实例都会重置，同一页面挂两个
// 编辑器时两个面板会拿到同一个叠放 id，一次 Escape 会把两个都丢掉。
let seq = 0;
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import UeIcon from './UeIcon.vue';
import { clampToViewport } from '../composables/useFloating';
import type { AIController } from '../composables/useAi';
import { isTop, pop, push } from '../composables/useOverlayStack';
import { isImeComposing, type MessageKey, type Translator } from '@ultra-editor/core/lean';

const props = defineProps<{ controller: AIController; t: Translator }>();

const OVERLAY_ID = `ai-panel-${(seq += 1)}`;

const input = ref<HTMLInputElement>();
const panel = ref<HTMLElement>();
const state = computed(() => props.controller.state);
const position = ref({ left: 0, top: 0 });
let observer: ResizeObserver | null = null;
let lastFocused: HTMLElement | null = null;

/**
 * 按面板的实际测量高度来摆放。
 *
 * 锚点在面板存在之前就已算出，只能猜个大小；一次转换结果可能把正文撑高数百
 * 像素，过去会把底部按钮（接受 / 停止 / 重试）挤出视口，且无法滚动到。每次
 * 尺寸增长都会被观察到并重新夹取。
 */
async function place() {
  await nextTick();
  const element = panel.value;
  if (!element) return;
  position.value = clampToViewport(
    { x: state.value.anchor.x, y: state.value.anchor.y },
    { width: element.offsetWidth, height: element.offsetHeight },
    16
  );
}

watch(
  () => [state.value.open, state.value.anchor.x, state.value.anchor.y],
  () => {
    if (state.value.open) void place();
  },
  { immediate: true }
);

watch(
  () => state.value.open,
  (open) => {
    observer?.disconnect();
    observer = null;
    if (!open || typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver(() => void place());
    // 在 post 刷新阶段执行：只要 `open` 为 true，`v-if` 面板此刻已在 DOM 中。
    observer.observe(panel.value!);
  },
  { flush: 'post' }
);

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
});

// 非 prompt 阶段：输入框已经消失，焦点多半落回正文，面板根节点收不到按键，
// 只能靠 window 上的处理器兜底。
const onKey = (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || state.value.phase === 'prompt') return;
  // 组字中的 Escape 是取消候选词，不是要丢弃整次生成。
  if (isImeComposing(event)) return;
  // 上面还压着对话框时，这一击归对话框；否则一次按键会既关对话框又丢弃生成。
  if (!isTop(OVERLAY_ID)) return;
  event.preventDefault();
  props.controller.discard();
};

// 输入框上的 Enter 直接落在面板自己的处理器上，同样要避开组字态。
function onEnter(event: KeyboardEvent) {
  if (isImeComposing(event)) return;
  event.preventDefault();
  props.controller.submit();
}

// prompt 阶段的 Escape 由面板根节点接住：焦点在输入框、「确定」按钮还是面板
// 本身，按键都会冒泡到这里。组字中的 Escape 是输入法取消候选；上面新压了
// 对话框、焦点还没来得及被抢走时，这一击归对话框。
function onEscape(event: KeyboardEvent) {
  if (state.value.phase !== 'prompt') return;
  if (isImeComposing(event)) return;
  if (!isTop(OVERLAY_ID)) return;
  event.preventDefault();
  props.controller.discard();
}

watch(
  () => state.value.open,
  (open) => {
    if (open) {
      lastFocused = document.activeElement as HTMLElement | null;
      push(OVERLAY_ID);
      window.addEventListener('keydown', onKey, true);
    } else {
      pop(OVERLAY_ID);
      window.removeEventListener('keydown', onKey, true);
      lastFocused?.focus?.();
      lastFocused = null;
    }
  }
);

// 打开后把焦点放进面板。放在 post 刷新阶段：此时面板已经渲染，也不会撞上
// 「刚打开就被丢弃」的中间态。prompt 任务丢弃后 phase 回到静止态，重开同类
// 任务未必再有 phase 跃迁，所以打开这一步必须自己聚焦输入框。
watch(
  () => state.value.open,
  (open) => {
    if (!open) return;
    if (state.value.phase === 'prompt') input.value?.focus();
    else panel.value!.querySelector<HTMLElement>('button:not([disabled])')!.focus();
  },
  { flush: 'post' }
);

onBeforeUnmount(() => {
  pop(OVERLAY_ID);
  window.removeEventListener('keydown', onKey, true);
  lastFocused?.focus?.();
});

const TASK_LABEL: Record<string, MessageKey> = {
  continue: 'ai.continue',
  write: 'ai.write',
  improve: 'ai.improve',
  translate: 'ai.translate',
  summarize: 'ai.summarize',
  rewrite: 'ai.rewrite',
  expand: 'ai.expand',
  shorten: 'ai.shorten',
  fixGrammar: 'ai.fixGrammar',
  changeTone: 'ai.changeTone',
  custom: 'ai.custom'
};

const title = computed(() => props.t(TASK_LABEL[state.value.task] ?? 'toolbar.ai'));

const promptPlaceholder = computed(() =>
  state.value.task === 'write' ? props.t('ai.writePlaceholder') : props.t('ai.customPlaceholder')
);

watch(
  () => state.value.phase,
  async (phase) => {
    if (phase !== 'prompt') return;
    await nextTick();
    input.value?.focus();
  }
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="state.open"
      ref="panel"
      class="ue-ai-panel"
      :style="{ left: position.left + 'px', top: position.top + 'px' }"
      role="dialog"
      tabindex="-1"
      :aria-label="title"
      @keydown.esc="onEscape"
    >
      <header class="ue-ai-panel__head">
        <span v-if="state.phase === 'running'" class="ue-ai-panel__spinner" />
        <UeIcon v-else name="ai" />
        <span>{{ state.phase === 'running' ? t('ai.generating') : title }}</span>
      </header>

      <div v-if="state.phase === 'prompt'" class="ue-ai-panel__prompt">
        <input
          ref="input"
          v-model="state.instruction"
          class="ue-input"
          :placeholder="promptPlaceholder"
          @keydown.enter="onEnter"
        />
        <button
          type="button"
          class="ue-btn ue-btn--primary"
          :disabled="!state.instruction.trim()"
          @click="controller.submit()"
        >
          {{ t('common.confirm') }}
        </button>
      </div>

      <p v-else-if="state.phase === 'error'" class="ue-ai-panel__error">
        {{ state.error || t('ai.failed') }}
      </p>

      <div
        v-else-if="state.mode === 'transform'"
        class="ue-ai-panel__body"
        :data-empty="t('ai.generating')"
      >
        {{ state.text }}
      </div>

      <footer v-if="state.phase !== 'prompt'" class="ue-ai-panel__foot">
        <template v-if="state.phase === 'running'">
          <button type="button" class="ue-btn" @click="controller.stop()">
            <UeIcon name="stop" />
            {{ t('ai.stop') }}
          </button>
          <span class="ue-ai-panel__spacer" />
          <button type="button" class="ue-btn" @click="controller.discard()">
            {{ t('ai.discard') }}
          </button>
        </template>

        <template v-else>
          <button type="button" class="ue-btn" @click="controller.retry()">
            {{ t('ai.retry') }}
          </button>
          <span class="ue-ai-panel__spacer" />
          <button type="button" class="ue-btn" @click="controller.discard()">
            {{ t('ai.discard') }}
          </button>

          <template v-if="state.phase === 'done'">
            <button
              v-if="state.mode === 'transform'"
              type="button"
              class="ue-btn"
              @click="controller.accept('below')"
            >
              {{ t('ai.insertBelow') }}
            </button>
            <button
              type="button"
              class="ue-btn ue-btn--primary"
              @click="controller.accept('replace')"
            >
              {{ state.mode === 'transform' ? t('ai.replace') : t('ai.accept') }}
            </button>
          </template>
        </template>
      </footer>
    </div>
  </Teleport>
</template>
