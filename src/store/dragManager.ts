import { nextTick, reactive } from 'vue'
import { slotAccepts, type ValueType } from '../core/catalog'
import type { ExprNode, StmtNode } from '../core/ir'
import { applyExprDrop, deleteBlock, insertBlockIntoContainer, moveExistingBlock, type SlotPath } from './studioStore'
import { zoomState } from './uiStore'

/**
 * ドラッグは 2 種類
 * - stmt: 命令ブロック（スタックの「間」に入る）
 * - expr: 値ブロック（ブロックの「穴」にはまる）
 *
 * ゴーストは本物のブロックの DOM を複製したもの（Scratch と同じく、つかんだ位置のまま動く）。
 * タッチは長押しで持ち上げてからドラッグ（スワイプはスクロールのまま）。
 */
type DropKind = 'gap' | 'append' | 'empty' | 'zone'

interface StmtTarget {
  containerId: string
  index: number
  kind: DropKind
  rect: DOMRect
}

export interface DropMarker {
  kind: 'line' | 'box'
  left: number
  top: number
  width: number
  height: number
}

type Payload =
  | { type: 'stmt-new'; create: () => StmtNode }
  | { type: 'stmt-move'; stmtId: string; mode: 'single' | 'stack' }
  | { type: 'expr-new'; create: () => ExprNode; valueType: ValueType; stampOnly?: boolean }
  | { type: 'expr-move'; expr: ExprNode; valueType: ValueType; path: SlotPath; accept: string; stampOnly?: boolean }

export const dragState = reactive({
  active: false,
  /** 長押しで持ち上げた（タッチ） */
  armed: false,
  kind: 'stmt' as 'stmt' | 'expr',
  /** 動かしている元（薄く表示する） */
  sourceStmtId: '' as string,
  sourceSlotKey: '' as string,
  color: '#4C97FF',
  x: 0,
  y: 0,
  overTrash: false,
  marker: null as DropMarker | null,
  slotRect: null as { left: number; top: number; width: number; height: number; hex: boolean } | null,
})

let payload: Payload | null = null
let stmtTargets: StmtTarget[] = []
let slotTarget: { path: SlotPath } | null = null
let stmtMarker: { containerId: string; index: number } | null = null
let canvasRect: DOMRect | null = null
let trashRect: DOMRect | null = null
let ghost: HTMLElement | null = null
let grabDX = 0
let grabDY = 0
let sourceEl: HTMLElement | null = null
let startX = 0
let startY = 0
let pointerType = 'mouse'
let rafId = 0
let longPressTimer: ReturnType<typeof setTimeout> | null = null
let gesture: {
  onTap?: () => void
  onLongPress?: (x: number, y: number) => void
} | null = null
let moved = false

const SCROLL_EDGE = 48
const LONG_PRESS_MS = 500
const MOVE_TOLERANCE = 8

function scrollEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.canvas-scroll')
}

// ---------------------------------------------------------------------------
// ゴースト
// ---------------------------------------------------------------------------
let ghostScale = 1

function makeGhost(el: HTMLElement, x: number, y: number) {
  // 作業エリアの拡大率に合わせる（パレットから出すときも、置いたときの大きさで運ぶ）
  ghostScale = zoomState.zoom
  const rect = el.getBoundingClientRect()
  const nw = el.offsetWidth || rect.width
  const nh = el.offsetHeight || rect.height
  const fx = rect.width ? (x - rect.left) / rect.width : 0
  const fy = rect.height ? (y - rect.top) / rect.height : 0
  grabDX = fx * nw * ghostScale
  grabDY = fy * nh * ghostScale
  const clone = el.cloneNode(true) as HTMLElement
  // 入力欄の値はプロパティなので複製されない → 手で移す
  const srcFields = el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')
  clone.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select').forEach((f, i) => {
    const s = srcFields[i]
    if (!s) return
    if (f instanceof HTMLSelectElement && s instanceof HTMLSelectElement) f.selectedIndex = s.selectedIndex
    else (f as HTMLInputElement).value = (s as HTMLInputElement).value
  })
  clone.classList.remove('is-drag-src', 'flash')
  clone.removeAttribute('data-stmt-id')
  clone.querySelectorAll('[data-stmt-id],[data-drop-container],[data-slot-path]').forEach((n) => {
    n.removeAttribute('data-stmt-id')
    n.removeAttribute('data-drop-container')
    n.removeAttribute('data-slot-path')
  })
  const wrap = document.createElement('div')
  wrap.className = 'drag-ghost'
  wrap.style.width = `${nw}px`
  wrap.style.transformOrigin = '0 0'
  wrap.appendChild(clone)
  document.body.appendChild(wrap)
  ghost = wrap
  moveGhost(x, y)
}

function moveGhost(x: number, y: number) {
  if (ghost) ghost.style.transform = `translate(${x - grabDX}px, ${y - grabDY}px) scale(${ghostScale})`
}

// ---------------------------------------------------------------------------
// 命令ブロックの落とし先
// ---------------------------------------------------------------------------
function snapshot() {
  const sc = scrollEl()
  canvasRect = sc ? sc.getBoundingClientRect() : null
  const pal = document.querySelector<HTMLElement>('.palette-pane')
  trashRect = pal && pal.offsetParent ? pal.getBoundingClientRect() : null
  if (dragState.kind !== 'stmt') return

  const excluded = dragState.sourceStmtId
    ? document.querySelector<HTMLElement>(`.canvas-scroll [data-stmt-id="${dragState.sourceStmtId}"]`)
    : null
  const out: StmtTarget[] = []
  document.querySelectorAll<HTMLElement>('.canvas-scroll [data-drop-container]').forEach((el) => {
    if (excluded && excluded.contains(el)) return
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return
    out.push({
      containerId: el.dataset.dropContainer!,
      index: Number(el.dataset.dropIndex ?? '0'),
      kind: (el.dataset.dropKind as DropKind) ?? 'gap',
      rect,
    })
  })
  stmtTargets = out
}

function inRect(r: DOMRect | null, x: number, y: number, pad = 0): boolean {
  return !!r && x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad
}

/**
 * Scratch と同じく「運んでいるブロックの左上（凹み）」と「つなぎ目」の距離で吸い付かせる。
 * マウスの位置で判定すると、ブロックの真ん中をつかんで左上を口に合わせても入らない。
 */
const SNAP_RADIUS = 48 // 画面上の px（拡大率に合わせて下で調整）

function pickStmt(x: number, y: number) {
  stmtMarker = null
  dragState.marker = null
  // 作業エリアの外（パレット上など）では吸い付かない
  if (!inRect(canvasRect, x, y)) return
  const cx = x - grabDX
  const cy = y - grabDY
  let best: StmtTarget | null = null
  let bestScore = Infinity
  for (const t of stmtTargets) {
    const r = t.rect
    let d: number
    if (t.kind === 'zone') {
      // 仮置きエリア：左上かマウスが中に入っていれば
      if (!inRect(r, cx, cy) && !inRect(r, x, y)) continue
      d = SNAP_RADIUS - 1
    } else {
      // つなぎ目：間ならその線の左端、空の口なら口の左上
      const tx = r.left
      const ty = t.kind === 'empty' ? r.top : r.top + r.height / 2
      d = Math.hypot(cx - tx, cy - ty)
      if (d > SNAP_RADIUS * Math.max(0.75, zoomState.zoom)) continue
    }
    if (d < bestScore) {
      bestScore = d
      best = t
    }
  }
  if (!best) return
  stmtMarker = { containerId: best.containerId, index: best.index }
  const r = best.rect
  dragState.marker =
    best.kind === 'empty' || best.kind === 'zone'
      ? { kind: 'box', left: r.left, top: r.top, width: Math.max(r.width, 120), height: Math.max(r.height, 20) }
      : { kind: 'line', left: r.left, top: r.top + r.height / 2, width: Math.max(140, Math.min(r.width, 280)), height: 0 }
}

// ---------------------------------------------------------------------------
// 値ブロックの落とし先（ゴーストの左端の点の下にある穴）
// ---------------------------------------------------------------------------
function pickSlot(x: number, y: number) {
  slotTarget = null
  dragState.slotRect = null
  if (!payload || (payload.type !== 'expr-new' && payload.type !== 'expr-move')) return
  const gx = x - grabDX + 10
  const gy = ghost ? y - grabDY + (ghost.offsetHeight * ghostScale) / 2 : y
  const probe = [document.elementFromPoint(gx, gy), document.elementFromPoint(x, y)]
  for (const start of probe) {
    let el = start?.closest<HTMLElement>('.canvas-scroll [data-slot-path]') ?? null
    while (el) {
      const inSource = sourceEl && (sourceEl === el || sourceEl.contains(el))
      const accept = (el.dataset.slotAccept ?? 'any') as ValueType
      const stampOk = !payload.stampOnly || el.dataset.slotStamp === '1'
      const playerOk = el.dataset.slotPlayer !== '1' || isPlayerValue(payload)
      if (!inSource && stampOk && playerOk && slotAccepts(accept, payload.valueType)) {
        const r = el.getBoundingClientRect()
        slotTarget = { path: JSON.parse(el.dataset.slotPath!) }
        dragState.slotRect = { left: r.left, top: r.top, width: r.width, height: r.height, hex: el.dataset.slotHex === '1' }
        return
      }
      el = el.parentElement?.closest<HTMLElement>('.canvas-scroll [data-slot-path]') ?? null
    }
  }
}

/** 放送の「プレイヤー名」の穴に入れてよい値（Nozk は実在プレイヤー名以外を invalid_value にする） */
function isPlayerValue(p: Payload): boolean {
  const e = p.type === 'expr-move' ? p.expr : p.type === 'expr-new' ? p.create() : null
  if (!e) return false
  return (e.kind === 'event_field' && e.field === 'customer_name') || e.kind === 'form_field' || e.kind === 'prop_get' || e.kind === 'var_ref' || e.kind === 'raw_js_expr'
}

function update() {
  const isMove = payload?.type === 'stmt-move' || payload?.type === 'expr-move'
  dragState.overTrash = isMove && inRect(trashRect, dragState.x, dragState.y)
  if (dragState.overTrash) {
    dragState.marker = null
    dragState.slotRect = null
    stmtMarker = null
    slotTarget = null
  } else if (dragState.kind === 'stmt') pickStmt(dragState.x, dragState.y)
  else pickSlot(dragState.x, dragState.y)
  ghost?.classList.toggle('is-trash', dragState.overTrash)
}

/** 端に寄せたら作業エリアを自動スクロール */
function autoScrollLoop() {
  rafId = 0
  if (!dragState.active) return
  const sc = scrollEl()
  if (sc && canvasRect && dragState.x >= canvasRect.left && dragState.x <= canvasRect.right) {
    let dy = 0
    if (dragState.y < canvasRect.top + SCROLL_EDGE) dy = -Math.ceil((canvasRect.top + SCROLL_EDGE - dragState.y) / 4)
    else if (dragState.y > canvasRect.bottom - SCROLL_EDGE) dy = Math.ceil((dragState.y - (canvasRect.bottom - SCROLL_EDGE)) / 4)
    if (dy !== 0) {
      const before = sc.scrollTop
      sc.scrollTop += dy
      if (sc.scrollTop !== before) {
        snapshot()
        update()
      }
    }
  }
  rafId = requestAnimationFrame(autoScrollLoop)
}

// ---------------------------------------------------------------------------
// イベント
// ---------------------------------------------------------------------------
function onPointerMove(ev: PointerEvent) {
  const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY)
  if (!dragState.active) {
    if (pointerType === 'mouse') {
      if (dist < 5) return
      void activate(ev.clientX, ev.clientY)
    } else {
      // タッチも少し動かしたらすぐドラッグ（ブロックの上は touch-action: none なのでスクロールとぶつからない。
      // 何もないところを触ったときだけスクロール。Scratch のタブレットと同じ）
      if (dist < MOVE_TOLERANCE) return
      void activate(ev.clientX, ev.clientY)
    }
  }
  moved = true
  ev.preventDefault()
  dragState.x = ev.clientX
  dragState.y = ev.clientY
  moveGhost(ev.clientX, ev.clientY)
  update()
}

/** ドラッグ中はスクロールさせない */
function onTouchMove(ev: TouchEvent) {
  if (dragState.armed || dragState.active) ev.preventDefault()
}

function onScroll() {
  if (!dragState.active) return
  snapshot()
  update()
}

function onKey(ev: KeyboardEvent) {
  if (ev.key === 'Escape') cancelDrag()
}

function listen() {
  window.addEventListener('pointermove', onPointerMove, { passive: false })
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', cancelDrag)
  window.addEventListener('touchmove', onTouchMove, { passive: false })
  window.addEventListener('blur', cancelDrag)
  window.addEventListener('keydown', onKey)
  window.addEventListener('scroll', onScroll, true)
}

function unlisten() {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', cancelDrag)
  window.removeEventListener('touchmove', onTouchMove)
  window.removeEventListener('blur', cancelDrag)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('scroll', onScroll, true)
}

/** 何があっても見た目を元に戻す（残留防止） */
function reset() {
  unlisten()
  if (longPressTimer) clearTimeout(longPressTimer)
  longPressTimer = null
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
  ghost?.remove()
  ghost = null
  sourceEl?.classList.remove('is-lifted')
  sourceEl = null
  document.body.classList.remove('is-dragging')
  dragState.active = false
  dragState.armed = false
  dragState.marker = null
  dragState.slotRect = null
  dragState.sourceStmtId = ''
  dragState.sourceSlotKey = ''
  dragState.overTrash = false
  payload = null
  gesture = null
  stmtTargets = []
  stmtMarker = null
  slotTarget = null
  canvasRect = null
  trashRect = null
  moved = false
}

export function cancelDrag() {
  reset()
}

function onPointerUp(ev: PointerEvent) {
  if (!dragState.active) {
    const g = gesture
    const wasArmed = dragState.armed
    reset()
    if (wasArmed) g?.onLongPress?.(ev.clientX, ev.clientY)
    else g?.onTap?.()
    return
  }
  const p = payload
  const trash = dragState.overTrash
  const sm = stmtMarker
  const st = slotTarget
  const didMove = moved
  reset()
  if (!p || !didMove) return

  if (p.type === 'stmt-move') {
    if (trash) deleteBlock(p.stmtId, p.mode)
    else if (sm) moveExistingBlock(p.stmtId, sm.containerId, sm.index, p.mode)
  } else if (p.type === 'stmt-new') {
    if (sm) insertBlockIntoContainer(p.create(), sm.containerId, sm.index)
  } else if (p.type === 'expr-move') {
    if (trash) applyExprDrop({ expr: p.expr, from: { path: p.path, accept: p.accept } })
    else if (st) applyExprDrop({ expr: p.expr, from: { path: p.path, accept: p.accept }, to: st.path })
  } else if (p.type === 'expr-new') {
    if (st) applyExprDrop({ expr: p.create(), to: st.path })
  }
}

async function activate(x: number, y: number) {
  if (!payload || !sourceEl) return
  if (longPressTimer) clearTimeout(longPressTimer)
  longPressTimer = null
  dragState.x = x
  dragState.y = y
  dragState.active = true
  document.body.classList.add('is-dragging')
  makeGhost(sourceEl, startX, startY)
  moveGhost(x, y)
  if (payload.type === 'stmt-move') dragState.sourceStmtId = payload.stmtId
  if (payload.type === 'expr-move') dragState.sourceSlotKey = JSON.stringify(payload.path)
  // 仮置きエリアなどドラッグ開始で現れる枠があるので、描画後に位置を取る
  await nextTick()
  if (!dragState.active) return
  snapshot()
  update()
  if (!rafId) rafId = requestAnimationFrame(autoScrollLoop)
}

function begin(
  ev: PointerEvent,
  el: HTMLElement,
  p: Payload,
  color: string,
  g: { onTap?: () => void; onLongPress?: (x: number, y: number) => void } | null,
) {
  if (ev.button !== 0) return
  reset()
  payload = p
  gesture = g
  sourceEl = el
  pointerType = ev.pointerType || 'mouse'
  startX = ev.clientX
  startY = ev.clientY
  dragState.kind = p.type.startsWith('expr') ? 'expr' : 'stmt'
  dragState.color = color
  listen()
  if (pointerType !== 'mouse') {
    // 動かさずに長押し → 離したらメニュー（動かせばそのままドラッグ）
    longPressTimer = setTimeout(() => {
      longPressTimer = null
      dragState.armed = true
      sourceEl?.classList.add('is-lifted')
      navigator.vibrate?.(10)
    }, LONG_PRESS_MS)
  }
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------
export function beginPaletteDrag(ev: PointerEvent, el: HTMLElement, create: () => StmtNode, color: string) {
  if (ev.pointerType !== 'mouse') return
  begin(ev, el, { type: 'stmt-new', create }, color, null)
}

export function beginPaletteExprDrag(
  ev: PointerEvent,
  el: HTMLElement,
  create: () => ExprNode,
  valueType: ValueType,
  color: string,
  stampOnly?: boolean,
) {
  if (ev.pointerType !== 'mouse') return
  begin(ev, el, { type: 'expr-new', create, valueType, stampOnly }, color, null)
}

export function beginBlockGesture(
  ev: PointerEvent,
  el: HTMLElement,
  opts: {
    stmtId: string
    color: string
    mode?: 'single' | 'stack'
    onTap?: () => void
    onLongPress?: (x: number, y: number) => void
  },
) {
  begin(ev, el, { type: 'stmt-move', stmtId: opts.stmtId, mode: opts.mode ?? 'single' }, opts.color, opts)
}

export function beginExprGesture(
  ev: PointerEvent,
  el: HTMLElement,
  opts: {
    expr: ExprNode
    valueType: ValueType
    path: SlotPath
    accept: string
    color: string
    stampOnly?: boolean
    onTap?: () => void
    onLongPress?: (x: number, y: number) => void
  },
) {
  begin(
    ev,
    el,
    { type: 'expr-move', expr: opts.expr, valueType: opts.valueType, path: opts.path, accept: opts.accept, stampOnly: opts.stampOnly },
    opts.color,
    opts,
  )
}
