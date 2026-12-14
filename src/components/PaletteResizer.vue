<script setup lang="ts">
import { ref } from 'vue'
import { effectivePaletteWidth, PALETTE_MIN, paletteMax, setPaletteWidth } from '../store/uiStore'

/** ブロック欄の右端のつまみ。ドラッグで幅、ダブルクリックで既定値、←→キーでも動かせる */
const active = ref(false)
let startX = 0
let startW = 0

function currentWidth(el: HTMLElement): number {
  return effectivePaletteWidth() ?? el.parentElement?.getBoundingClientRect().width ?? 280
}

function onPointerDown(ev: PointerEvent) {
  if (ev.button !== 0) return
  const el = ev.currentTarget as HTMLElement
  el.setPointerCapture(ev.pointerId)
  startX = ev.clientX
  startW = currentWidth(el)
  active.value = true
  document.body.classList.add('is-resizing')
}
function onPointerMove(ev: PointerEvent) {
  if (!active.value) return
  setPaletteWidth(startW + (ev.clientX - startX))
}
function onPointerUp(ev: PointerEvent) {
  if (!active.value) return
  ;(ev.currentTarget as HTMLElement).releasePointerCapture?.(ev.pointerId)
  active.value = false
  document.body.classList.remove('is-resizing')
}
function onKey(ev: KeyboardEvent) {
  const el = ev.currentTarget as HTMLElement
  const step = ev.shiftKey ? 40 : 10
  if (ev.key === 'ArrowLeft') setPaletteWidth(currentWidth(el) - step)
  else if (ev.key === 'ArrowRight') setPaletteWidth(currentWidth(el) + step)
  else if (ev.key === 'Home') setPaletteWidth(PALETTE_MIN)
  else if (ev.key === 'End') setPaletteWidth(paletteMax())
  else return
  ev.preventDefault()
}
</script>

<template>
  <div
    class="pal-resizer"
    :class="{ 'is-active': active }"
    role="separator"
    aria-orientation="vertical"
    aria-label="ブロック欄の幅（ドラッグで変更、ダブルクリックで元に戻す）"
    title="ドラッグで幅を変える・ダブルクリックで元に戻す"
    :aria-valuenow="effectivePaletteWidth() ?? undefined"
    :aria-valuemax="paletteMax()"
    :aria-valuemin="PALETTE_MIN"
    tabindex="0"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @lostpointercapture="onPointerUp"
    @dblclick="setPaletteWidth(null)"
    @keydown="onKey"
  />
</template>
