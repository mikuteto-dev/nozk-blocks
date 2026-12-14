<script setup lang="ts">
import { computed, ref } from 'vue'
import type { StmtNode } from '../core/ir'
import { openBlockPicker, pickerState } from '../store/uiStore'
import StmtBlock from './StmtBlock.vue'

defineOptions({ name: 'StmtStack' })

const props = defineProps<{
  list: StmtNode[]
  containerId: string
  insideStamp?: boolean
  emptyLabel?: string
}>()

const btnEl = ref<HTMLElement | null>(null)
const isTarget = computed(() => pickerState.open && pickerState.target === props.containerId && pickerState.anchor === btnEl.value)
const isRoot = computed(() => props.containerId === 'root')
</script>

<template>
  <div class="stmt-stack" :class="{ 'is-empty': list.length === 0 }">
    <template v-if="list.length > 0">
      <div class="drop-gap" :data-drop-container="containerId" data-drop-index="0" data-drop-kind="gap" />
      <template v-for="(stmt, idx) in list" :key="stmt.id">
        <StmtBlock
          :stmt="stmt"
          :index="idx"
          :total="list.length"
          :containerId="containerId"
          :insideStamp="insideStamp || stmt.kind === 'stamp_card'"
        />
        <div class="drop-gap" :data-drop-container="containerId" :data-drop-index="idx + 1" data-drop-kind="gap" />
      </template>
    </template>

    <!-- 空のときだけ：落とし先 兼「＋」 -->
    <button
      v-else
      ref="btnEl"
      type="button"
      class="slot-empty"
      :class="{ 'is-target': isTarget, 'is-root': isRoot }"
      :data-drop-container="containerId"
      data-drop-index="0"
      data-drop-kind="empty"
      :aria-label="emptyLabel ?? 'ブロックを追加'"
      @pointerdown.stop
      @click.stop="openBlockPicker(containerId, btnEl)"
    >
      <span class="slot-plus">＋</span>
      <span v-if="isRoot" class="slot-label">{{ emptyLabel ?? 'ブロックを追加' }}</span>
    </button>
  </div>
</template>
