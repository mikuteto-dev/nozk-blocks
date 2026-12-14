<script setup lang="ts">
import { computed } from 'vue'
import { titleSegments } from '../core/catalog'

const props = defineProps<{ title: string }>()
const segs = computed(() => titleSegments(props.title))
</script>

<template>
  <span class="blk-label">
    <template v-for="(s, i) in segs" :key="i">
      <span v-if="s.trim()" class="blk-label-text">{{ s.trim() }}</span>
      <span v-if="i < segs.length - 1" class="blk-label-hole" aria-hidden="true" />
    </template>
  </span>
</template>
