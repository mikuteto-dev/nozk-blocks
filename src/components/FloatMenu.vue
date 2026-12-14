<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { isMobileViewport } from '../store/uiStore'

const props = withDefaults(
  defineProps<{
    open: boolean
    anchor: HTMLElement | null
    /** 右クリック位置など、要素ではなく座標に出すとき */
    point?: { x: number; y: number } | null
    width?: number
    title?: string
    /** スマホでも下から出るシートにせず、その場に出す（プルダウン用） */
    noSheet?: boolean
    /** パネルに足すクラスとスタイル（プルダウンをブロックの色にするなど） */
    panelClass?: string
    panelStyle?: Record<string, string>
    /** 開いたとき最初にフォーカスする要素のセレクタ */
    focusSelector?: string
  }>(),
  { width: 260, title: '', point: null, noSheet: false, panelClass: '', panelStyle: undefined, focusSelector: undefined },
)

const emit = defineEmits<{ (e: 'close'): void }>()

const panelEl = ref<HTMLElement | null>(null)
const sheet = ref(false)
const style = ref<Record<string, string>>({})

function place() {
  const hasAnchor = !!props.point || (!!props.anchor && props.anchor.isConnected)
  sheet.value = (isMobileViewport() && !props.noSheet) || !hasAnchor
  if (sheet.value) {
    style.value = {}
    return
  }
  const r = props.point
    ? { left: props.point.x, top: props.point.y, bottom: props.point.y }
    : props.anchor!.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const w = Math.min(props.width, vw - 16)
  const left = Math.max(8, Math.min(r.left, vw - w - 8))
  const below = vh - r.bottom - 12
  const above = r.top - 12
  if (below >= 260 || below >= above) {
    style.value = {
      left: `${left}px`,
      top: `${r.bottom + 4}px`,
      width: `${w}px`,
      maxHeight: `${Math.max(160, Math.min(440, below))}px`,
    }
  } else {
    style.value = {
      left: `${left}px`,
      bottom: `${vh - r.top + 4}px`,
      width: `${w}px`,
      maxHeight: `${Math.max(160, Math.min(440, above))}px`,
    }
  }
}

function inside(target: EventTarget | null): boolean {
  const n = target as Node | null
  if (!n) return false
  if (panelEl.value?.contains(n)) return true
  if (props.anchor?.contains(n)) return true
  return false
}

function onPointerDown(ev: PointerEvent) {
  if (!inside(ev.target)) emit('close')
}
function onKey(ev: KeyboardEvent) {
  if (ev.key === 'Escape') emit('close')
}
function onScroll(ev: Event) {
  if (sheet.value) return
  if (panelEl.value?.contains(ev.target as Node)) return
  emit('close')
}
function onResize() {
  place()
}

function bind() {
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('keydown', onKey)
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onResize)
}
function unbind() {
  document.removeEventListener('pointerdown', onPointerDown, true)
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('scroll', onScroll, true)
  window.removeEventListener('resize', onResize)
}

watch(
  () => [props.open, props.anchor, props.point] as const,
  async ([open]) => {
    unbind()
    if (!open) return
    place()
    await nextTick()
    place()
    if (props.focusSelector) panelEl.value?.querySelector<HTMLElement>(props.focusSelector)?.focus()
    // 開いたクリック自体で閉じないよう 1 フレーム遅らせる
    requestAnimationFrame(() => {
      if (props.open) bind()
    })
  },
  { immediate: true },
)

onBeforeUnmount(unbind)
</script>

<template>
  <Teleport to="body">
    <template v-if="open">
      <div v-if="sheet" class="sheet-scrim" @pointerdown.self="emit('close')" />
      <div
        ref="panelEl"
        class="float-panel"
        :class="[{ 'is-sheet': sheet }, panelClass]"
        :style="sheet ? panelStyle : { ...style, ...(panelStyle ?? {}) }"
        role="dialog"
        @pointerdown.stop
      >
        <div v-if="sheet" class="sheet-head">
          <span class="sheet-title">{{ title }}</span>
          <button type="button" class="btn btn-quiet btn-sm" @click="emit('close')">閉じる</button>
        </div>
        <div class="float-body">
          <slot />
        </div>
      </div>
    </template>
  </Teleport>
</template>
