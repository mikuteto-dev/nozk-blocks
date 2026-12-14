<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import FloatMenu from './FloatMenu.vue'

/**
 * プルダウン。OS 標準の選択 UI は使わず、Scratch のように「ブロックの色のメニュー」がその場に開く。
 * variant: '' / round / op = ブロックの中、ui = 画面のフォーム（白いボックス）
 * キーボード：Enter / Space / ↓ で開く、↑↓ で移動、Enter で決定、Esc で閉じる
 */
const props = withDefaults(
  defineProps<{
    value: string
    options: Array<{ value: string; label: string; disabled?: boolean; sep?: boolean }>
    variant?: '' | 'round' | 'op' | 'hat' | 'ui'
    disabled?: boolean
    title?: string
    /** 見た目のラベルを固定したいとき（例:「変更」） */
    display?: string
  }>(),
  { variant: '', disabled: false, title: undefined, display: undefined },
)
const emit = defineEmits<{ (e: 'change', v: string): void }>()

const rootEl = ref<HTMLElement | null>(null)
const open = ref(false)
const active = ref(-1)
const menuWidth = ref(160)
const panelStyle = ref<Record<string, string>>({})

const label = computed(() => props.display ?? props.options.find((o) => o.value === props.value)?.label ?? props.value)
const isBlock = computed(() => props.variant !== 'ui')

function openMenu() {
  if (props.disabled) return
  const el = rootEl.value
  if (!el) return
  menuWidth.value = Math.max(el.offsetWidth, isBlock.value ? 120 : el.offsetWidth)
  if (isBlock.value) {
    // ブロックの色をそのままメニューに（Teleport 先では CSS 変数が継承されないので値を写す）
    const cs = getComputedStyle(el)
    panelStyle.value = {
      '--dd-c1': cs.getPropertyValue('--c1').trim() || '#4C97FF',
      '--dd-c3': cs.getPropertyValue('--c3').trim() || '#3373CC',
    }
  } else {
    panelStyle.value = {}
  }
  active.value = Math.max(0, props.options.findIndex((o) => o.value === props.value))
  open.value = true
  void nextTick(scrollActiveIntoView)
}

function toggle() {
  if (open.value) open.value = false
  else openMenu()
}

function choose(i: number) {
  const o = props.options[i]
  if (!o || o.disabled) return
  open.value = false
  if (o.value !== props.value) emit('change', o.value)
  rootEl.value?.querySelector<HTMLElement>('.dd-btn')?.focus()
}

function move(delta: number) {
  const n = props.options.length
  if (n === 0) return
  let i = active.value
  for (let k = 0; k < n; k++) {
    i = (i + delta + n) % n
    if (!props.options[i].disabled) break
  }
  active.value = i
  void nextTick(scrollActiveIntoView)
}

function scrollActiveIntoView() {
  document.querySelector<HTMLElement>(`.dd-menu [data-dd-idx="${active.value}"]`)?.scrollIntoView({ block: 'nearest' })
}

function onKey(ev: KeyboardEvent) {
  if (!open.value) {
    if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      openMenu()
    }
    return
  }
  if (ev.key === 'ArrowDown') move(1)
  else if (ev.key === 'ArrowUp') move(-1)
  else if (ev.key === 'Home') active.value = props.options.findIndex((o) => !o.disabled)
  else if (ev.key === 'End') active.value = props.options.length - 1
  else if (ev.key === 'Enter' || ev.key === ' ') choose(active.value)
  else if (ev.key === 'Escape' || ev.key === 'Tab') {
    open.value = false
    return
  } else return
  ev.preventDefault()
}
</script>

<template>
  <span
    ref="rootEl"
    class="dd"
    :class="[variant && `dd-${variant}`, { 'is-disabled': disabled, 'is-open': open }]"
    :title="title"
    @pointerdown.stop
  >
    <button
      type="button"
      class="dd-btn"
      :disabled="disabled"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-label="title ? `${title}: ${label}` : label"
      @click.stop="toggle"
      @keydown="onKey"
    >
      <span class="dd-label">{{ label }}</span>
    </button>

    <FloatMenu
      v-if="!disabled"
      :open="open"
      :anchor="rootEl"
      :width="menuWidth"
      no-sheet
      :panel-class="isBlock ? 'dd-menu is-block' : 'dd-menu'"
      :panel-style="panelStyle"
      @close="open = false"
    >
      <div role="listbox" :aria-label="title ?? label" @keydown="onKey">
        <template v-for="(o, i) in options" :key="o.value">
          <div v-if="o.sep" class="dd-sep" role="separator" />
          <button
            type="button"
            role="option"
            class="dd-opt"
            :class="{ 'is-selected': o.value === value, 'is-active': i === active }"
            :aria-selected="o.value === value"
            :disabled="o.disabled"
            :data-dd-idx="i"
            @pointerenter="active = i"
            @click.stop="choose(i)"
          >
            <span class="dd-check" aria-hidden="true">{{ o.value === value ? '✓' : '' }}</span>
            <span class="dd-opt-label">{{ o.label }}</span>
          </button>
        </template>
      </div>
    </FloatMenu>
  </span>
</template>
