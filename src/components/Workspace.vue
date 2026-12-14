<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { cancelDrag } from '../store/dragManager'
import { clampZoom, saveZoom, setScriptPos, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, zoomState } from '../store/uiStore'

/**
 * 作業エリア（Scratch のコードエリア）
 * - 拡大縮小：右下の ＋ / − / ＝、Ctrl(⌘)+ホイール、トラックパッドのピンチ、スマホの 2 本指ピンチ
 * - 移動：何もない所をドラッグ（マウス）、スクロール、スマホは何もない所をスワイプ
 *
 * 中身は transform: scale で拡大し、外側の「サイズ用の箱」に拡大後の大きさを入れてスクロール範囲を合わせる。
 * ブロックの形の計算（offsetWidth など）は拡大前の値なので、そのまま使える。
 */
const scrollEl = ref<HTMLElement | null>(null)
const stageEl = ref<HTMLElement | null>(null)
const natural = ref({ w: 0, h: 0 })
const view = ref({ w: 0, h: 0 })
const zoom = computed(() => zoomState.zoom)

/**
 * Scratch と同じく、ブロックの周りに画面半分ずつの余白を持たせて、どの方向にも動かせるようにする。
 * 余白は画面上の px（拡大率に関係なく一定）。最初は余白の分だけスクロールして、今までと同じ位置に見せる。
 */
const margin = computed(() => ({ x: Math.round(view.value.w / 2), y: Math.round(view.value.h / 2) }))
const stageStyle = computed(() => ({
  transform: `scale(${zoom.value})`,
  left: `${margin.value.x}px`,
  top: `${margin.value.y}px`,
}))
// 右・下の余白は「ブロックの先に画面半分」か「最初の位置で画面いっぱい」の大きい方（ブロックが少なくても最初の位置に戻れるように）
const sizerStyle = computed(() => ({
  width: `${margin.value.x + Math.max(natural.value.w * zoom.value + margin.value.x, view.value.w)}px`,
  height: `${margin.value.y + Math.max(natural.value.h * zoom.value + margin.value.y, view.value.h)}px`,
}))

function measure() {
  const sc = scrollEl.value
  const st = stageEl.value
  if (sc) {
    const v = { w: sc.clientWidth, h: sc.clientHeight }
    if (v.w !== view.value.w || v.h !== view.value.h) view.value = v
  }
  if (st) {
    const n = { w: st.offsetWidth, h: st.offsetHeight }
    if (n.w !== natural.value.w || n.h !== natural.value.h) natural.value = n
  }
}

let ro: ResizeObserver | null = null
let placed = false
onMounted(() => {
  ro = new ResizeObserver(() => {
    const before = margin.value
    measure()
    // 画面サイズが変わって余白が変わったら、見えている位置がずれないように補正
    const sc = scrollEl.value
    if (sc && placed) {
      sc.scrollLeft += margin.value.x - before.x
      sc.scrollTop += margin.value.y - before.y
    }
  })
  if (scrollEl.value) ro.observe(scrollEl.value)
  if (stageEl.value) ro.observe(stageEl.value)
  measure()
  void nextTick(() => {
    goHome()
    placed = true
  })
})

/** ブロックの左上（帽子）が今までどおり左上に見える位置へ */
function goHome(smooth = false) {
  scrollEl.value?.scrollTo({ left: margin.value.x, top: margin.value.y, behavior: smooth ? 'smooth' : 'auto' })
}
onBeforeUnmount(() => ro?.disconnect())

// ---------------------------------------------------------------------------
// 拡大縮小（指定した点を動かさずに）
// ---------------------------------------------------------------------------
async function zoomAt(next: number, clientX?: number, clientY?: number) {
  const sc = scrollEl.value
  if (!sc) return
  const z1 = zoom.value
  const z2 = clampZoom(next)
  if (z2 === z1) return
  const r = sc.getBoundingClientRect()
  const px = (clientX ?? r.left + sc.clientWidth / 2) - r.left
  const py = (clientY ?? r.top + sc.clientHeight / 2) - r.top
  const m = margin.value
  const cx = (sc.scrollLeft + px - m.x) / z1
  const cy = (sc.scrollTop + py - m.y) / z1
  saveZoom(z2)
  await nextTick()
  measure()
  await nextTick()
  sc.scrollLeft = cx * z2 + m.x - px
  sc.scrollTop = cy * z2 + m.y - py
}

function zoomIn() {
  void zoomAt(zoom.value * ZOOM_STEP)
}
function zoomOut() {
  void zoomAt(zoom.value / ZOOM_STEP)
}
async function zoomReset() {
  await zoomAt(1)
  setScriptPos(0, 0, true) // 動かしたスクリプトも最初の位置へ
  goHome(true)
}

function onWheel(ev: WheelEvent) {
  // Ctrl(⌘)+ホイールと、Mac のトラックパッドのピンチ（ctrlKey 付きで届く）で拡大縮小
  if (!ev.ctrlKey && !ev.metaKey) return
  ev.preventDefault()
  void zoomAt(zoom.value * Math.exp(-ev.deltaY * 0.01), ev.clientX, ev.clientY)
}

// ---------------------------------------------------------------------------
// 何もない所をドラッグして移動（マウス）。中ボタンならどこでも
// ---------------------------------------------------------------------------
const panning = ref(false)
let panStart = { x: 0, y: 0, left: 0, top: 0 }

function isBackground(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  return !el.closest('.blk, .hat, .rp, button, input, textarea, .slot-empty, .scratch, .zoom-ctl')
}

function onPointerDown(ev: PointerEvent) {
  if (ev.pointerType !== 'mouse') return // タッチはブラウザのスクロールに任せる
  if (!(ev.button === 1 || (ev.button === 0 && isBackground(ev.target)))) return
  const sc = scrollEl.value
  if (!sc) return
  ev.preventDefault()
  panning.value = true
  panStart = { x: ev.clientX, y: ev.clientY, left: sc.scrollLeft, top: sc.scrollTop }
  sc.setPointerCapture(ev.pointerId)
  document.body.classList.add('is-panning')
}
function onPointerMove(ev: PointerEvent) {
  if (!panning.value || !scrollEl.value) return
  scrollEl.value.scrollLeft = panStart.left - (ev.clientX - panStart.x)
  scrollEl.value.scrollTop = panStart.top - (ev.clientY - panStart.y)
}
function endPan(ev: PointerEvent) {
  if (!panning.value) return
  panning.value = false
  scrollEl.value?.releasePointerCapture?.(ev.pointerId)
  document.body.classList.remove('is-panning')
}

// ---------------------------------------------------------------------------
// スマホの 2 本指ピンチ
// ---------------------------------------------------------------------------
let pinch: { dist: number; zoom: number } | null = null
const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)

function onTouchStart(ev: TouchEvent) {
  if (ev.touches.length === 2) {
    cancelDrag() // 1 本目でブロックをつかんでいたらやめる
    pinch = { dist: dist(ev.touches), zoom: zoom.value }
  }
}
function onTouchMove(ev: TouchEvent) {
  if (!pinch || ev.touches.length !== 2) return
  ev.preventDefault()
  const mx = (ev.touches[0].clientX + ev.touches[1].clientX) / 2
  const my = (ev.touches[0].clientY + ev.touches[1].clientY) / 2
  void zoomAt(pinch.zoom * (dist(ev.touches) / pinch.dist), mx, my)
}
function onTouchEnd(ev: TouchEvent) {
  if (ev.touches.length < 2) pinch = null
}

onMounted(() => {
  const sc = scrollEl.value
  if (!sc) return
  sc.addEventListener('wheel', onWheel, { passive: false })
  sc.addEventListener('touchstart', onTouchStart, { passive: true })
  sc.addEventListener('touchmove', onTouchMove, { passive: false })
  sc.addEventListener('touchend', onTouchEnd)
  sc.addEventListener('touchcancel', onTouchEnd)
})
onBeforeUnmount(() => {
  const sc = scrollEl.value
  if (!sc) return
  sc.removeEventListener('wheel', onWheel)
  sc.removeEventListener('touchstart', onTouchStart)
  sc.removeEventListener('touchmove', onTouchMove)
  sc.removeEventListener('touchend', onTouchEnd)
  sc.removeEventListener('touchcancel', onTouchEnd)
})

defineExpose({ zoomIn, zoomOut, zoomReset })
</script>

<template>
  <div class="canvas-view">
    <div
      ref="scrollEl"
      class="canvas-scroll"
      :class="{ 'is-panning': panning }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="endPan"
      @pointercancel="endPan"
      @lostpointercapture="endPan"
    >
      <div class="canvas-sizer" :style="sizerStyle">
        <div ref="stageEl" class="canvas-stage" :style="stageStyle">
          <slot />
        </div>
      </div>
    </div>

    <div class="zoom-ctl" role="group" aria-label="拡大・縮小">
      <button type="button" class="zoom-btn" :disabled="zoom >= ZOOM_MAX" title="拡大（Ctrl/⌘ + ホイール）" aria-label="拡大" @click="zoomIn">
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M8.5 6v5M6 8.5h5M12.6 12.6l4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
      </button>
      <button type="button" class="zoom-btn" :disabled="zoom <= ZOOM_MIN" title="縮小" aria-label="縮小" @click="zoomOut">
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M6 8.5h5M12.6 12.6l4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
      </button>
      <button type="button" class="zoom-btn zoom-reset" title="元の大きさ・位置に戻す（動かしたスクリプトも戻る）" aria-label="元の大きさと位置に戻す" @click="zoomReset">
        {{ Math.round(zoom * 100) }}%
      </button>
    </div>
  </div>
</template>
