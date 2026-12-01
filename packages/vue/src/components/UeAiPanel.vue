<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import UeIcon from './UeIcon.vue';
import { clampToViewport } from '../composables/useFloating';
import type { AIController } from '../composables/useAi';
import type { MessageKey, Translator } from '@ultra-editor/core/lean';

const props = defineProps<{ controller: AIController; t: Translator }>();

const input = ref<HTMLInputElement>();
const panel = ref<HTMLElement>();
const state = computed(() => props.controller.state);
const position = ref({ left: 0, top: 0 });
let observer: ResizeObserver | null = null;
let lastFocused: HTMLElement | null = null;

/**
 * Place the panel against its real measured height.
 *
 * The anchor is computed before the panel exists, so it can only guess at size;
 * a transform result grows the body by hundreds of pixels, which used to push
 * the footer (accept / stop / retry) below the viewport with no way to scroll
 * to it. Every growth is observed and re-clamped.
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
    // Post-flush: the `v-if` panel is in the DOM whenever `open` is true.
    observer.observe(panel.value!);
  },
  { flush: 'post' }
);

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
});

// Escape dismisses the panel from any phase. The prompt input owns it while
// shown (it also stops the keystroke reaching the document), so only the
// running / done / error phases need a global handler.
const onKey = (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || state.value.phase === 'prompt') return;
  event.preventDefault();
  props.controller.discard();
};

watch(
  () => state.value.open,
  async (open) => {
    if (open) {
      lastFocused = document.activeElement as HTMLElement | null;
      window.addEventListener('keydown', onKey, true);
      await nextTick();
      if (state.value.phase !== 'prompt') {
        panel.value!.querySelector<HTMLElement>('button:not([disabled])')!.focus();
      }
    } else {
      window.removeEventListener('keydown', onKey, true);
      lastFocused?.focus?.();
      lastFocused = null;
    }
  }
);

onBeforeUnmount(() => {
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
          @keydown.enter.prevent="controller.submit()"
          @keydown.esc.prevent="controller.discard()"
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
