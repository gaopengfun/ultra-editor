<script setup lang="ts">
import type { Toast } from '../composables/useToasts';

defineProps<{ toasts: Toast[] }>();
</script>

<template>
  <Teleport to="body">
    <!-- live region 必须常驻：读屏器只在内容被插入已有区域时播报，容器与
         第一条 toast 同时挂载时首条往往被静默吞掉。 -->
    <div class="ue-toasts" role="status" aria-live="polite" aria-atomic="false">
      <div
        v-for="toast in toasts"
        :key="toast.id"
        class="ue-toast"
        :class="`ue-toast--${toast.kind}`"
      >
        {{ toast.message }}
      </div>
    </div>
  </Teleport>
</template>
