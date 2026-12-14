<script setup lang="ts">
import { studioState } from '../store/studioStore'
</script>

<template>
  <div class="seg" role="tablist" aria-label="表示するブロック">
    <button
      type="button"
      role="tab"
      class="seg-item"
      :class="{ active: studioState.paletteMode === 'easy' }"
      :aria-selected="studioState.paletteMode === 'easy'"
      @click="studioState.paletteMode = 'easy'"
    >かんたん</button>
    <button
      type="button"
      role="tab"
      class="seg-item"
      :class="{ active: studioState.paletteMode === 'all' }"
      :aria-selected="studioState.paletteMode === 'all'"
      @click="studioState.paletteMode = 'all'"
    >すべて（JS含む）</button>
  </div>
</template>
