<script setup lang="ts">
import { computed } from 'vue'
import { visibleCategories, visibleTemplates, type PaletteTemplate } from '../core/catalog'
import { activeEvents, declaredLists, declaredVars, insertBlockIntoContainer, studioState } from '../store/studioStore'
import { closeBlockPicker, openVarDialog, pickerState } from '../store/uiStore'
import FloatMenu from './FloatMenu.vue'
import ModeToggle from './ModeToggle.vue'
import StmtBlock from './StmtBlock.vue'

const cats = computed(() =>
  visibleCategories(studioState.paletteMode, activeEvents.value).filter(
    (c) => visibleTemplates(studioState.paletteMode, c.id, declaredVars.value, declaredLists.value, activeEvents.value).length > 0,
  ),
)

const samples = new Map<string, ReturnType<PaletteTemplate['create']>>()
const sample = (t: PaletteTemplate) => samples.get(t.id) ?? (samples.set(t.id, t.create()), samples.get(t.id)!)

function add(tpl: PaletteTemplate) {
  insertBlockIntoContainer(tpl.create(), pickerState.target, pickerState.index)
  closeBlockPicker()
}
</script>

<template>
  <FloatMenu :open="pickerState.open" :anchor="pickerState.anchor" :width="360" title="ブロックを追加" @close="closeBlockPicker">
    <div class="picker-head">
      <ModeToggle />
    </div>
    <section v-for="cat in cats" :key="cat.id" class="picker-sec">
      <h3 class="palette-sec-title">{{ cat.label }}</h3>
      <div v-if="cat.id === 'variable'" class="pal-make-row">
        <button type="button" class="btn btn-sm" @click="closeBlockPicker(); openVarDialog('create_var')">変数を作る</button>
        <button type="button" class="btn btn-sm" @click="closeBlockPicker(); openVarDialog('create_list')">リストを作る</button>
      </div>
      <button
        v-for="tpl in visibleTemplates(studioState.paletteMode, cat.id, declaredVars, declaredLists, activeEvents)"
        :key="tpl.id"
        type="button"
        class="pal-item picker-item"
        :title="tpl.hint"
        @click="add(tpl)"
      >
        <StmtBlock :stmt="sample(tpl)" preview />
      </button>
    </section>
  </FloatMenu>
</template>
