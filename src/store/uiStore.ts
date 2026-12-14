import { shallowReactive } from 'vue'

/**
 * DOM 要素を持つ UI 状態（リアクティブに深追いさせない）
 * ブロック追加ピッカーは 1 個だけ。どこから開いても同じ部品を使う。
 */
export const pickerState = shallowReactive({
  open: false,
  target: 'root' as string,
  /** 入れる位置（省略で末尾） */
  index: undefined as number | undefined,
  anchor: null as HTMLElement | null,
})

export function openBlockPicker(target: string, anchor: HTMLElement | null, index?: number): void {
  if (pickerState.open && pickerState.target === target && pickerState.anchor === anchor && pickerState.index === index) {
    pickerState.open = false
    return
  }
  pickerState.target = target
  pickerState.index = index
  pickerState.anchor = anchor
  pickerState.open = true
}

export function closeBlockPicker(): void {
  pickerState.open = false
}

export const MOBILE_QUERY = '(max-width: 860px)'

export function isMobileViewport(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches
}

/** 吹き出し（Scratch の「クリックで値を見る」）。同時に 1 個だけ */
export const bubbleState = shallowReactive({
  ownerId: '' as string,
  text: '',
  warn: false,
})

export function showBubble(ownerId: string, text: string, warn = false): void {
  bubbleState.ownerId = ownerId
  bubbleState.text = text
  bubbleState.warn = warn
}

export function hideBubble(): void {
  bubbleState.ownerId = ''
}

export type VarDialogMode = 'create_var' | 'create_list' | 'rename_var' | 'rename_list'

/** Scratch の「変数を作る」「変数名を変更」ダイアログ */
export const varDialogState = shallowReactive({
  open: false,
  mode: 'create_var' as VarDialogMode,
  targetName: '',
  input: '',
})

export function openVarDialog(mode: VarDialogMode, initial = '', targetName = ''): void {
  varDialogState.mode = mode
  varDialogState.targetName = targetName
  varDialogState.input = initial
  varDialogState.open = true
}

export function closeVarDialog(): void {
  varDialogState.open = false
}

// ---------------------------------------------------------------------------
// ブロック欄（パレット）の幅。PC でドラッグして変えられる。null は画面幅ごとの既定値
// ---------------------------------------------------------------------------
const PAL_KEY = 'nozk_blocks_palette_w'
export const PALETTE_MIN = 200

function loadPaletteWidth(): number | null {
  try {
    const v = Number(localStorage.getItem(PAL_KEY))
    return Number.isFinite(v) && v >= PALETTE_MIN ? v : null
  } catch {
    return null
  }
}

export const layoutState = shallowReactive({
  paletteWidth: typeof window !== 'undefined' ? loadPaletteWidth() : null,
  viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1440,
})

/** 表示に使う幅：保存した幅を、いまの画面に収まるように縮めたもの（保存値は変えない） */
export function effectivePaletteWidth(): number | null {
  const w = layoutState.paletteWidth
  return w === null ? null : Math.min(w, paletteMax())
}

/** いちばん広くて画面の半分、かつ作業エリアが 360px は残るように */
export function paletteMax(): number {
  const vw = layoutState.viewportWidth
  return Math.max(PALETTE_MIN, Math.min(720, Math.floor(vw * 0.5), vw - 360 - 360))
}

export function setPaletteWidth(w: number | null): void {
  const v = w === null ? null : Math.round(Math.max(PALETTE_MIN, Math.min(paletteMax(), w)))
  layoutState.paletteWidth = v
  try {
    if (v === null) localStorage.removeItem(PAL_KEY)
    else localStorage.setItem(PAL_KEY, String(v))
  } catch {}
}

// ---------------------------------------------------------------------------
// 作業エリアの拡大率（Scratch の ＋ / − / ＝）。保存して次回も同じに
// ---------------------------------------------------------------------------
const ZOOM_KEY = 'nozk_blocks_zoom'
export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 2
export const ZOOM_STEP = 1.2

function loadZoom(): number {
  try {
    const v = Number(localStorage.getItem(ZOOM_KEY))
    return Number.isFinite(v) && v >= ZOOM_MIN && v <= ZOOM_MAX ? v : 1
  } catch {
    return 1
  }
}

export const zoomState = shallowReactive({
  zoom: typeof window !== 'undefined' ? loadZoom() : 1,
})

export function clampZoom(z: number): number {
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(z * 1000) / 1000))
}

export function saveZoom(z: number): void {
  zoomState.zoom = clampZoom(z)
  try {
    localStorage.setItem(ZOOM_KEY, String(zoomState.zoom))
  } catch {}
}

// ---------------------------------------------------------------------------
// スクリプト（帽子＋その下のブロック）の作業エリア上の位置。帽子をつかんで動かす（Scratch と同じ）
// ブロックの中身（プログラム）とは関係ない見た目だけの値なので、別に保存する
// ---------------------------------------------------------------------------
const SCRIPT_KEY = 'nozk_blocks_script_pos'
/** 左・上へはこれ以上出さない（スクロールで戻れなくなるので） */
export const SCRIPT_MIN = -150

function loadScriptPos(): { x: number; y: number } {
  try {
    const v = JSON.parse(localStorage.getItem(SCRIPT_KEY) ?? 'null')
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) return { x: v.x, y: v.y }
  } catch {}
  return { x: 0, y: 0 }
}

export const scriptState = shallowReactive({
  pos: typeof window !== 'undefined' ? loadScriptPos() : { x: 0, y: 0 },
  moving: false,
})

export function setScriptPos(x: number, y: number, persist = false): void {
  scriptState.pos = { x: Math.round(Math.max(SCRIPT_MIN, x)), y: Math.round(Math.max(SCRIPT_MIN, y)) }
  if (persist) {
    try {
      localStorage.setItem(SCRIPT_KEY, JSON.stringify(scriptState.pos))
    } catch {}
  }
}
