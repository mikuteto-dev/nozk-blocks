<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import BlockPalette from './components/BlockPalette.vue'
import BlockPicker from './components/BlockPicker.vue'
import FloatMenu from './components/FloatMenu.vue'
import HatBlock from './components/HatBlock.vue'
import RightPanel from './components/RightPanel.vue'
import ShopEnvModal from './components/ShopEnvModal.vue'
import StmtStack from './components/StmtStack.vue'
import Workspace from './components/Workspace.vue'
import { HOPPER_EVENTS, HOPPER_EVENT_ORDER, TRIGGERS, TRIGGER_ORDER, type HopperEventType, type TriggerType } from './core/nozkSpec'
import { dragState } from './store/dragManager'
import {
  addHopperHandler,
  applyTierBOptimizations,
  changeHopperHandlerType,
  commitBlockMutation,
  createVariable,
  irOptimizations,
  redoStudio,
  removeHopperHandler,
  renameVariable,
  setProgramTrigger,
  showToast,
  studioState,
  undoStudio,
} from './store/studioStore'
import {
  closeVarDialog,
  effectivePaletteWidth,
  hideBubble,
  layoutState,
  openBlockPicker,
  scriptState,
  setScriptPos,
  varDialogState,
  zoomState,
} from './store/uiStore'

function onAnyPointerDown(ev: PointerEvent) {
  if (!(ev.target as HTMLElement | null)?.closest?.('.bubble')) hideBubble()
}
onMounted(() => document.addEventListener('pointerdown', onAnyPointerDown, true))

function onResize() {
  layoutState.viewportWidth = window.innerWidth
}
onMounted(() => window.addEventListener('resize', onResize))
onBeforeUnmount(() => window.removeEventListener('resize', onResize))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onAnyPointerDown, true))

function onKeyDown(ev: KeyboardEvent) {
  const tag = (ev.target as HTMLElement | null)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') {
    ev.preventDefault()
    if (ev.shiftKey) redoStudio()
    else undoStudio()
  }
}

onMounted(() => window.addEventListener('keydown', onKeyDown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))

const triggerOptions = TRIGGER_ORDER.map((id) => ({ value: id, label: TRIGGERS[id].hatLabel }))
const hopperOptions = HOPPER_EVENT_ORDER.map((id) => ({ value: id, label: HOPPER_EVENTS[id].hatLabel }))

const hasAnyBlocks = computed(
  () => studioState.program.body.length > 0 || Boolean(studioState.program.handlers?.length),
)
const canAddHopperHat = computed(() => (studioState.program.handlers?.length ?? 0) < HOPPER_EVENT_ORDER.length)

const showScratchpad = computed(
  () => Boolean(studioState.program.scratchpad && studioState.program.scratchpad.length > 0) || dragState.active,
)

const problemCount = computed(
  () =>
    studioState.compiled.analysis.findings.filter((f) => f.severity !== 'info').length +
    studioState.dryRunFindings.length,
)

async function copyFinalJs() {
  try {
    await navigator.clipboard.writeText(studioState.codeText)
    showToast('コピーしました。管理画面の index.js に貼り付けてください')
  } catch {
    showToast('コピーできませんでした。コードタブから手動で選択してください')
  }
}

function clearCanvas() {
  if (!hasAnyBlocks.value) return
  commitBlockMutation((prog) => {
    prog.body = []
    delete prog.handlers
  })
  showToast('空にしました（戻すで元に戻せます）')
}

function clearScratchpad() {
  commitBlockMutation((prog) => {
    prog.scratchpad = []
  })
}

function onHatPointerDown(ev: PointerEvent) {
  if (ev.button !== 0) return
  ev.stopPropagation()
  ev.preventDefault()
  const el = ev.currentTarget as HTMLElement
  el.setPointerCapture(ev.pointerId)
  const start = { x: ev.clientX, y: ev.clientY, px: scriptState.pos.x, py: scriptState.pos.y }
  let moved = false
  const move = (e: PointerEvent) => {
    const dx = (e.clientX - start.x) / zoomState.zoom
    const dy = (e.clientY - start.y) / zoomState.zoom
    if (!moved && Math.hypot(dx, dy) < 3) return
    moved = true
    scriptState.moving = true
    setScriptPos(start.px + dx, start.py + dy)
  }
  const up = (e: PointerEvent) => {
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', up)
    el.releasePointerCapture?.(e.pointerId)
    scriptState.moving = false
    if (moved) setScriptPos(scriptState.pos.x, scriptState.pos.y, true)
  }
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', up)
}

function onTriggerChange(v: string) {
  setProgramTrigger(v as TriggerType)
}

function onHopperChange(id: string, v: string) {
  changeHopperHandlerType(id, v as HopperEventType)
}

function setView(v: 'blocks' | 'code' | 'test') {
  studioState.view = v
  if (v !== 'blocks') studioState.rightTab = v
}

const moreOpen = ref(false)
const moreBtn = ref<HTMLElement | null>(null)

function openShop() {
  moreOpen.value = false
  studioState.showShopModal = true
}
function clearFromMenu() {
  moreOpen.value = false
  clearCanvas()
}

const varInputEl = ref<HTMLInputElement | null>(null)
watch(
  () => varDialogState.open,
  async (open) => {
    if (!open) return
    await nextTick()
    varInputEl.value?.focus()
    varInputEl.value?.select()
  },
)

const varDialogTitle = computed(() => {
  switch (varDialogState.mode) {
    case 'create_var':
      return '新しい変数'
    case 'create_list':
      return '新しいリスト'
    case 'rename_var':
      return `「${varDialogState.targetName}」の名前を変更`
    case 'rename_list':
      return `リスト「${varDialogState.targetName}」の名前を変更`
  }
})

function submitVarDialog() {
  const val = varDialogState.input.trim()
  if (!val) return
  if (varDialogState.mode === 'create_var') {
    if (createVariable(val, 'var')) closeVarDialog()
  } else if (varDialogState.mode === 'create_list') {
    if (createVariable(val, 'list')) closeVarDialog()
  } else if (varDialogState.mode === 'rename_var') {
    if (renameVariable(varDialogState.targetName, val, 'var') || val === varDialogState.targetName) closeVarDialog()
  } else if (varDialogState.mode === 'rename_list') {
    if (renameVariable(varDialogState.targetName, val, 'list') || val === varDialogState.targetName) closeVarDialog()
  }
}
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">Nozk Blocks</div>

      <div class="topbar-group">
        <button
          type="button"
          class="btn btn-icon"
          :disabled="studioState.undoStack.length === 0"
          title="戻す (Ctrl/Cmd+Z)"
          aria-label="戻す"
          @click="undoStudio"
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5.5 3.5 2 7l3.5 3.5M2.5 7H10a4 4 0 0 1 0 8H8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <button
          type="button"
          class="btn btn-icon"
          :disabled="studioState.redoStack.length === 0"
          title="やり直す (Ctrl/Cmd+Shift+Z)"
          aria-label="やり直す"
          @click="redoStudio"
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10.5 3.5 14 7l-3.5 3.5M13.5 7H6a4 4 0 0 0 0 8h2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>

      <span class="spacer" />

      <button type="button" class="btn desktop-only" :disabled="!hasAnyBlocks" @click="clearCanvas">空にする</button>
      <button type="button" class="btn desktop-only" @click="studioState.showShopModal = true">お店の設定</button>
      <button ref="moreBtn" type="button" class="btn btn-icon mobile-only" aria-label="その他" @click="moreOpen = !moreOpen">⋯</button>
      <button type="button" class="btn btn-primary" @click="copyFinalJs">コピー</button>
    </header>

    <FloatMenu :open="moreOpen" :anchor="moreBtn" :width="200" title="メニュー" @close="moreOpen = false">
      <button type="button" class="menu-item" @click="openShop">お店の設定</button>
      <button type="button" class="menu-item is-danger" :disabled="!hasAnyBlocks" @click="clearFromMenu">ブロックを全部消す</button>
    </FloatMenu>

    <main
      class="workspace"
      :data-view="studioState.view"
      :style="effectivePaletteWidth() ? { '--pal-w': effectivePaletteWidth() + 'px' } : undefined"
    >
      <BlockPalette />

      <section class="canvas-pane" aria-label="組み立てエリア">
        <div v-if="irOptimizations.length > 0" class="opt-bar">
          <span class="opt-text">
            まとめられる箇所があります：{{ irOptimizations[0].description }}（燃料 {{ irOptimizations[0].savedFuelLabel }} 減）
          </span>
          <button type="button" class="btn btn-sm" @click="applyTierBOptimizations">まとめる</button>
        </div>

        <Workspace>
          <div
            class="script"
            :class="{ 'is-moving': scriptState.moving }"
            :style="{ left: scriptState.pos.x + 'px', top: scriptState.pos.y + 'px' }"
          >
            <HatBlock
              :value="studioState.program.trigger ?? 'terminal.paid'"
              :options="triggerOptions"
              @change="onTriggerChange"
              @pointerdown="onHatPointerDown"
            />
            <StmtStack
              :list="studioState.program.body"
              containerId="root"
              emptyLabel="ここにブロックをドラッグ（クリックでも追加できます）"
            />

            <div
              v-for="h in studioState.program.handlers ?? []"
              :key="h.id"
              class="script-sub"
            >
              <HatBlock
                :value="h.eventType"
                :options="hopperOptions"
                removable
                @change="(v) => onHopperChange(h.id, v)"
                @remove="removeHopperHandler(h.id)"
              />
              <StmtStack
                :list="h.body"
                :containerId="'handler:' + h.id"
                emptyLabel="引き落としイベント時に動かすブロックを置く"
              />
            </div>

            <button
              v-if="canAddHopperHat && (studioState.paletteMode === 'all' || (studioState.program.handlers?.length ?? 0) > 0 || studioState.compiled.requiredServices.includes('offers'))"
              type="button"
              class="slot-empty is-root is-hat-add"
              @click="addHopperHandler()"
            >
              <span class="slot-plus" aria-hidden="true">＋</span>
              <span>引き落としイベントの帽子を追加</span>
            </button>
          </div>

          <div
            v-if="showScratchpad"
            class="scratch"
            :class="{ 'is-drop-hint': dragState.active }"
            data-drop-container="scratch:new"
            data-drop-index="0"
            data-drop-kind="zone"
          >
            <div class="scratch-head">
              <span>仮置き</span>
              <button
                v-if="studioState.program.scratchpad && studioState.program.scratchpad.length > 0"
                type="button"
                class="btn btn-sm btn-quiet"
                @click="clearScratchpad"
              >空にする</button>
            </div>
            <div v-if="!studioState.program.scratchpad || studioState.program.scratchpad.length === 0" class="scratch-hint">
              ここに落とすと一時的によけておけます
            </div>
            <div v-for="group in studioState.program.scratchpad" :key="group.id" class="scratch-group">
              <StmtStack :list="group.blocks" :containerId="'scratch:' + group.id" />
            </div>
          </div>
        </Workspace>

        <button
          type="button"
          class="fab mobile-only"
          aria-label="ブロックを追加"
          @click="openBlockPicker('root', null)"
        >＋ ブロック</button>
      </section>

      <RightPanel />
    </main>

    <nav class="bottom-nav mobile-only" aria-label="画面切り替え">
      <button type="button" :class="{ active: studioState.view === 'blocks' }" @click="setView('blocks')">ブロック</button>
      <button type="button" :class="{ active: studioState.view === 'code' }" @click="setView('code')">
        コード<span v-if="studioState.decompileError || problemCount" class="tab-count">{{ studioState.decompileError ? '!' : problemCount }}</span>
      </button>
      <button type="button" :class="{ active: studioState.view === 'test' }" @click="setView('test')">テスト</button>
    </nav>

    <div
      v-if="dragState.active && dragState.slotRect"
      class="slot-glow"
      :class="{ 'is-hex': dragState.slotRect.hex }"
      :style="{
        top: dragState.slotRect.top + 'px',
        left: dragState.slotRect.left + 'px',
        width: dragState.slotRect.width + 'px',
        height: dragState.slotRect.height + 'px',
      }"
    />

    <div
      v-if="dragState.active && dragState.marker"
      class="drop-marker"
      :class="`is-${dragState.marker.kind}`"
      :style="{
        '--mk': dragState.color,
        top: dragState.marker.top + 'px',
        left: dragState.marker.left + 'px',
        width: dragState.marker.width + 'px',
        height: dragState.marker.kind === 'box' ? dragState.marker.height + 'px' : undefined,
      }"
    />

    <div v-if="studioState.toastMessage" class="toast" role="status">{{ studioState.toastMessage }}</div>

    <BlockPicker />
    <ShopEnvModal />

    <div
      v-if="varDialogState.open"
      class="modal-scrim"
      @pointerdown.self="closeVarDialog"
      @keydown.esc="closeVarDialog"
    >
      <form class="modal modal-sm" role="dialog" aria-modal="true" :aria-label="varDialogTitle" @submit.prevent="submitVarDialog">
        <div class="modal-head">
          <h2>{{ varDialogTitle }}</h2>
          <button type="button" class="btn btn-quiet" @click="closeVarDialog">キャンセル</button>
        </div>
        <div class="modal-body">
          <label class="form-label" for="var-dialog-input">
            {{ varDialogState.mode.endsWith('list') ? 'リスト名' : '変数名' }}
          </label>
          <input
            id="var-dialog-input"
            ref="varInputEl"
            v-model="varDialogState.input"
            type="text"
            class="ctl"
            :placeholder="varDialogState.mode.endsWith('list') ? '例: VIP一覧' : '例: ボーナス'"
          />
          <div class="var-dialog-actions">
            <button type="button" class="btn" @click="closeVarDialog">キャンセル</button>
            <button type="submit" class="btn btn-primary" :disabled="!varDialogState.input.trim()">OK</button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>
