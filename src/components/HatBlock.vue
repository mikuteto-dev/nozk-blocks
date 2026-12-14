<script setup lang="ts">
import { computed, ref } from 'vue'
import { EVENT_COLORS } from '../core/catalog'
import { hatPath, SHAPE } from '../core/shapes'
import DropDown from './DropDown.vue'
import { useResize } from './useResize'

const props = defineProps<{
  label?: string
  value?: string
  options?: Array<{ value: string; label: string }>
  removable?: boolean
}>()

const emit = defineEmits<{
  (e: 'change', v: string): void
  (e: 'remove'): void
}>()

const el = ref<HTMLElement | null>(null)
const size = ref({ w: 0, h: 0 })
useResize(
  () => [el.value],
  () => {
    if (!el.value) return
    const w = el.value.offsetWidth
    const h = el.value.offsetHeight
    if (w !== size.value.w || h !== size.value.h) size.value = { w, h }
  },
)
const d = computed(() => (size.value.w ? hatPath(size.value.w, size.value.h) : ''))
</script>

<template>
  <div
    ref="el"
    class="hat"
    :style="{
      '--c1': EVENT_COLORS.color,
      '--c2': EVENT_COLORS.color2,
      '--c3': EVENT_COLORS.color3,
      paddingTop: SHAPE.hatDome + 'px',
    }"
  >
    <svg v-if="d" class="blk-shape" :width="size.w" :height="size.h + SHAPE.notchHeight" aria-hidden="true">
      <path :d="d" />
    </svg>
    <div class="blk-row blk-head">
      <template v-if="options && value !== undefined">
        <DropDown variant="hat" :value="value" :options="options" title="起動するきっかけ" @change="(v) => emit('change', v)" />
      </template>
      <span v-else class="w">{{ label }}</span>
      <button
        v-if="removable"
        type="button"
        class="blk-btn blk-btn-icon"
        title="この帽子を削除"
        aria-label="この帽子を削除"
        @pointerdown.stop
        @click.stop="emit('remove')"
      >×</button>
    </div>
  </div>
</template>
