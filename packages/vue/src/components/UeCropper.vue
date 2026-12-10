<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import UeDialog from './UeDialog.vue';
import UeIcon from './UeIcon.vue';
import {
  transformImage,
  type ImageFetcher,
  type ImageProcessingLimits,
  type Translator
} from '@ultra-editor/core/lean';

/**
 * Crop / rotate / flip, built on a plain canvas.
 *
 * This exists so the SDK doesn't drag `vue-advanced-cropper` (and its styles)
 * into every consumer's bundle for one dialog. The crop box is expressed in the
 * image's natural pixels, so the exported blob is full resolution regardless of
 * how the preview is scaled to fit the dialog.
 */
const props = defineProps<{
  modelValue: boolean;
  src: string;
  fetchImage?: ImageFetcher;
  limits?: ImageProcessingLimits;
  t: Translator;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'confirm', blob: Blob): void;
  (e: 'error', message: string): void;
}>();

type Box = { left: number; top: number; width: number; height: number };

/**
 * 夹在 `[min, max]` 之间，且 `max < min` 时以 `min` 为准。
 *
 * 源图可能比最小裁剪边还小，此时「右边 - 最小宽度」是负数；普通 clamp 会
 * 把左下角推到图外，导出时 drawImage 的源矩形越过图片边界，留下透明像素。
 */
const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

const objectUrl = ref('');
const natural = ref({ width: 0, height: 0 });
const crop = ref<Box>({ left: 0, top: 0, width: 0, height: 0 });
const rotate = ref<0 | 90 | 180 | 270>(0);
const flipH = ref(false);
const flipV = ref(false);
const loading = ref(false);
const exporting = ref(false);
// 源图字节拿到了也可能解码不了（404、损坏文件）：此时 stage 会一直空白。
const failed = ref(false);
const stage = ref<HTMLElement>();

// Invalidates in-flight loads: reopening the dialog fast enough would otherwise
// let a stale response overwrite the object URL of the current one and leak it.
let loadToken = 0;

/**
 * 版本号：ResizeObserver 报告尺寸变化时自增，让 `scale` 重新测量。
 *
 * 直接读 `getBoundingClientRect()` 不会建立响应式依赖；窗口或布局改变后，
 * 预览会停留在旧比例，不再适配 stage。
 */
const stageVersion = ref(0);
let stageObserver: ResizeObserver | null = null;

watch(
  stage,
  (element) => {
    stageObserver?.disconnect();
    stageObserver = null;
    if (typeof ResizeObserver !== 'undefined' && element) {
      stageObserver = new ResizeObserver(() => {
        stageVersion.value += 1;
      });
      stageObserver.observe(element);
    }
  },
  { immediate: true }
);

/**
 * 预览 transform 后占据的宽高：四分之一圈会交换两条轴。
 *
 * 适配舞台必须用这个包围盒而不是原图尺寸，否则横图旋转后会在纵向溢出
 * `overflow: hidden` 的 stage，裁剪框手柄落到可视区外。
 */
const rotated = computed(() =>
  rotate.value % 180 === 0
    ? { width: natural.value.width, height: natural.value.height }
    : { width: natural.value.height, height: natural.value.width }
);

const scale = computed(() => {
  // 读取版本号，把 ResizeObserver 的通知变成 computed 的响应式依赖。
  void stageVersion.value;
  const el = stage.value;
  // 还未解码时旋转后的某一轴可能是 0，避免除以 0。
  if (!el || rotated.value.width * rotated.value.height === 0) return 1;
  const box = el.getBoundingClientRect();
  return Math.min(box.width / rotated.value.width, box.height / rotated.value.height, 1);
});

const cropStyle = computed(() => ({
  left: `${crop.value.left * scale.value}px`,
  top: `${crop.value.top * scale.value}px`,
  width: `${crop.value.width * scale.value}px`,
  height: `${crop.value.height * scale.value}px`
}));

const imageStyle = computed(() => ({
  width: `${natural.value.width * scale.value}px`,
  height: `${natural.value.height * scale.value}px`
}));

function revoke() {
  loadToken++;
  if (objectUrl.value.startsWith('blob:')) URL.revokeObjectURL(objectUrl.value);
  objectUrl.value = '';
}

async function load(src: string) {
  revoke();
  const token = ++loadToken;
  loading.value = true;
  failed.value = false;
  try {
    const blob = await (props.fetchImage
      ? props.fetchImage(src)
      : fetch(src, { credentials: 'same-origin' }).then((response) => {
          // 错误响应体不是图片；抛出去走 URL 兜底，避免把 404 页面当图片解码。
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.blob();
        }));
    if (token !== loadToken) return;
    objectUrl.value = URL.createObjectURL(blob);
  } catch {
    if (token !== loadToken) return;
    // Same-origin images still crop fine straight from the URL; cross-origin ones
    // fail at export time with a clear message.
    objectUrl.value = src;
  } finally {
    if (token === loadToken) loading.value = false;
  }
}

function onImageLoad(event: Event) {
  const img = event.target as HTMLImageElement;
  natural.value = { width: img.naturalWidth, height: img.naturalHeight };
  failed.value = false;
  reset();
}

function onImageError() {
  failed.value = true;
  emit('error', props.t('image.loadFailed'));
}

function reset() {
  crop.value = {
    left: 0,
    top: 0,
    width: natural.value.width,
    height: natural.value.height
  };
  rotate.value = 0;
  flipH.value = false;
  flipV.value = false;
}

function turn(direction: 1 | -1) {
  rotate.value = ((((rotate.value + direction * 90) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
}

// Unmounting mid-drag (e.g. the editor is torn down while a handle is held)
// would otherwise strand the document-level mousemove/mouseup listeners.
let stopDrag: (() => void) | null = null;

/**
 * Undo the preview's `rotate()` for a pointer delta.
 *
 * The crop box lives *inside* the element the preview rotates, so its left/top are
 * in the image's own axes while the mouse moves in screen axes. Without this a
 * drag to the right on a quarter-turned image walks the box down the picture.
 *
 * A table rather than trigonometry: the angle is always a right angle, so these
 * are exact where `Math.cos` would hand back 6.1e-17.
 */
const UNROTATE: Record<number, (x: number, y: number) => [number, number]> = {
  0: (x, y) => [x, y],
  90: (x, y) => [y, -x],
  180: (x, y) => [-x, -y],
  270: (x, y) => [-y, x]
};

/** Screen-space pointer delta → image-space delta, undoing the rotation and flips. */
function toImageDelta(screenX: number, screenY: number): [number, number] {
  const [x, y] = UNROTATE[rotate.value](screenX, screenY);
  // The flips are applied after the rotation in the preview's transform list, so
  // they undo first — and a sign flip is its own inverse.
  return [flipH.value ? -x : x, flipV.value ? -y : y];
}

/** Drag handles: `move` shifts the box, the corners resize it. */
function startDrag(event: MouseEvent, handle: 'move' | 'nw' | 'ne' | 'sw' | 'se') {
  // 右键弹出菜单、中键滚动都不是拖拽；放行给浏览器，别改裁剪框。
  if (event.button !== 0) return;
  event.preventDefault();
  // 上一次拖拽若在窗口外松开，mouseup 丢失、document 监听仍挂着；新拖拽开始
  // 前先收尾，否则两套监听会同时改裁剪框，且旧的一套永远解不掉。
  stopDrag?.();
  const start = { x: event.clientX, y: event.clientY };
  const origin = { ...crop.value };
  const ratio = scale.value || 1;
  const bounds = natural.value;
  const MIN = 24;

  const onMove = (move: MouseEvent) => {
    // 在窗口外松开时 document 收不到 mouseup：回到页面只移动鼠标不能再改
    // 裁剪框。buttons 为 0 说明按键已经松开，就地收尾。
    if (move.buttons === 0) {
      onUp();
      return;
    }
    const [dx, dy] = toImageDelta(
      (move.clientX - start.x) / ratio,
      (move.clientY - start.y) / ratio
    );
    const next = { ...origin };
    // 源图比最小边还小时，「最小宽度」只能是整张图；否则右/下边界会倒挂，
    // 左侧手柄会把 left 推成负数。
    const minWidth = Math.min(MIN, bounds.width);
    const minHeight = Math.min(MIN, bounds.height);

    if (handle === 'move') {
      next.left = clamp(origin.left + dx, 0, bounds.width - origin.width);
      next.top = clamp(origin.top + dy, 0, bounds.height - origin.height);
    } else {
      if (handle === 'nw' || handle === 'sw') {
        const right = origin.left + origin.width;
        next.left = clamp(origin.left + dx, 0, right - minWidth);
        next.width = right - next.left;
      } else {
        next.width = clamp(origin.width + dx, minWidth, bounds.width - origin.left);
      }
      if (handle === 'nw' || handle === 'ne') {
        const bottom = origin.top + origin.height;
        next.top = clamp(origin.top + dy, 0, bottom - minHeight);
        next.height = bottom - next.top;
      } else {
        next.height = clamp(origin.height + dy, minHeight, bounds.height - origin.top);
      }
    }
    crop.value = next;
  };

  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    stopDrag = null;
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  stopDrag = onUp;
}

async function confirm() {
  if (exporting.value || !natural.value.width) return;
  exporting.value = true;
  try {
    // 拖拽已经夹在源图内，但四舍五入仍可能把右/下边推出 1px；源矩形越界会在
    // 导出画布上留下透明边，这里按 natural 尺寸再收一次。
    const left = clamp(Math.round(crop.value.left), 0, natural.value.width - 1);
    const top = clamp(Math.round(crop.value.top), 0, natural.value.height - 1);
    const width = Math.min(Math.round(crop.value.width), natural.value.width - left);
    const height = Math.min(Math.round(crop.value.height), natural.value.height - top);
    const blob = await transformImage(
      objectUrl.value || props.src,
      {
        crop: { left, top, width, height },
        rotate: rotate.value,
        flipH: flipH.value,
        flipV: flipV.value
      },
      props.fetchImage,
      props.limits
    );
    emit('confirm', blob);
    close();
  } catch {
    emit('error', props.t('image.exportFailed'));
  } finally {
    exporting.value = false;
  }
}

function close() {
  emit('update:modelValue', false);
}

watch(
  () => props.modelValue,
  (open) => {
    if (open && props.src) void load(props.src);
    else revoke();
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  stopDrag?.();
  stageObserver?.disconnect();
  revoke();
});
</script>

<template>
  <UeDialog
    :model-value="modelValue"
    :title="t('image.cropTitle')"
    :close-label="t('common.close')"
    width="760px"
    @update:model-value="close"
  >
    <div ref="stage" class="ue-crop__stage">
      <div v-if="loading" class="ue-crop__loading">…</div>

      <div v-else-if="failed" class="ue-crop__error">
        <span>{{ t('image.loadFailed') }}</span>
        <button type="button" class="ue-btn" @click="load(props.src)">
          {{ t('image.retry') }}
        </button>
      </div>

      <div
        v-else-if="objectUrl"
        class="ue-crop__canvas"
        :style="{
          transform: `rotate(${rotate}deg) scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`
        }"
      >
        <img
          class="ue-crop__img"
          :src="objectUrl"
          :style="imageStyle"
          alt=""
          @load="onImageLoad"
          @error="onImageError"
        />

        <div class="ue-crop__box" :style="cropStyle" @mousedown="startDrag($event, 'move')">
          <span
            class="ue-crop__handle ue-crop__handle--nw"
            @mousedown.stop="startDrag($event, 'nw')"
          />
          <span
            class="ue-crop__handle ue-crop__handle--ne"
            @mousedown.stop="startDrag($event, 'ne')"
          />
          <span
            class="ue-crop__handle ue-crop__handle--sw"
            @mousedown.stop="startDrag($event, 'sw')"
          />
          <span
            class="ue-crop__handle ue-crop__handle--se"
            @mousedown.stop="startDrag($event, 'se')"
          />
        </div>
      </div>
    </div>

    <div class="ue-crop__tools">
      <button
        type="button"
        class="ue-btn"
        :title="t('image.rotateCcw')"
        :aria-label="t('image.rotateCcw')"
        :disabled="failed"
        @click="turn(-1)"
      >
        <UeIcon name="rotateCcw" />
      </button>
      <button
        type="button"
        class="ue-btn"
        :title="t('image.rotateCw')"
        :aria-label="t('image.rotateCw')"
        :disabled="failed"
        @click="turn(1)"
      >
        <UeIcon name="rotateCw" />
      </button>
      <button
        type="button"
        class="ue-btn"
        :title="t('image.flipH')"
        :aria-label="t('image.flipH')"
        @click="flipH = !flipH"
      >
        <UeIcon name="flipH" />
      </button>
      <button
        type="button"
        class="ue-btn"
        :title="t('image.flipV')"
        :aria-label="t('image.flipV')"
        @click="flipV = !flipV"
      >
        <UeIcon name="flipV" />
      </button>
      <button
        type="button"
        class="ue-btn"
        :title="t('image.reset')"
        :aria-label="t('image.reset')"
        @click="reset"
      >
        <UeIcon name="reset" />
      </button>
    </div>

    <template #footer>
      <button type="button" class="ue-btn" @click="close">{{ t('common.cancel') }}</button>
      <button
        type="button"
        class="ue-btn ue-btn--primary"
        :disabled="exporting || failed"
        @click="confirm"
      >
        {{ t('common.confirm') }}
      </button>
    </template>
  </UeDialog>
</template>
