<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  categoryMeta,
  exprOutputType,
  isListTemplateId,
  visibleCategories,
  visibleReporters,
  visibleTemplates,
  type PaletteTemplate,
  type ReporterTemplate,
} from '../core/catalog'
import { beginPaletteDrag, beginPaletteExprDrag } from '../store/dragManager'
import {
  activeEvents,
  declaredLists,
  declaredVars,
  deleteVariable,
  insertBlockIntoContainer,
  studioState,
} from '../store/studioStore'
import { openVarDialog } from '../store/uiStore'
import ExprSlot from './ExprSlot.vue'
import FloatMenu from './FloatMenu.vue'
import ModeToggle from './ModeToggle.vue'
import PaletteResizer from './PaletteResizer.vue'
import StmtBlock from './StmtBlock.vue'

const cats = computed(() => visibleCategories(studioState.paletteMode, activeEvents.value))

const stmtSamples = new Map<string, ReturnType<PaletteTemplate['create']>>()
const exprSamples = new Map<string, ReturnType<ReporterTemplate['create']>>()
const stmtSample = (t: PaletteTemplate) => stmtSamples.get(t.id) ?? (stmtSamples.set(t.id, t.create()), stmtSamples.get(t.id)!)
const exprSample = (t: ReporterTemplate) => exprSamples.get(t.id) ?? (exprSamples.set(t.id, t.create()), exprSamples.get(t.id)!)

const varTemplates = computed(() =>
  visibleTemplates(studioState.paletteMode, 'variable', declaredVars.value, declaredLists.value, activeEvents.value).filter(
    (t) => !isListTemplateId(t.id),
  ),
)
const listTemplates = computed(() =>
  visibleTemplates(studioState.paletteMode, 'variable', declaredVars.value, declaredLists.value, activeEvents.value).filter((t) =>
    isListTemplateId(t.id),
  ),
)
const userVarPills = computed(() =>
  visibleReporters(studioState.paletteMode, 'variable', declaredVars.value, declaredLists.value, activeEvents.value).filter(
    (r) => r.id.startsWith('rp_var:'),
  ),
)
const dictReporters = computed(() =>
  visibleReporters(studioState.paletteMode, 'variable', declaredVars.value, declaredLists.value, activeEvents.value).filter(
    (r) => !isListTemplateId(r.id) && !r.id.startsWith('rp_var:'),
  ),
)
const listReporters = computed(() =>
  visibleReporters(studioState.paletteMode, 'variable', declaredVars.value, declaredLists.value, activeEvents.value).filter((r) =>
    isListTemplateId(r.id),
  ),
)

function add(tpl: PaletteTemplate) {
  const defaultTarget =
    studioState.program.body.length === 0 && studioState.program.handlers?.length === 1
      ? 'handler:' + studioState.program.handlers[0].id
      : 'root'
  insertBlockIntoContainer(tpl.create(), defaultTarget)
}

function scrollToCat(id: string) {
  document.getElementById(`pal-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

const ctxMenu = ref<{ open: boolean; point: { x: number; y: number } | null; name: string; kind: 'var' | 'list' }>({
  open: false,
  point: null,
  name: '',
  kind: 'var',
})

function onReporterContext(ev: MouseEvent, rp: ReporterTemplate) {
  if (rp.id.startsWith('rp_var:')) {
    ev.preventDefault()
    ev.stopPropagation()
    ctxMenu.value = { open: true, point: { x: ev.clientX, y: ev.clientY }, name: rp.label, kind: 'var' }
  } else if (rp.id.startsWith('rp_list_var:')) {
    ev.preventDefault()
    ev.stopPropagation()
    ctxMenu.value = { open: true, point: { x: ev.clientX, y: ev.clientY }, name: rp.label, kind: 'list' }
  }
}

function renameFromCtx() {
  const { name, kind } = ctxMenu.value
  ctxMenu.value.open = false
  openVarDialog(kind === 'list' ? 'rename_list' : 'rename_var', name, name)
}

function deleteFromCtx() {
  const { name, kind } = ctxMenu.value
  ctxMenu.value.open = false
  deleteVariable(name, kind)
}
</script>

<template>
  <aside class="palette-pane" aria-label="ブロック一覧">
    <div class="palette-head">
      <ModeToggle />
      <div class="palette-hint">ドラッグで置く・クリックで下に追加・右クリックでメニュー</div>
    </div>

    <div class="palette-body">
      <nav class="palette-rail" aria-label="カテゴリ">
        <button v-for="cat in cats" :key="cat.id" type="button" class="rail-item" @click="scrollToCat(cat.id)">
          <span class="rail-dot" :style="{ backgroundColor: cat.color, borderColor: cat.color3 }" />
          <span class="rail-label">{{ cat.label }}</span>
        </button>
      </nav>

      <div class="palette-scroll">
        <section v-for="cat in cats" :id="`pal-${cat.id}`" :key="cat.id" class="palette-sec">
          <h3 class="palette-sec-title">{{ cat.label }}</h3>

          <template v-if="cat.id === 'variable'">
            <button type="button" class="btn btn-sm pal-make-btn" @click="openVarDialog('create_var')">変数を作る</button>

            <div
              v-for="rp in userVarPills"
              :key="rp.id"
              class="pal-item pal-reporter"
              title="ブロックの穴にドラッグ（右クリックで名前変更・削除）"
              @contextmenu="onReporterContext($event, rp)"
              @pointerdown="
                beginPaletteExprDrag(
                  $event,
                  ($event.currentTarget as HTMLElement).firstElementChild as HTMLElement,
                  rp.create,
                  exprOutputType(exprSample(rp)),
                  categoryMeta(rp.category).color,
                )
              "
            >
              <ExprSlot :expr="exprSample(rp)" readonly />
            </div>

            <div
              v-for="tpl in varTemplates"
              :key="tpl.id"
              class="pal-item"
              role="button"
              tabindex="0"
              :title="tpl.hint"
              @pointerdown="beginPaletteDrag($event, ($event.currentTarget as HTMLElement).firstElementChild as HTMLElement, tpl.create, cat.color)"
              @click="add(tpl)"
              @keydown.enter.prevent="add(tpl)"
            >
              <StmtBlock :stmt="stmtSample(tpl)" preview />
            </div>

            <div
              v-for="rp in dictReporters"
              :key="rp.id"
              class="pal-item pal-reporter"
              title="ブロックの穴にドラッグ"
              @pointerdown="
                beginPaletteExprDrag(
                  $event,
                  ($event.currentTarget as HTMLElement).firstElementChild as HTMLElement,
                  rp.create,
                  exprOutputType(exprSample(rp)),
                  categoryMeta(rp.category).color,
                )
              "
            >
              <ExprSlot :expr="exprSample(rp)" readonly />
            </div>

            <h4 class="pal-sub-title">リスト</h4>
            <button type="button" class="btn btn-sm pal-make-btn" @click="openVarDialog('create_list')">リストを作る</button>

            <div
              v-for="rp in listReporters"
              :key="rp.id"
              class="pal-item pal-reporter"
              :title="rp.id.startsWith('rp_list_var:') ? 'ブロックの穴にドラッグ（右クリックで名前変更・削除）' : 'ブロックの穴にドラッグ'"
              @contextmenu="onReporterContext($event, rp)"
              @pointerdown="
                beginPaletteExprDrag(
                  $event,
                  ($event.currentTarget as HTMLElement).firstElementChild as HTMLElement,
                  rp.create,
                  exprOutputType(exprSample(rp)),
                  categoryMeta(rp.category).color,
                )
              "
            >
              <ExprSlot :expr="exprSample(rp)" readonly />
            </div>

            <div
              v-for="tpl in listTemplates"
              :key="tpl.id"
              class="pal-item"
              role="button"
              tabindex="0"
              :title="tpl.hint"
              @pointerdown="beginPaletteDrag($event, ($event.currentTarget as HTMLElement).firstElementChild as HTMLElement, tpl.create, cat.color)"
              @click="add(tpl)"
              @keydown.enter.prevent="add(tpl)"
            >
              <StmtBlock :stmt="stmtSample(tpl)" preview />
            </div>
          </template>

          <template v-else>
            <div
              v-for="tpl in visibleTemplates(studioState.paletteMode, cat.id, undefined, undefined, activeEvents)"
              :key="tpl.id"
              class="pal-item"
              role="button"
              tabindex="0"
              :title="tpl.hint"
              @pointerdown="beginPaletteDrag($event, ($event.currentTarget as HTMLElement).firstElementChild as HTMLElement, tpl.create, cat.color)"
              @click="add(tpl)"
              @keydown.enter.prevent="add(tpl)"
            >
              <StmtBlock :stmt="stmtSample(tpl)" preview />
            </div>

            <div
              v-for="rp in visibleReporters(studioState.paletteMode, cat.id, undefined, undefined, activeEvents, Boolean(studioState.shopEnv.casinoLicensed))"
              :key="rp.id"
              class="pal-item pal-reporter"
              :title="rp.stampOnly ? 'スタンプのブロックの中だけで使えます' : 'ブロックの穴にドラッグ'"
              @pointerdown="
                beginPaletteExprDrag(
                  $event,
                  ($event.currentTarget as HTMLElement).firstElementChild as HTMLElement,
                  rp.create,
                  exprOutputType(exprSample(rp)),
                  categoryMeta(rp.category).color,
                  rp.stampOnly,
                )
              "
            >
              <ExprSlot :expr="exprSample(rp)" readonly />
              <span v-if="rp.stampOnly" class="pal-note">スタンプの中</span>
            </div>
          </template>
        </section>
      </div>
    </div>
    <PaletteResizer />

    <FloatMenu
      :open="ctxMenu.open"
      :anchor="null"
      :point="ctxMenu.point"
      :width="220"
      :title="ctxMenu.kind === 'list' ? 'リスト' : '変数'"
      @close="ctxMenu.open = false"
    >
      <button type="button" class="menu-item" @click="renameFromCtx">
        {{ ctxMenu.kind === 'list' ? 'リスト名を変更…' : '変数名を変更…' }}
      </button>
      <button type="button" class="menu-item is-danger" @click="deleteFromCtx">
        {{ ctxMenu.kind === 'list' ? `リスト「${ctxMenu.name}」を削除` : `変数「${ctxMenu.name}」を削除` }}
      </button>
    </FloatMenu>
  </aside>
</template>
