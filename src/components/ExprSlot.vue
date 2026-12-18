<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  categoryForExpr,
  categoryMeta,
  exprOutputType,
  slotAccepts,
  visibleReporters,
  type ValueType,
} from '../core/catalog'
import {
  EVENT_FIELD_META,
  evField,
  numLit,
  strLit,
  type BinaryOperator,
  type ExprNode,
  type MarketMethodKind,
  type MathFnKind,
} from '../core/ir'
import { evalExpr, show } from '../core/preview'
import { hexPath } from '../core/shapes'
import { beginExprGesture, dragState } from '../store/dragManager'
import {
  activeEvents,
  buildPreviewContext,
  declaredLists,
  declaredVars,
  deleteVariable,
  emptyValueFor,
  prepareNewExpr,
  studioState,
  type SlotPath,
} from '../store/studioStore'
import { openVarDialog } from '../store/uiStore'
import DropDown from './DropDown.vue'
import FloatMenu from './FloatMenu.vue'
import { fitWidth } from './textWidth'
import { useResize } from './useResize'

defineOptions({ name: 'ExprSlot' })

export type SlotType = ValueType

const props = withDefaults(
  defineProps<{
    expr: ExprNode
    accept?: SlotType
    insideStamp?: boolean
    choiceOptions?: string[]
    choiceLabels?: Record<string, string>
    playerOnly?: boolean
    path?: SlotPath
    readonly?: boolean
  }>(),
  { accept: 'any', readonly: false },
)

const emit = defineEmits<{
  (e: 'update', next: ExprNode, debounced?: boolean): void
}>()

const rootEl = ref<HTMLElement | null>(null)
const menuOpen = ref(false)
const menuPoint = ref<{ x: number; y: number } | null>(null)
const litFocused = ref(false)
const numDraft = ref<string | null>(null)

const isLiteral = computed(
  () => props.expr.kind === 'num_lit' || props.expr.kind === 'str_lit',
)
const isEmptyHole = computed(
  () => props.accept === 'bool' && props.expr.kind === 'bool_lit' && props.expr.value === false,
)
const outType = computed(() => exprOutputType(props.expr))
const isHex = computed(() => isEmptyHole.value || outType.value === 'bool')
const cat = computed(() => categoryMeta(categoryForExpr(props.expr)))
const vars = computed(() =>
  isLiteral.value || isEmptyHole.value
    ? {}
    : { '--c1': cat.value.color, '--c2': cat.value.color2, '--c3': cat.value.color3, '--hole': cat.value.color3 },
)
const pathJson = computed(() => (props.path ? JSON.stringify(props.path) : undefined))
const isDragSrc = computed(() => !!pathJson.value && dragState.active && dragState.sourceSlotKey === pathJson.value)

const size = ref({ w: 0, h: 0 })
useResize(
  () => [isHex.value ? rootEl.value : null],
  () => {
    const el = rootEl.value
    if (!el || !isHex.value) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    if (w !== size.value.w || h !== size.value.h) size.value = { w, h }
  },
)
const hexD = computed(() => (size.value.w ? hexPath(size.value.w, size.value.h) : ''))

const ARITH: BinaryOperator[] = ['+', '-', '*', '/']
const CMP: BinaryOperator[] = ['>=', '>', '<=', '<', '===', '!==']
const LOGIC: BinaryOperator[] = ['&&', '||']
const OP_LABEL: Record<BinaryOperator, string> = {
  '+': '＋', '-': '−', '*': '×', '/': '÷', '%': 'の余り',
  '===': '＝', '!==': '≠', '>=': '≥', '<=': '≤', '>': '＞', '<': '＜',
  '&&': 'かつ', '||': 'または', '??': 'が無ければ',
}
const SCOPE_OPTS = [{ value: 'customer', label: '客メモ' }, { value: 'shop', label: '店メモ' }]
const BOOL_OPTS = [{ value: 'true', label: 'はい' }, { value: 'false', label: 'いいえ' }]
const NULL_OPTS = [{ value: 'empty', label: 'が未設定' }, { value: 'set', label: 'が設定済み' }]
const SORT_OPTS = [
  { value: 'asc', label: '小さい順' },
  { value: 'desc', label: '大きい順' },
  { value: 'lex', label: '文字順' },
]
const MARKET_OPTS: Array<{ value: MarketMethodKind; label: string }> = [
  { value: 'get', label: '市場価格' },
  { value: 'auction', label: '出品詳細' },
  { value: 'auctionHistory', label: '過去の落札' },
  { value: 'auctions', label: '出品一覧' },
  { value: 'decrees', label: '布告一覧' },
]
const FORM_SUB_OPTS = [
  { value: '', label: '値' },
  { value: 'id', label: '顧客ID' },
  { value: 'name', label: '名前' },
]

const opOpts = (op: BinaryOperator) => opGroup(op).map((o) => ({ value: o, label: OP_LABEL[o] }))
const fnOpts = (fn: MathFnKind) => (PAIR_FNS.includes(fn) ? PAIR_FNS : UNARY_FNS).map((f) => ({ value: f, label: FN_LABEL[f] }))
function attrOpts(cur: string) {
  const opts = studioState.shopEnv.attrs.map((a) => ({ value: a.key, label: a.name }))
  if (!studioState.shopEnv.attrs.some((a) => a.key === cur)) opts.push({ value: cur, label: cur })
  return opts
}
function formKeyOpts(cur: string) {
  const seen = new Set<string>()
  const opts: Array<{ value: string; label: string }> = []
  for (const f of studioState.shopEnv.forms ?? []) {
    for (const fd of f.fields) {
      if (!seen.has(fd.key)) {
        seen.add(fd.key)
        opts.push({ value: fd.key, label: `${fd.label} (${fd.key})` })
      }
    }
  }
  if (cur && !seen.has(cur)) opts.push({ value: cur, label: cur })
  return opts
}

const ACT_CREATE = '\0create'
const ACT_RENAME = '\0rename'
const ACT_DELETE = '\0delete'
function listOpts(cur: string) {
  const opts: Array<{ value: string; label: string; sep?: boolean }> = declaredLists.value.map((n) => ({ value: n, label: n }))
  if (cur && !declaredLists.value.includes(cur)) opts.push({ value: cur, label: cur })
  opts.push({ value: ACT_CREATE, label: '新しいリストを作る…', sep: opts.length > 0 })
  if (declaredLists.value.includes(cur)) {
    opts.push({ value: ACT_RENAME, label: 'リスト名を変更…' })
    opts.push({ value: ACT_DELETE, label: `リスト「${cur}」を削除` })
  }
  return opts
}
function onListPick(next: string) {
  const cur = String((props.expr as any).name ?? '')
  if (next === ACT_CREATE) openVarDialog('create_list')
  else if (next === ACT_RENAME) openVarDialog('rename_list', cur, cur)
  else if (next === ACT_DELETE) deleteVariable(cur, 'list')
  else patch({ name: next })
}

const choiceOpts = computed(() => {
  const opts = (props.choiceOptions ?? []).map((o) => ({ value: o, label: props.choiceLabels?.[o] ?? o }))
  const cur = props.expr.kind === 'str_lit' ? props.expr.value : ''
  if (!props.choiceOptions?.includes(cur)) {
    const lbl = (cur && props.choiceLabels?.[cur.toUpperCase()]) ?? (cur || '（えらぶ）')
    opts.push({ value: cur, label: lbl })
  }
  return opts
})

function opGroup(op: BinaryOperator): BinaryOperator[] {
  if (ARITH.includes(op)) return ARITH
  if (CMP.includes(op)) return CMP
  if (LOGIC.includes(op)) return LOGIC
  return ['??']
}
function operandType(op: BinaryOperator): SlotType {
  if (ARITH.includes(op) || op === '%') return 'num'
  if (LOGIC.includes(op)) return 'bool'
  if (CMP.includes(op)) return 'value'
  return 'any'
}
const UNARY_FNS: MathFnKind[] = ['floor', 'ceil', 'round', 'abs']
const PAIR_FNS: MathFnKind[] = ['min', 'max']
const FN_LABEL: Record<MathFnKind, string> = {
  floor: '切り捨て', ceil: '切り上げ', round: '四捨五入', abs: '絶対値', min: '小さい方', max: '大きい方',
}

function patch(fields: Record<string, unknown>, debounced = false) {
  emit('update', { ...(props.expr as any), ...fields } as ExprNode, debounced)
}
function patchItem(field: 'args' | 'parts' | 'items', idx: number, val: ExprNode, debounced = false) {
  const arr = [...((props.expr as any)[field] as ExprNode[])]
  arr[idx] = val
  patch({ [field]: arr }, debounced)
}
function patchObjEntryKey(idx: number, nextKey: string) {
  if (props.expr.kind !== 'obj_lit') return
  const entries = props.expr.entries.map((en, i) => (i === idx ? { ...en, key: nextKey } : en))
  patch({ entries }, true)
}
function patchObjEntryVal(idx: number, nextVal: ExprNode, debounced = false) {
  if (props.expr.kind !== 'obj_lit') return
  const entries = props.expr.entries.map((en, i) => (i === idx ? { ...en, value: nextVal } : en))
  patch({ entries }, debounced)
}
function addObjEntry() {
  if (props.expr.kind !== 'obj_lit') return
  const n = props.expr.entries.length + 1
  patch({ entries: [...props.expr.entries, { key: `key${n}`, value: numLit(0) }] })
}
function popObjEntry() {
  if (props.expr.kind !== 'obj_lit') return
  patch({ entries: props.expr.entries.slice(0, -1) })
}
function addListLitItem() {
  if (props.expr.kind !== 'list_lit') return
  patch({ items: [...props.expr.items, strLit('')] })
}
function popListLitItem() {
  if (props.expr.kind !== 'list_lit') return
  patch({ items: props.expr.items.slice(0, -1) })
}
function onMarketMethodChange(next: string) {
  const method = next as MarketMethodKind
  if (method === 'get') emit('update', { kind: 'market_call', method, item: strLit('diamond') })
  else if (method === 'auction') emit('update', { kind: 'market_call', method, lotId: evField('lot_id') })
  else if (method === 'auctionHistory') emit('update', { kind: 'market_call', method, item: evField('item_id'), days: numLit(14) })
  else if (method === 'auctions') emit('update', { kind: 'market_call', method, item: strLit('diamond') })
  else emit('update', { kind: 'market_call', method: 'decrees' })
}
const RADIX_OPTS = [
  { value: '10', label: '10進数' },
  { value: '16', label: '16進数' },
  { value: '2', label: '2進数' },
]

function toggleSliceEnd(add: boolean) {
  if (props.expr.kind !== 'str_slice') return
  const copy: any = { ...props.expr }
  if (add) copy.end = numLit(4)
  else delete copy.end
  emit('update', copy)
}
function onFormSubChange(v: string) {
  if (props.expr.kind !== 'form_field') return
  const next: ExprNode = v === 'id' || v === 'name'
    ? { kind: 'form_field', key: props.expr.key, subfield: v }
    : { kind: 'form_field', key: props.expr.key }
  emit('update', next)
}
function changeFn(fn: MathFnKind) {
  if (props.expr.kind !== 'math_fn') return
  let args = [...props.expr.args]
  if (PAIR_FNS.includes(fn) && args.length < 2) args = [args[0] ?? numLit(0), numLit(1000)]
  if (UNARY_FNS.includes(fn) && args.length > 1) args = args.slice(0, 1)
  emit('update', { kind: 'math_fn', fn, args })
}
function normalizeNumText(raw: string): string {
  return raw
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[ー−－―]/g, '-')
    .replace(/[．。]/g, '.')
    .trim()
}
function onNumberFocus() {
  litFocused.value = true
  numDraft.value = props.expr.kind === 'num_lit' ? String(props.expr.value) : '0'
}
function onNumberInput(raw: string) {
  numDraft.value = raw
  const norm = normalizeNumText(raw)
  if (!norm || norm === '-' || norm === '.' || norm === '-.' || norm.endsWith('.')) return
  const n = Number(norm)
  if (Number.isFinite(n)) emit('update', numLit(n), true)
}
function onNumberBlur() {
  const raw = numDraft.value
  litFocused.value = false
  numDraft.value = null
  if (raw === null || props.expr.kind !== 'num_lit') return
  const norm = normalizeNumText(raw)
  const n = norm ? Number(norm) : 0
  const finalVal = Number.isFinite(n) ? n : 0
  if (finalVal !== props.expr.value) emit('update', numLit(finalVal), false)
}

const varSwitchTargets = computed(() => {
  if (props.expr.kind !== 'var_ref') return []
  return [...declaredVars.value, ...declaredLists.value.filter((l) => !declaredVars.value.includes(l))]
})
function switchVarRef(name: string) {
  menuOpen.value = false
  emit('update', { kind: 'var_ref', name }, false)
}
function renameCurrentVarRef() {
  if (props.expr.kind !== 'var_ref') return
  const cur = props.expr.name
  const isList = !declaredVars.value.includes(cur) && declaredLists.value.includes(cur)
  menuOpen.value = false
  openVarDialog(isList ? 'rename_list' : 'rename_var', cur, cur)
}
function createVarFromSlot() {
  menuOpen.value = false
  openVarDialog('create_var')
}
const childPath = (...keys: Array<string | number>) => (props.path ? [...props.path, ...keys] : undefined)

function textWidth(s: string, min: number): string {
  return fitWidth(s, min)
}
function inlineWidth(s: string, min: number): string {
  return fitWidth(s, min, { inline: true })
}
function varWidth(s: string, min: number): string {
  return fitWidth(s, min, { weight: 600, pad: 12 })
}

function onPointerDown(ev: PointerEvent) {
  if (props.readonly) return
  if (isLiteral.value || isEmptyHole.value) return
  ev.stopPropagation()
  if (!props.path) return
  beginExprGesture(ev, rootEl.value!, {
    expr: props.expr,
    valueType: outType.value,
    path: props.path,
    accept: props.accept,
    color: cat.value.color,
    stampOnly: props.expr.kind === 'stamp_metric',
    onTap: () => openMenu(),
    onLongPress: (x, y) => openMenu({ x, y }),
  })
}

function openMenu(point?: { x: number; y: number }) {
  if (props.readonly) return
  menuPoint.value = point ?? null
  menuOpen.value = true
}

const currentValue = computed(() => {
  if (!menuOpen.value || isLiteral.value || isEmptyHole.value) return null
  const v = evalExpr(props.expr, buildPreviewContext())
  return show(v)
})

const PLAYER_OK = new Set(['rp_customer_name', 'rp_form_field', 'rp_prop_get', 'rp_var', 'rp_js'])
const choices = computed(() => {
  const mode = studioState.paletteMode
  const lits: Array<{ id: string; label: string; make: () => ExprNode; hex: boolean; color?: string }> = []
  if (slotAccepts(props.accept, 'num') && props.accept !== 'bool') lits.push({ id: 'lit_num', label: '数を入力', make: () => numLit(0), hex: false })
  if (slotAccepts(props.accept, 'text') && props.accept !== 'num' && props.accept !== 'bool')
    lits.push({ id: 'lit_text', label: '文字を入力', make: () => strLit(''), hex: false })
  if (props.accept === 'bool' || props.accept === 'any')
    lits.push({ id: 'lit_bool', label: 'はい', make: () => ({ kind: 'bool_lit', value: true }), hex: true, color: '#59C059' })

  const groups: Array<{ label: string; color: string; color3: string; items: Array<{ id: string; label: string; make: () => ExprNode; hex: boolean }> }> = []
  const byCat = new Map<string, (typeof groups)[number]>()
  for (const t of visibleReporters(
    mode,
    undefined,
    declaredVars.value,
    declaredLists.value,
    activeEvents.value,
    Boolean(studioState.shopEnv.casinoLicensed),
  )) {
    if (t.stampOnly && !props.insideStamp) continue
    const isPlayerVar = t.id === 'rp_var' || t.id.startsWith('rp_var:') || t.id.startsWith('rp_list_get')
    if (props.playerOnly && !PLAYER_OK.has(t.id) && !isPlayerVar) continue
    const sample = t.create()
    const vt = exprOutputType(sample)
    if (!slotAccepts(props.accept, vt)) continue
    const meta = categoryMeta(t.category)
    let g = byCat.get(t.category)
    if (!g) {
      g = { label: meta.label, color: meta.color, color3: meta.color3, items: [] }
      byCat.set(t.category, g)
      groups.push(g)
    }
    g.items.push({ id: t.id, label: menuLabel(sample, t.label), make: t.create, hex: vt === 'bool' })
  }
  if (props.accept === 'bool') groups.sort((a, b) => Number(b.items.some((i) => i.hex)) - Number(a.items.some((i) => i.hex)))
  return { lits, groups }
})

function menuLabel(e: ExprNode, fallback: string): string {
  switch (e.kind) {
    case 'binary':
      if (e.op === '%' && e.left.kind === 'parse_int') return fallback
      return e.op === '%' ? '□ を □ で割った余り' : `□ ${OP_LABEL[e.op]} □`
    case 'parse_int':
      return '□ を整数にする'
    case 'is_integer':
      return '□ が整数'
    case 'arg_field':
      return '引数 □'
    case 'unary':
      return e.op === '!' ? '◇ ではない' : '− □'
    case 'math_fn':
      return PAIR_FNS.includes(e.fn) ? '□ と □ の小さい方' : '切り捨て □'
    case 'is_multiple':
      return '□ が □ の倍数'
    case 'in_range':
      return '□ が □〜□ の間'
    case 'is_null':
      return '□ が未設定'
    case 'text_join':
      return '□ と □ をつなげる'
    case 'record_get':
      return e.scope === 'shop' ? '店メモ' : '客メモ'
    case 'list_get':
      return `リスト ${e.name} の □ 番目`
    case 'list_index_of':
      return `リスト ${e.name} 中の □ の場所`
    case 'list_length':
      return `リスト ${e.name} の長さ`
    case 'list_contains':
      return `リスト ${e.name} に □ が含まれる`
    default:
      return fallback
  }
}

function pick(make: () => ExprNode) {
  menuOpen.value = false
  emit('update', prepareNewExpr(make()), false)
}

function removeValue() {
  menuOpen.value = false
  emit('update', emptyValueFor(props.accept), false)
}
</script>

<template>
  <span
    ref="rootEl"
    class="rp"
    :class="{
      'is-lit': isLiteral,
      'is-hole': isEmptyHole,
      'is-hex': isHex && !isEmptyHole,
      'is-round': !isHex && !isLiteral,
      'is-drag-src': isDragSrc,
      'is-readonly': readonly,
    }"
    :style="vars"
    :data-slot-path="readonly ? undefined : pathJson"
    :data-slot-accept="accept"
    :data-slot-stamp="insideStamp ? '1' : '0'"
    :data-slot-hex="accept === 'bool' ? '1' : '0'"
    :data-slot-player="playerOnly ? '1' : undefined"
    @pointerdown="onPointerDown"
    @contextmenu.prevent.stop="openMenu({ x: $event.clientX, y: $event.clientY })"
  >
    <svg v-if="isHex && hexD" class="rp-shape" :width="size.w" :height="size.h" aria-hidden="true">
      <path :d="hexD" />
    </svg>

    <template v-if="isEmptyHole">
      <button v-if="!readonly" type="button" class="hole-hit" aria-label="条件を選ぶ" @pointerdown.stop @click.stop="openMenu()" />
    </template>

    <template v-else-if="expr.kind === 'str_lit' && choiceOptions && choiceOptions.length > 0">
      <DropDown variant="round" :value="expr.value" :options="choiceOpts" :disabled="readonly" @change="(v) => emit('update', strLit(v))" />
    </template>

    <template v-else-if="isLiteral">
      <span v-if="readonly" class="lit-text">{{ expr.kind === 'num_lit' ? expr.value : (expr as any).value }}</span>
      <input
        v-else-if="expr.kind === 'num_lit'"
        type="text"
        class="lit-input num"
        :style="{ width: fitWidth(numDraft ?? String(expr.value), 14, { tabular: true }) }"
        :value="numDraft ?? expr.value"
        @pointerdown.stop
        @focus="onNumberFocus"
        @blur="onNumberBlur"
        @input="onNumberInput(($event.target as HTMLInputElement).value)"
      />
      <input
        v-else-if="expr.kind === 'str_lit'"
        type="text"
        class="lit-input"
        :style="{ width: textWidth(expr.value, 14) }"
        :value="expr.value"
        @pointerdown.stop
        @focus="litFocused = true"
        @blur="litFocused = false"
        @input="emit('update', strLit(($event.target as HTMLInputElement).value), true)"
      />
      <button
        v-if="litFocused && !readonly"
        type="button"
        class="lit-more"
        title="別の値ブロックにする"
        aria-label="別の値ブロックにする"
        @pointerdown.prevent.stop
        @click.stop="openMenu()"
      >▾</button>
    </template>

    <template v-else-if="expr.kind === 'bool_lit'">
      <DropDown :value="expr.value ? 'true' : 'false'" :options="BOOL_OPTS" :disabled="readonly" @change="(v) => emit('update', { kind: 'bool_lit', value: v === 'true' })" />
    </template>

    <template v-else-if="expr.kind === 'null_lit'">
      <span class="rp-t">空</span>
    </template>

    <template v-else-if="expr.kind === 'event_field'">
      <span class="rp-t">{{ EVENT_FIELD_META[expr.field]?.shortLabel ?? expr.field }}</span>
    </template>

    <template v-else-if="expr.kind === 'form_field'">
      <span class="rp-t">フォーム</span>
      <DropDown
        v-if="(studioState.shopEnv.forms?.length ?? 0) > 0 && formKeyOpts(expr.key).length > 0"
        :value="expr.key"
        :options="formKeyOpts(expr.key)"
        :disabled="readonly"
        @change="(v) => patch({ key: v })"
      />
      <input
        v-else
        type="text"
        class="lit lit-inline"
        :disabled="readonly"
        :style="{ width: inlineWidth(expr.key, 38) }"
        :value="expr.key"
        @pointerdown.stop
        @input="patch({ key: ($event.target as HTMLInputElement).value }, true)"
      />
      <DropDown
        v-if="!readonly || expr.subfield"
        :value="expr.subfield ?? ''"
        :options="FORM_SUB_OPTS"
        :disabled="readonly"
        @change="onFormSubChange"
      />
    </template>

    <template v-else-if="expr.kind === 'arg_field'">
      <span class="rp-t">引数</span>
      <input
        type="text"
        class="lit lit-inline"
        :disabled="readonly"
        :style="{ width: inlineWidth(expr.key, 34) }"
        :value="expr.key"
        @pointerdown.stop
        @input="patch({ key: ($event.target as HTMLInputElement).value }, true)"
      />
    </template>

    <template v-else-if="expr.kind === 'market_call'">
      <DropDown :value="expr.method" :options="MARKET_OPTS" :disabled="readonly" @change="onMarketMethodChange" />
      <template v-if="expr.method === 'get'">
        <ExprSlot :expr="expr.item ?? strLit('diamond')" accept="text" :readonly="readonly" :path="childPath('item')" @update="(v, d) => patch({ item: v }, d)" />
      </template>
      <template v-else-if="expr.method === 'auction'">
        <span class="rp-t">ID</span>
        <ExprSlot :expr="expr.lotId ?? evField('lot_id')" accept="text" :readonly="readonly" :path="childPath('lotId')" @update="(v, d) => patch({ lotId: v }, d)" />
      </template>
      <template v-else-if="expr.method === 'auctionHistory'">
        <ExprSlot :expr="expr.item ?? evField('item_id')" accept="text" :readonly="readonly" :path="childPath('item')" @update="(v, d) => patch({ item: v }, d)" />
        <template v-if="expr.days">
          <span class="rp-t">日数</span>
          <ExprSlot :expr="expr.days" accept="num" :readonly="readonly" :path="childPath('days')" @update="(v, d) => patch({ days: v }, d)" />
        </template>
        <template v-if="expr.limit">
          <span class="rp-t">件数</span>
          <ExprSlot :expr="expr.limit" accept="num" :readonly="readonly" :path="childPath('limit')" @update="(v, d) => patch({ limit: v }, d)" />
        </template>
      </template>
      <template v-else-if="expr.method === 'auctions'">
        <template v-if="expr.item">
          <ExprSlot :expr="expr.item" accept="text" :readonly="readonly" :path="childPath('item')" @update="(v, d) => patch({ item: v }, d)" />
        </template>
        <template v-if="expr.limit">
          <span class="rp-t">件数</span>
          <ExprSlot :expr="expr.limit" accept="num" :readonly="readonly" :path="childPath('limit')" @update="(v, d) => patch({ limit: v }, d)" />
        </template>
      </template>
    </template>

    <template v-else-if="expr.kind === 'stamp_metric'">
      <span class="rp-t">{{ expr.metric === 'current' ? 'いまのスタンプ数' : '満タンまでの残り' }}</span>
    </template>

    <template v-else-if="expr.kind === 'record_get'">
      <DropDown :value="expr.scope" :options="SCOPE_OPTS" :disabled="readonly" @change="(v) => patch({ scope: v })" />
      <span v-if="readonly" class="lit lit-ro">{{ expr.name }}</span>
      <input
        v-else
        type="text"
        class="lit lit-inline"
        :style="{ width: inlineWidth(expr.name, 38) }"
        :value="expr.name"
        @pointerdown.stop
        @input="patch({ name: ($event.target as HTMLInputElement).value }, true)"
      />
      <template v-if="expr.fallback">
        <span class="rp-t">無ければ</span>
        <ExprSlot
          :expr="expr.fallback"
          :insideStamp="insideStamp"
          :readonly="readonly"
          :path="childPath('fallback')"
          @update="(v, d) => patch({ fallback: v }, d)"
        />
      </template>
    </template>

    <template v-else-if="expr.kind === 'attr_get'">
      <span class="rp-t">名簿</span>
      <DropDown :value="expr.attr" :options="attrOpts(expr.attr)" :disabled="readonly" @change="(v) => patch({ attr: v })" />
      <template v-if="expr.customCustomer">
        <span class="rp-t">顧客</span>
        <ExprSlot :expr="expr.customCustomer" accept="text" :readonly="readonly" :path="childPath('customCustomer')" @update="(v, d) => patch({ customCustomer: v }, d)" />
      </template>
      <template v-if="expr.fallback">
        <span class="rp-t">無ければ</span>
        <ExprSlot :expr="expr.fallback" :readonly="readonly" :path="childPath('fallback')" @update="(v, d) => patch({ fallback: v }, d)" />
      </template>
    </template>

    <template v-else-if="expr.kind === 'var_ref'">
      <span v-if="readonly || declaredVars.includes(expr.name) || declaredLists.includes(expr.name)" class="rp-t">
        {{ expr.name }}<span v-if="!readonly" class="rp-caret" aria-hidden="true">▾</span>
      </span>
      <input
        v-else
        type="text"
        class="var-input"
        :style="{ width: varWidth(expr.name, 24) }"
        :value="expr.name"
        @pointerdown.stop
        @input="emit('update', { kind: 'var_ref', name: ($event.target as HTMLInputElement).value }, true)"
      />
    </template>

    <template v-else-if="expr.kind === 'list_lit'">
      <span class="rp-t">{{ expr.items.length === 0 ? '空リスト []' : 'リスト [' }}</span>
      <template v-for="(it, idx) in expr.items" :key="idx">
        <ExprSlot :expr="it" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('items', idx)" @update="(v, d) => patchItem('items', idx, v, d)" />
      </template>
      <span v-if="expr.items.length > 0" class="rp-t">]</span>
      <span v-if="!readonly" class="arrows" @pointerdown.stop>
        <button v-if="expr.items.length > 0" type="button" class="arrow" title="減らす" @click.stop="popListLitItem">◀</button>
        <button type="button" class="arrow" title="要素を追加" @click.stop="addListLitItem">▶</button>
      </span>
    </template>

    <template v-else-if="expr.kind === 'obj_lit'">
      <span class="rp-t">{{ expr.entries.length === 0 ? '空の辞書 {}' : '辞書 {' }}</span>
      <template v-for="(en, idx) in expr.entries" :key="idx">
        <span v-if="readonly" class="lit lit-ro">{{ en.key }}</span>
        <input
          v-else
          type="text"
          class="lit lit-inline"
          :style="{ width: inlineWidth(en.key, 34) }"
          :value="en.key"
          @pointerdown.stop
          @input="patchObjEntryKey(idx, ($event.target as HTMLInputElement).value)"
        />
        <span class="rp-t">:</span>
        <ExprSlot :expr="en.value" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('entries', idx, 'value')" @update="(v, d) => patchObjEntryVal(idx, v, d)" />
      </template>
      <span v-if="expr.entries.length > 0" class="rp-t">}</span>
      <span v-if="!readonly" class="arrows" @pointerdown.stop>
        <button v-if="expr.entries.length > 0" type="button" class="arrow" title="項目を減らす" @click.stop="popObjEntry">◀</button>
        <button type="button" class="arrow" title="項目を追加" @click.stop="addObjEntry">▶</button>
      </span>
    </template>

    <template v-else-if="expr.kind === 'prop_get'">
      <ExprSlot :expr="expr.target" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('target')" @update="(v, d) => patch({ target: v }, d)" />
      <span class="rp-t">の</span>
      <span v-if="readonly" class="lit lit-ro">{{ expr.prop }}</span>
      <input
        v-else
        type="text"
        class="lit lit-inline"
        :style="{ width: inlineWidth(expr.prop, 34) }"
        :value="expr.prop"
        @pointerdown.stop
        @input="patch({ prop: ($event.target as HTMLInputElement).value }, true)"
      />
    </template>

    <template v-else-if="expr.kind === 'list_filter'">
      <ExprSlot :expr="expr.list" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('list')" @update="(v, d) => patch({ list: v }, d)" />
      <span class="rp-t">で各</span>
      <span v-if="readonly" class="lit lit-ro">{{ expr.itemVar }}</span>
      <input
        v-else
        type="text"
        class="var-input"
        :style="{ width: varWidth(expr.itemVar, 18) }"
        :value="expr.itemVar"
        @pointerdown.stop
        @input="patch({ itemVar: ($event.target as HTMLInputElement).value }, true)"
      />
      <span class="rp-t">が</span>
      <ExprSlot :expr="expr.cond" accept="bool" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('cond')" @update="(v, d) => patch({ cond: v }, d)" />
    </template>

    <template v-else-if="expr.kind === 'list_map'">
      <ExprSlot :expr="expr.list" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('list')" @update="(v, d) => patch({ list: v }, d)" />
      <span class="rp-t">の各</span>
      <span v-if="readonly" class="lit lit-ro">{{ expr.itemVar }}</span>
      <input
        v-else
        type="text"
        class="var-input"
        :style="{ width: varWidth(expr.itemVar, 18) }"
        :value="expr.itemVar"
        @pointerdown.stop
        @input="patch({ itemVar: ($event.target as HTMLInputElement).value }, true)"
      />
      <span class="rp-t">→</span>
      <ExprSlot :expr="expr.expr" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('expr')" @update="(v, d) => patch({ expr: v }, d)" />
    </template>

    <template v-else-if="expr.kind === 'list_sort'">
      <ExprSlot :expr="expr.list" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('list')" @update="(v, d) => patch({ list: v }, d)" />
      <span class="rp-t">を</span>
      <DropDown :value="expr.order" :options="SORT_OPTS" :disabled="readonly" @change="(v) => patch({ order: v })" />
    </template>

    <template v-else-if="expr.kind === 'seq_includes'">
      <ExprSlot :expr="expr.target" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('target')" @update="(v, d) => patch({ target: v }, d)" />
      <span class="rp-t">に</span>
      <ExprSlot :expr="expr.item" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('item')" @update="(v, d) => patch({ item: v }, d)" />
      <span class="rp-t">が含まれる</span>
    </template>

    <template v-else-if="expr.kind === 'str_slice'">
      <ExprSlot :expr="expr.target" accept="text" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('target')" @update="(v, d) => patch({ target: v }, d)" />
      <span class="rp-t">の</span>
      <ExprSlot :expr="expr.start" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('start')" @update="(v, d) => patch({ start: v }, d)" />
      <template v-if="expr.end">
        <span class="rp-t">〜</span>
        <ExprSlot :expr="expr.end" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('end')" @update="(v, d) => patch({ end: v }, d)" />
      </template>
      <span class="rp-t">を切り出す</span>
      <span v-if="!readonly" class="arrows" @pointerdown.stop>
        <button v-if="expr.end" type="button" class="arrow" title="終端を省略" @click.stop="toggleSliceEnd(false)">◀</button>
        <button v-else type="button" class="arrow" title="終端を指定" @click.stop="toggleSliceEnd(true)">▶</button>
      </span>
    </template>

    <template v-else-if="expr.kind === 'str_split'">
      <ExprSlot :expr="expr.target" accept="text" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('target')" @update="(v, d) => patch({ target: v }, d)" />
      <span class="rp-t">を</span>
      <ExprSlot :expr="expr.sep" accept="text" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('sep')" @update="(v, d) => patch({ sep: v }, d)" />
      <span class="rp-t">で区切る</span>
    </template>

    <template v-else-if="expr.kind === 'is_integer'">
      <ExprSlot :expr="expr.value" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('value')" @update="(v, d) => patch({ value: v }, d)" />
      <span class="rp-t">が整数</span>
    </template>

    <template v-else-if="expr.kind === 'parse_int'">
      <ExprSlot :expr="expr.text" accept="text" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('text')" @update="(v, d) => patch({ text: v }, d)" />
      <span class="rp-t">を</span>
      <DropDown
        :value="String(expr.radix ?? 10)"
        :options="RADIX_OPTS"
        :disabled="readonly"
        @change="(v) => patch({ radix: Number(v) })"
      />
      <span class="rp-t">で整数に</span>
    </template>

    <template v-else-if="expr.kind === 'list_get'">
      <span class="rp-t">リスト</span>
      <DropDown v-if="declaredLists.length > 0 || readonly" :value="expr.name" :options="listOpts(expr.name)" :disabled="readonly" @change="onListPick" />
      <input v-else type="text" class="var-input" :style="{ width: varWidth(expr.name, 24) }" :value="expr.name" @pointerdown.stop @input="patch({ name: ($event.target as HTMLInputElement).value }, true)" />
      <span class="rp-t">の</span>
      <ExprSlot :expr="expr.index" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('index')" @update="(v, d) => patch({ index: v }, d)" />
      <span class="rp-t">番目</span>
    </template>

    <template v-else-if="expr.kind === 'list_index_of'">
      <span class="rp-t">リスト</span>
      <DropDown v-if="declaredLists.length > 0 || readonly" :value="expr.name" :options="listOpts(expr.name)" :disabled="readonly" @change="onListPick" />
      <input v-else type="text" class="var-input" :style="{ width: varWidth(expr.name, 24) }" :value="expr.name" @pointerdown.stop @input="patch({ name: ($event.target as HTMLInputElement).value }, true)" />
      <span class="rp-t">中の</span>
      <ExprSlot :expr="expr.item" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('item')" @update="(v, d) => patch({ item: v }, d)" />
      <span class="rp-t">の場所</span>
    </template>

    <template v-else-if="expr.kind === 'list_length'">
      <span class="rp-t">リスト</span>
      <DropDown v-if="declaredLists.length > 0 || readonly" :value="expr.name" :options="listOpts(expr.name)" :disabled="readonly" @change="onListPick" />
      <input v-else type="text" class="var-input" :style="{ width: varWidth(expr.name, 24) }" :value="expr.name" @pointerdown.stop @input="patch({ name: ($event.target as HTMLInputElement).value }, true)" />
      <span class="rp-t">の長さ</span>
    </template>

    <template v-else-if="expr.kind === 'list_contains'">
      <span class="rp-t">リスト</span>
      <DropDown v-if="declaredLists.length > 0 || readonly" :value="expr.name" :options="listOpts(expr.name)" :disabled="readonly" @change="onListPick" />
      <input v-else type="text" class="var-input" :style="{ width: varWidth(expr.name, 24) }" :value="expr.name" @pointerdown.stop @input="patch({ name: ($event.target as HTMLInputElement).value }, true)" />
      <span class="rp-t">に</span>
      <ExprSlot :expr="expr.item" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('item')" @update="(v, d) => patch({ item: v }, d)" />
      <span class="rp-t">が含まれる</span>
    </template>

    <template v-else-if="expr.kind === 'chest_raw_get'">
      <span class="rp-t">Chest</span>
      <ExprSlot :expr="expr.key" accept="text" :readonly="readonly" :path="childPath('key')" @update="(v, d) => patch({ key: v }, d)" />
      <template v-if="expr.fallback">
        <span class="rp-t">無ければ</span>
        <ExprSlot :expr="expr.fallback" :readonly="readonly" :path="childPath('fallback')" @update="(v, d) => patch({ fallback: v }, d)" />
      </template>
    </template>

    <template v-else-if="expr.kind === 'is_multiple'">
      <ExprSlot :expr="expr.value" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('value')" @update="(v, d) => patch({ value: v }, d)" />
      <span class="rp-t">が</span>
      <ExprSlot :expr="expr.divisor" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('divisor')" @update="(v, d) => patch({ divisor: v }, d)" />
      <span class="rp-t">の倍数</span>
    </template>

    <template v-else-if="expr.kind === 'in_range'">
      <ExprSlot :expr="expr.value" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('value')" @update="(v, d) => patch({ value: v }, d)" />
      <span class="rp-t">が</span>
      <ExprSlot :expr="expr.min" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('min')" @update="(v, d) => patch({ min: v }, d)" />
      <span class="rp-t">〜</span>
      <ExprSlot :expr="expr.max" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('max')" @update="(v, d) => patch({ max: v }, d)" />
      <span class="rp-t">の間</span>
    </template>

    <template v-else-if="expr.kind === 'is_null'">
      <ExprSlot :expr="expr.value" accept="value" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('value')" @update="(v, d) => patch({ value: v }, d)" />
      <DropDown :value="expr.negated ? 'set' : 'empty'" :options="NULL_OPTS" :disabled="readonly" @change="(v) => patch({ negated: v === 'set' })" />
    </template>

    <template v-else-if="expr.kind === 'binary'">
      <ExprSlot
        :expr="expr.left"
        :accept="operandType(expr.op)"
        :insideStamp="insideStamp"
        :readonly="readonly"
        :path="childPath('left')"
        @update="(v, d) => patch({ left: v }, d)"
      />
      <span v-if="expr.op === '%'" class="rp-t">を</span>
      <DropDown v-else-if="expr.op !== '??'" variant="op" :value="expr.op" :options="opOpts(expr.op)" :disabled="readonly" @change="(v) => patch({ op: v })" />
      <span v-else class="rp-t">が無ければ</span>
      <ExprSlot
        :expr="expr.right"
        :accept="operandType(expr.op)"
        :insideStamp="insideStamp"
        :readonly="readonly"
        :path="childPath('right')"
        @update="(v, d) => patch({ right: v }, d)"
      />
      <span v-if="expr.op === '%'" class="rp-t">で割った余り</span>
    </template>

    <template v-else-if="expr.kind === 'unary'">
      <template v-if="expr.op === '!'">
        <ExprSlot :expr="expr.arg" accept="bool" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('arg')" @update="(v, d) => patch({ arg: v }, d)" />
        <span class="rp-t">ではない</span>
      </template>
      <template v-else>
        <span class="rp-t">−</span>
        <ExprSlot :expr="expr.arg" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('arg')" @update="(v, d) => patch({ arg: v }, d)" />
      </template>
    </template>

    <template v-else-if="expr.kind === 'math_fn'">
      <template v-if="PAIR_FNS.includes(expr.fn)">
        <ExprSlot :expr="expr.args[0] ?? numLit(0)" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('args', 0)" @update="(v, d) => patchItem('args', 0, v, d)" />
        <span class="rp-t">と</span>
        <ExprSlot :expr="expr.args[1] ?? numLit(0)" accept="num" :insideStamp="insideStamp" :readonly="readonly" :path="childPath('args', 1)" @update="(v, d) => patchItem('args', 1, v, d)" />
        <span class="rp-t">の</span>
      </template>
      <DropDown :value="expr.fn" :options="fnOpts(expr.fn)" :disabled="readonly" @change="(v) => changeFn(v as MathFnKind)" />
      <ExprSlot
        v-if="!PAIR_FNS.includes(expr.fn)"
        :expr="expr.args[0] ?? numLit(0)"
        accept="num"
        :insideStamp="insideStamp"
        :readonly="readonly"
        :path="childPath('args', 0)"
        @update="(v, d) => patchItem('args', 0, v, d)"
      />
    </template>

    <template v-else-if="expr.kind === 'text_join'">
      <template v-for="(p, i) in expr.parts" :key="i">
        <span v-if="i > 0" class="rp-t">と</span>
        <ExprSlot
          :expr="p"
          accept="text"
          :insideStamp="insideStamp"
          :readonly="readonly"
          :path="childPath('parts', i)"
          @update="(v, d) => patchItem('parts', i, v, d)"
        />
      </template>
      <span class="rp-t">をつなげる</span>
      <span v-if="!readonly" class="arrows" @pointerdown.stop>
        <button
          type="button"
          class="arrow"
          :disabled="expr.parts.length <= 2"
          title="最後の入れ物を減らす"
          aria-label="最後の入れ物を減らす"
          @click.stop="patch({ parts: expr.parts.slice(0, -1) })"
        >◀</button>
        <button
          type="button"
          class="arrow"
          title="入れ物を増やす"
          aria-label="入れ物を増やす"
          @click.stop="patch({ parts: [...expr.parts, strLit('')] })"
        >▶</button>
      </span>
    </template>

    <template v-else-if="expr.kind === 'raw_js_expr'">
      <span class="rp-t">JS</span>
      <span v-if="readonly" class="lit lit-ro mono">{{ expr.code }}</span>
      <input
        v-else
        type="text"
        class="lit lit-inline mono"
        spellcheck="false"
        :style="{ width: fitWidth(expr.code, 60, { mono: true, size: 12, inline: true }) }"
        :value="expr.code"
        @pointerdown.stop
        @input="emit('update', { kind: 'raw_js_expr', code: ($event.target as HTMLInputElement).value }, true)"
      />
    </template>

    <FloatMenu
      v-if="!readonly"
      :open="menuOpen"
      :anchor="rootEl"
      :point="menuPoint"
      :width="260"
      title="値をえらぶ"
      @close="menuOpen = false"
    >
      <div v-if="currentValue !== null" class="menu-value">
        <span class="menu-value-label">いまの値（テストの条件で）</span>
        <span class="menu-value-text">{{ currentValue }}</span>
      </div>
      <div v-if="expr.kind === 'var_ref'" class="menu-group">
        <div class="menu-label">変数を切り替え</div>
        <button
          v-for="vn in varSwitchTargets"
          :key="vn"
          type="button"
          class="menu-item"
          @click="switchVarRef(vn)"
        >{{ vn === expr.name ? '✓ ' : '　' }}{{ vn }}</button>
        <button type="button" class="menu-item" @click="createVarFromSlot">新しい変数を作る…</button>
        <button
          v-if="declaredVars.includes(expr.name) || declaredLists.includes(expr.name)"
          type="button"
          class="menu-item"
          @click="renameCurrentVarRef"
        >「{{ expr.name }}」の名前を変更…</button>
      </div>
      <div v-if="!isLiteral && !isEmptyHole" class="menu-group">
        <button type="button" class="menu-item" @click="removeValue">この値ブロックを外す</button>
      </div>
      <div v-if="choices.lits.length" class="menu-group menu-chips">
        <button
          v-for="it in choices.lits"
          :key="it.id"
          type="button"
          class="mini"
          :class="it.hex ? 'is-hex' : 'is-lit'"
          :style="it.color ? { '--c1': it.color } : undefined"
          @click="pick(it.make)"
        >{{ it.label }}</button>
      </div>
      <div v-for="g in choices.groups" :key="g.label" class="menu-group">
        <div class="menu-label">{{ g.label }}</div>
        <div class="menu-chips">
          <button
            v-for="it in g.items"
            :key="it.id"
            type="button"
            class="mini"
            :class="it.hex ? 'is-hex' : 'is-round'"
            :style="{ '--c1': g.color, '--c3': g.color3 }"
            @click="pick(it.make)"
          >{{ it.label }}</button>
        </div>
      </div>
    </FloatMenu>
  </span>
</template>
