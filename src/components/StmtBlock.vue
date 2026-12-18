<script setup lang="ts">
import { computed, onBeforeUpdate, ref } from 'vue'
import { categoryForStmt, categoryMeta } from '../core/catalog'
import { boolLit, evField, nextBlockId, numLit, strLit, type ExprNode, type StmtNode } from '../core/ir'
import { HORN_CHOICE_KEYS, HORN_ITEMS } from '../core/nozkSpec'
import { previewMessage } from '../core/preview'
import { cPath, SHAPE, stackPath } from '../core/shapes'
import { SAMPLE_CUSTOMERS } from '../core/simulator'
import { beginBlockGesture, dragState } from '../store/dragManager'
import {
  buildPreviewContext,
  commitBlockMutation,
  declaredLists,
  declaredVars,
  defaultHornValues,
  deleteBlock,
  deleteVariable,
  duplicateSingleBlock,
  moveExistingBlock,
  parkBlockToScratchpad,
  studioState,
  virtualListValue,
} from '../store/studioStore'
import { bubbleState, hideBubble, openBlockPicker, openVarDialog, showBubble } from '../store/uiStore'
import DropDown from './DropDown.vue'
import ExprSlot, { type SlotType } from './ExprSlot.vue'
import FloatMenu from './FloatMenu.vue'
import StmtStack from './StmtStack.vue'
import { fitWidth, type FitWidthOpts } from './textWidth'
import { useResize } from './useResize'

defineOptions({ name: 'StmtBlock' })

const props = withDefaults(
  defineProps<{
    stmt: StmtNode
    index?: number
    total?: number
    containerId?: string
    insideStamp?: boolean
    preview?: boolean
  }>(),
  { index: 0, total: 1, containerId: 'root', preview: false },
)

const showDetails = ref(false)
const commentOpen = ref(false)
const commentBtnEl = ref<HTMLElement | null>(null)
const menuOpen = ref(false)
const menuPoint = ref<{ x: number; y: number } | null>(null)
const hasComment = computed(() => Boolean(props.stmt.comment && props.stmt.comment.trim()))

const C_KINDS = new Set([
  'stamp_card',
  'first_visit',
  'time_window',
  'rank_up_check',
  'if_stmt',
  'safe_try',
  'repeat_n',
  'for_of',
  'try_catch_raw',
])
const isC = computed(() => C_KINDS.has(props.stmt.kind))
const cat = computed(() => categoryMeta(categoryForStmt(props.stmt)))
const vars = computed(() => ({ '--c1': cat.value.color, '--c2': cat.value.color2, '--c3': cat.value.color3, '--hole': cat.value.color3 }))
const badge = computed(() => (props.preview ? undefined : studioState.compiled.blockBadges[props.stmt.id]))
const isPulsing = computed(() => !props.preview && studioState.highlightedBlockIds.includes(props.stmt.id))
const isDragSource = computed(() => dragState.active && dragState.sourceStmtId === props.stmt.id)
const isAll = computed(() => studioState.paletteMode === 'all')
const p = (...keys: Array<string | number>) => (props.preview ? undefined : [props.stmt.id, ...keys])

const rootEl = ref<HTMLElement | null>(null)
const headEl = ref<HTMLElement | null>(null)
const detailsEl = ref<HTMLElement | null>(null)
const mouthSet = new Set<HTMLElement>()
const labelSet = new Set<HTMLElement>()
function regMouth(el: unknown) {
  if (el instanceof HTMLElement) mouthSet.add(el)
}
function regLabel(el: unknown) {
  if (el instanceof HTMLElement) labelSet.add(el)
}
onBeforeUpdate(() => {
  mouthSet.clear()
  labelSet.clear()
})
const mouthEls = { get value() { return [...mouthSet] } }
const labelEls = { get value() { return [...labelSet] } }
const geo = ref({ w: 0, h: 0, mouths: [] as Array<{ top: number; bottom: number }> })

useResize(
  () => [rootEl.value, headEl.value, detailsEl.value, ...labelEls.value, ...mouthEls.value],
  () => {
    const root = rootEl.value
    if (!root) return
    const rows = [headEl.value, detailsEl.value, ...labelEls.value].filter(Boolean) as HTMLElement[]
    const minW = isC.value ? SHAPE.spine + 130 : 0
    const w = Math.ceil(Math.max(minW, ...rows.map((r) => r.offsetWidth)))
    const h = root.offsetHeight
    const mouths = mouthEls.value
      .filter((m) => m.isConnected)
      .sort((a, b) => a.offsetTop - b.offsetTop)
      .map((m) => ({ top: m.offsetTop, bottom: m.offsetTop + m.offsetHeight }))
    const g = geo.value
    if (g.w !== w || g.h !== h || JSON.stringify(g.mouths) !== JSON.stringify(mouths)) geo.value = { w, h, mouths }
  },
)
const pathD = computed(() => {
  const { w, h, mouths } = geo.value
  if (!w || !h) return ''
  return isC.value ? cPath(w, h, mouths) : stackPath(w, h)
})

function mutateSelf(fn: (s: any) => void, debounced = false) {
  commitBlockMutation(() => fn(props.stmt), debounced)
}
function safeNum(raw: string, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}
function inputWidth(s: string, min: number, opts?: FitWidthOpts): string {
  return fitWidth(String(s), min, opts)
}
function numWidth(s: string | number, min = 14): string {
  return fitWidth(String(s), min, { tabular: true })
}
function closeComment() {
  commentOpen.value = false
  if (props.stmt.comment !== undefined && !props.stmt.comment.trim()) {
    mutateSelf((s) => { delete s.comment })
  }
}
function clearComment() {
  commentOpen.value = false
  if (props.stmt.comment !== undefined) {
    mutateSelf((s) => { delete s.comment })
  }
}

const numAttrs = computed(() => studioState.shopEnv.attrs.filter((x) => x.type === 'num'))
const BASE_OPTS = [{ value: 'amount', label: '支払額' }, { value: 'net', label: '手取り額' }]
const SCOPE_OPTS = [{ value: 'customer', label: '客メモ' }, { value: 'shop', label: '店メモ' }]
const DECL_OPTS = [{ value: 'let', label: 'let' }, { value: 'const', label: 'const' }]
const VAR_CHANGE_OPTS = [
  { value: '+=', label: '増やす' },
  { value: '-=', label: '減らす' },
  { value: '*=', label: '倍にする' },
]
const OFFER_MODE_OPTS = [
  { value: 'true', label: '定期引き落とし（解約可）' },
  { value: 'false', label: '前払い＋分割回収（解約不可）' },
]
const OFFER_EVERY_OPTS = [
  { value: 'day', label: '毎日' },
  { value: 'week', label: '毎週' },
  { value: 'month', label: '毎月' },
]
const LOOP_CTRL_OPTS = [
  { value: 'continue', label: '次の要素へスキップ' },
  { value: 'break', label: 'くり返しを抜ける' },
]

function menuIdOpts(cur: string) {
  const opts = (studioState.shopEnv.menus ?? []).map((m) => ({ value: m.id, label: m.name }))
  if (cur && !opts.some((o) => o.value === cur)) opts.push({ value: cur, label: cur })
  return opts
}

function onOfferModePick(v: string) {
  const cancelable = v === 'true'
  mutateSelf((s) => {
    s.cancelable = cancelable
    if (cancelable) delete s.payout
    else if (!s.payout) s.payout = numLit(1000)
  })
}

function addMenuValue() {
  mutateSelf((s) => {
    const n = s.values.length + 1
    s.values.push({ key: n === 1 ? 'pts' : `v${n}`, value: numLit(0) })
  })
}
function removeMenuValue(idx: number) {
  mutateSelf((s) => { s.values.splice(idx, 1) })
}
function addMenuButton() {
  mutateSelf((s) => {
    const m = studioState.shopEnv.menus?.find((x) => x.id === s.menu)
    const defKey = m?.buttons.find((bk) => !s.buttons.some((b: any) => b.key === bk)) ?? 'exchange'
    s.buttons.push({ key: defKey, hidden: boolLit(false) })
  })
}
function removeMenuButton(idx: number) {
  mutateSelf((s) => { s.buttons.splice(idx, 1) })
}

function addAllayArg() {
  mutateSelf((s) => {
    const n = s.argsEntries.length + 1
    s.argsEntries.push({ key: n === 1 ? 'n' : `arg${n}`, value: numLit(1) })
  })
}
function removeAllayArg(idx: number) {
  mutateSelf((s) => { s.argsEntries.splice(idx, 1) })
}
function toggleReturnValue(add: boolean) {
  mutateSelf((s) => {
    if (add) s.value = numLit(0)
    else delete s.value
  })
}

function toggleCustomRecipient(checked: boolean, field: 'customTo' | 'customCustomer') {
  mutateSelf((s) => {
    if (checked) s[field] = strLit(SAMPLE_CUSTOMERS[0].id)
    else delete s[field]
  })
}

function toggleOptionalOfferField(checked: boolean, field: 'expiresInHours' | 'start') {
  mutateSelf((s) => {
    if (!checked) delete s[field]
    else if (field === 'expiresInHours') s.expiresInHours = numLit(24)
    else s.start = strLit('2026-12-20')
  })
}

function withUnknown(list: Array<{ key: string; name: string }>, cur: string) {
  const opts = list.map((a) => ({ value: a.key, label: a.name }))
  if (!list.some((a) => a.key === cur)) opts.push({ value: cur, label: cur })
  return opts
}
const numAttrOpts = (cur: string) => withUnknown(numAttrs.value, cur)
const allAttrOpts = (cur: string) => withUnknown(studioState.shopEnv.attrs, cur)
const ACT_CREATE = '\0create'
const ACT_RENAME = '\0rename'
const ACT_DELETE = '\0delete'

function varOpts(cur: string) {
  const opts: Array<{ value: string; label: string; sep?: boolean }> = declaredVars.value.map((n) => ({ value: n, label: n }))
  if (cur && !declaredVars.value.includes(cur)) opts.push({ value: cur, label: cur })
  opts.push({ value: ACT_CREATE, label: '新しい変数を作る…', sep: opts.length > 0 })
  if (declaredVars.value.includes(cur)) {
    opts.push({ value: ACT_RENAME, label: '変数名を変更…' })
    opts.push({ value: ACT_DELETE, label: `変数「${cur}」を削除` })
  }
  return opts
}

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

function onVarPick(next: string) {
  const cur = String((props.stmt as any).name ?? '')
  if (next === ACT_CREATE) openVarDialog('create_var')
  else if (next === ACT_RENAME) openVarDialog('rename_var', cur, cur)
  else if (next === ACT_DELETE) deleteVariable(cur, 'var')
  else mutateSelf((s) => { s.name = next })
}

function onListPick(next: string) {
  const cur = String((props.stmt as any).name ?? '')
  if (next === ACT_CREATE) openVarDialog('create_list')
  else if (next === ACT_RENAME) openVarDialog('rename_list', cur, cur)
  else if (next === ACT_DELETE) deleteVariable(cur, 'list')
  else mutateSelf((s) => { s.name = next })
}

const attrSchema = computed(() =>
  props.stmt.kind === 'attr_set' ? studioState.shopEnv.attrs.find((a) => a.key === (props.stmt as any).attr) : undefined,
)
const attrAccept = computed<SlotType>(() => {
  switch (attrSchema.value?.type) {
    case 'num': return 'num'
    case 'bool': return 'bool'
    case 'choice':
    case 'date': return 'text'
    default: return 'any'
  }
})
const attrChoiceOptions = computed(() => (attrSchema.value?.type === 'choice' ? attrSchema.value.options : undefined))

function onAttrKeyChange(newAttr: string) {
  const schema = studioState.shopEnv.attrs.find((a) => a.key === newAttr)
  mutateSelf((s) => {
    s.attr = newAttr
    if (schema?.type === 'choice' && schema.options?.length) s.value = strLit(schema.options[0])
    else if (schema?.type === 'bool') s.value = { kind: 'bool_lit', value: true }
    else if (schema?.type === 'date') s.value = evField('today_date')
    else if (schema?.type === 'num') s.value = numLit(0)
  })
}

const hornTpl = computed(() =>
  props.stmt.kind === 'horn_send' ? studioState.shopEnv.hornTemplates.find((t) => t.key === (props.stmt as any).template) : undefined,
)
const hornSegments = computed(() => {
  const tpl = hornTpl.value
  if (!tpl) return []
  return tpl.text.split(/(\{[a-z0-9_]{1,24}\})/).filter(Boolean).map((seg) => {
    const m = seg.match(/^\{([a-z0-9_]{1,24})\}$/)
    return m ? { kind: 'var' as const, key: m[1] } : { kind: 'text' as const, text: seg }
  })
})
function hornAccept(key: string): SlotType {
  const t = hornTpl.value?.vars[key]
  if (t === 'num') return 'num'
  if (t === 'player' || t === 'item') return 'text'
  return 'any'
}
function tplLabel(text: string): string {
  const t = text.replace(/\{[a-z0-9_]+\}/g, '□')
  return [...t].length > 14 ? `${[...t].slice(0, 14).join('')}…` : t
}
const needTemplatePicker = computed(
  () => props.stmt.kind === 'horn_send' && (!hornTpl.value || studioState.shopEnv.hornTemplates.length > 1),
)
const templateOpts = computed(() => {
  const cur = props.stmt.kind === 'horn_send' ? props.stmt.template : ''
  const opts = studioState.shopEnv.hornTemplates.map((t) => ({ value: t.key, label: tplLabel(t.text) }))
  if (!cur) opts.unshift({ value: '', label: 'テンプレートを選ぶ', disabled: true } as any)
  else if (!hornTpl.value) opts.push({ value: cur, label: `${cur}（未登録）` })
  return opts
})
function onHornTemplateChange(newKey: string) {
  const tpl = studioState.shopEnv.hornTemplates.find((t) => t.key === newKey)
  mutateSelf((s) => {
    s.template = newKey
    if (tpl) s.values = defaultHornValues(tpl.vars, s.values)
  })
}

const bellMessage = computed(() => (props.stmt.kind === 'bell_send' ? virtualListValue(props.stmt.parts) : undefined))
const logMessage = computed(() => (props.stmt.kind === 'log_stmt' ? virtualListValue(props.stmt.args) : undefined))
function setList(field: 'parts' | 'args', v: ExprNode, d?: boolean) {
  mutateSelf((s) => {
    s[field] = v.kind === 'text_join' ? [...v.parts] : [v]
  }, d)
}

const hasDetails = computed(() =>
  ['cashback_pct', 'payout', 'offer_create', 'first_visit', 'bell_send', 'menu_open', 'allay_call', 'attr_incr', 'attr_set'].includes(
    props.stmt.kind,
  ),
)

function addElseIf() {
  mutateSelf((s) => {
    s.elseIfs.push({ id: nextBlockId('elif'), cond: { kind: 'bool_lit', value: false }, body: [] })
  })
}

function onRowPointerDown(ev: PointerEvent) {
  if (props.preview) return
  ev.stopPropagation()
  beginBlockGesture(ev, rootEl.value!, {
    stmtId: props.stmt.id,
    color: cat.value.color,
    mode: ev.shiftKey ? 'stack' : 'single',
    onTap: onTap,
    onLongPress: (x, y) => openMenu({ x, y }),
  })
}

function onTap() {
  if (bubbleState.ownerId === props.stmt.id) {
    hideBubble()
    return
  }
  if (badge.value?.warning) {
    showBubble(props.stmt.id, badge.value.warning, true)
    return
  }
  const ctx = buildPreviewContext(props.insideStamp ? { total: 1, goal: 10, complete: false } : undefined, props.stmt.id)
  const msg = previewMessage(props.stmt, ctx, hornTpl.value?.text, hornTpl.value?.vars)
  if (msg) showBubble(props.stmt.id, msg.text || '（空）', msg.hasNull)
}

function openMenu(point?: { x: number; y: number }) {
  if (props.preview) return
  hideBubble()
  menuPoint.value = point ?? null
  menuOpen.value = true
}

function menuAction(fn: () => void) {
  menuOpen.value = false
  fn()
}

function addBelow() {
  openBlockPicker(props.containerId, null, props.index + 1)
}
</script>

<template>
  <div
    ref="rootEl"
    class="blk"
    :class="{ flash: isPulsing, 'is-c': isC, 'is-drag-src': isDragSource, 'is-preview': preview }"
    :data-stmt-id="preview ? undefined : stmt.id"
    :style="vars"
    @contextmenu.prevent.stop="openMenu({ x: $event.clientX, y: $event.clientY })"
  >
    <svg
      v-if="pathD"
      class="blk-shape"
      :width="geo.w"
      :height="geo.h + SHAPE.notchHeight"
      aria-hidden="true"
    >
      <path :d="pathD" />
    </svg>

    <div v-if="!preview && bubbleState.ownerId === stmt.id" class="bubble" :class="{ 'is-warn': bubbleState.warn }" @pointerdown.stop>
      {{ bubbleState.text }}
    </div>

    <div ref="headEl" class="blk-row blk-head" @pointerdown="onRowPointerDown">
      <template v-if="stmt.kind === 'cashback_pct'">
        <DropDown :value="stmt.base" :options="BASE_OPTS" :disabled="preview" @change="(v) => mutateSelf((s) => { s.base = v })" />
        <span class="w">の</span>
        <span class="lit">
          <input type="text" inputmode="decimal" class="lit-input num" :disabled="preview" :style="{ width: numWidth(stmt.percent) }" :value="stmt.percent" @pointerdown.stop @input="mutateSelf((s) => { s.percent = safeNum(($event.target as HTMLInputElement).value, 0) }, true)" />
        </span>
        <span class="w">% を還元（最大</span>
        <span class="lit">
          <input type="text" inputmode="numeric" class="lit-input num" :disabled="preview" :style="{ width: numWidth(stmt.maxG) }" :value="stmt.maxG" @pointerdown.stop @input="mutateSelf((s) => { s.maxG = safeNum(($event.target as HTMLInputElement).value, 1000) }, true)" />
        </span>
        <span class="w">G）</span>
      </template>

      <template v-else-if="stmt.kind === 'payout'">
        <template v-if="stmt.customTo">
          <span class="w">送り先</span>
          <ExprSlot :expr="stmt.customTo" accept="text" :insideStamp="insideStamp" :readonly="preview" :path="p('customTo')" @update="(v, d) => mutateSelf((s) => { s.customTo = v }, d)" />
          <span class="w">に</span>
        </template>
        <ExprSlot :expr="stmt.amount" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('amount')" @update="(v, d) => mutateSelf((s) => { s.amount = v }, d)" />
        <span class="w">G を還元</span>
      </template>

      <template v-else-if="stmt.kind === 'offer_create'">
        <DropDown :value="stmt.cancelable ? 'true' : 'false'" :options="OFFER_MODE_OPTS" :disabled="preview" @change="onOfferModePick" />
        <template v-if="stmt.customTo">
          <span class="w">送り先</span>
          <ExprSlot :expr="stmt.customTo" accept="text" :readonly="preview" :path="p('customTo')" @update="(v, d) => mutateSelf((s) => { s.customTo = v }, d)" />
        </template>
        <span class="w">名目</span>
        <ExprSlot :expr="stmt.name" accept="text" :readonly="preview" :path="p('name')" @update="(v, d) => mutateSelf((s) => { s.name = v }, d)" />
        <template v-if="!stmt.cancelable && stmt.payout">
          <span class="w">前払い</span>
          <ExprSlot :expr="stmt.payout" accept="num" :readonly="preview" :path="p('payout')" @update="(v, d) => mutateSelf((s) => { s.payout = v }, d)" />
          <span class="w">G</span>
        </template>
        <DropDown :value="stmt.every" :options="OFFER_EVERY_OPTS" :disabled="preview" @change="(v) => mutateSelf((s) => { s.every = v })" />
        <ExprSlot :expr="stmt.amount" accept="num" :readonly="preview" :path="p('amount')" @update="(v, d) => mutateSelf((s) => { s.amount = v }, d)" />
        <span class="w">G（計</span>
        <ExprSlot :expr="stmt.total" accept="num" :readonly="preview" :path="p('total')" @update="(v, d) => mutateSelf((s) => { s.total = v }, d)" />
        <span class="w">G）</span>
      </template>

      <template v-else-if="stmt.kind === 'stamp_card'">
        <span class="w">スタンプ</span>
        <span class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.recordName, 20) }" :value="stmt.recordName" @pointerdown.stop @input="mutateSelf((s) => { s.recordName = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">を押して</span>
        <span class="lit">
          <input type="text" inputmode="numeric" class="lit-input num" :disabled="preview" :style="{ width: numWidth(stmt.goal) }" :value="stmt.goal" @pointerdown.stop @input="mutateSelf((s) => { s.goal = Math.max(1, safeNum(($event.target as HTMLInputElement).value, 10)) }, true)" />
        </span>
        <span class="w">個ごとに</span>
      </template>

      <template v-else-if="stmt.kind === 'first_visit'">
        <span class="w">初めてのお客さんなら</span>
      </template>

      <template v-else-if="stmt.kind === 'time_window'">
        <span class="lit">
          <input type="text" inputmode="numeric" class="lit-input num" :disabled="preview" :style="{ width: numWidth(stmt.startHour) }" :value="stmt.startHour" @pointerdown.stop @input="mutateSelf((s) => { s.startHour = safeNum(($event.target as HTMLInputElement).value, 0) }, true)" />
        </span>
        <span class="w">時〜</span>
        <span class="lit">
          <input type="text" inputmode="numeric" class="lit-input num" :disabled="preview" :style="{ width: numWidth(stmt.endHour) }" :value="stmt.endHour" @pointerdown.stop @input="mutateSelf((s) => { s.endHour = safeNum(($event.target as HTMLInputElement).value, 0) }, true)" />
        </span>
        <span class="w">時なら</span>
      </template>

      <template v-else-if="stmt.kind === 'record_incr' || stmt.kind === 'record_set' || stmt.kind === 'record_delete'">
        <DropDown :value="stmt.scope" :options="SCOPE_OPTS" :disabled="preview" @change="(v) => mutateSelf((s) => { s.scope = v })" />
        <span class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.name, 20) }" :value="stmt.name" @pointerdown.stop @input="mutateSelf((s) => { s.name = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <template v-if="stmt.kind === 'record_incr'">
          <span class="w">を</span>
          <ExprSlot :expr="stmt.delta" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('delta')" @update="(v, d) => mutateSelf((s) => { s.delta = v }, d)" />
          <span class="w">増やす</span>
        </template>
        <template v-else-if="stmt.kind === 'record_set'">
          <span class="w">を</span>
          <ExprSlot :expr="stmt.value" :insideStamp="insideStamp" :readonly="preview" :path="p('value')" @update="(v, d) => mutateSelf((s) => { s.value = v }, d)" />
          <span class="w">にする</span>
        </template>
        <span v-else class="w">を消す</span>
      </template>

      <template v-else-if="stmt.kind === 'bell_send' && bellMessage">
        <template v-if="stmt.customTo">
          <span class="w">送り先</span>
          <ExprSlot :expr="stmt.customTo" accept="text" :insideStamp="insideStamp" :readonly="preview" :path="p('customTo')" @update="(v, d) => mutateSelf((s) => { s.customTo = v }, d)" />
          <span class="w">に通知</span>
        </template>
        <span v-else class="w">お客さんに通知</span>
        <ExprSlot :expr="bellMessage" accept="text" :insideStamp="insideStamp" :readonly="preview" :path="p('$parts')" @update="(v, d) => setList('parts', v, d)" />
      </template>

      <template v-else-if="stmt.kind === 'menu_open'">
        <span class="w">メニュー</span>
        <DropDown
          v-if="(studioState.shopEnv.menus?.length ?? 0) > 0"
          :value="stmt.menu"
          :options="menuIdOpts(stmt.menu)"
          :disabled="preview"
          @change="(v) => mutateSelf((s) => { s.menu = v })"
        />
        <span v-else class="lit">
          <input type="text" class="lit-input mono" :disabled="preview" :style="{ width: inputWidth(stmt.menu, 60, { mono: true, size: 12 }) }" :value="stmt.menu" @pointerdown.stop @input="mutateSelf((s) => { s.menu = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">を開く</span>
        <template v-if="stmt.customTo">
          <span class="w">送り先</span>
          <ExprSlot :expr="stmt.customTo" accept="text" :readonly="preview" :path="p('customTo')" @update="(v, d) => mutateSelf((s) => { s.customTo = v }, d)" />
        </template>
        <template v-for="(ve, vi) in stmt.values" :key="'mv_' + vi">
          <span class="lit" @pointerdown.stop>
            <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(ve.key, 18) }" :value="ve.key" @input="mutateSelf((s) => { s.values[vi].key = ($event.target as HTMLInputElement).value }, true)" />
          </span>
          <span class="w">=</span>
          <ExprSlot :expr="ve.value" :readonly="preview" :path="p('values', vi, 'value')" @update="(v, d) => mutateSelf((s) => { s.values[vi].value = v }, d)" />
          <button v-if="!preview" type="button" class="blk-btn blk-btn-icon" title="値を外す" @pointerdown.stop @click.stop="removeMenuValue(vi)">×</button>
        </template>
        <template v-for="(be, bi) in stmt.buttons" :key="'mb_' + bi">
          <span class="w">ボタン</span>
          <span class="lit" @pointerdown.stop>
            <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(be.key, 24) }" :value="be.key" @input="mutateSelf((s) => { s.buttons[bi].key = ($event.target as HTMLInputElement).value }, true)" />
          </span>
          <template v-if="be.hidden">
            <span class="w">隠す</span>
            <ExprSlot :expr="be.hidden" accept="bool" :readonly="preview" :path="p('buttons', bi, 'hidden')" @update="(v, d) => mutateSelf((s) => { s.buttons[bi].hidden = v }, d)" />
          </template>
          <template v-if="be.amount">
            <span class="w">個数</span>
            <ExprSlot :expr="be.amount" accept="num" :readonly="preview" :path="p('buttons', bi, 'amount')" @update="(v, d) => mutateSelf((s) => { s.buttons[bi].amount = v }, d)" />
          </template>
          <button v-if="!preview" type="button" class="blk-btn blk-btn-icon" title="ボタン設定を外す" @pointerdown.stop @click.stop="removeMenuButton(bi)">×</button>
        </template>
        <template v-if="!preview">
          <button type="button" class="blk-btn" @pointerdown.stop @click.stop="addMenuValue">＋値</button>
          <button type="button" class="blk-btn" @pointerdown.stop @click.stop="addMenuButton">＋ボタン</button>
        </template>
        <label class="blk-check" @pointerdown.stop>
          <input type="checkbox" :checked="stmt.skipOnNotNow" :disabled="preview" @change="mutateSelf((s) => { s.skipOnNotNow = ($event.target as HTMLInputElement).checked })" />
          <span>開けない時は飛ばす</span>
        </label>
      </template>

      <template v-else-if="stmt.kind === 'allay_call'">
        <span class="w">他の法人の関数</span>
        <ExprSlot :expr="stmt.fn" accept="text" :readonly="preview" :path="p('fn')" @update="(v, d) => mutateSelf((s) => { s.fn = v }, d)" />
        <span class="w">を呼ぶ</span>
        <template v-for="(ae, ai) in stmt.argsEntries" :key="'aa_' + ai">
          <span class="lit" @pointerdown.stop>
            <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(ae.key, 18) }" :value="ae.key" @input="mutateSelf((s) => { s.argsEntries[ai].key = ($event.target as HTMLInputElement).value }, true)" />
          </span>
          <span class="w">=</span>
          <ExprSlot :expr="ae.value" :readonly="preview" :path="p('argsEntries', ai, 'value')" @update="(v, d) => mutateSelf((s) => { s.argsEntries[ai].value = v }, d)" />
          <button v-if="!preview" type="button" class="blk-btn blk-btn-icon" title="引数を外す" @pointerdown.stop @click.stop="removeAllayArg(ai)">×</button>
        </template>
        <button v-if="!preview" type="button" class="blk-btn" @pointerdown.stop @click.stop="addAllayArg">＋引数</button>
        <template v-if="stmt.passCustomer && stmt.customCustomer">
          <span class="w">顧客</span>
          <ExprSlot :expr="stmt.customCustomer" accept="text" :readonly="preview" :path="p('customCustomer')" @update="(v, d) => mutateSelf((s) => { s.customCustomer = v }, d)" />
        </template>
        <template v-if="stmt.bindVar">
          <span class="w">→ 変数</span>
          <span class="lit" @pointerdown.stop>
            <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.bindVar, 24) }" :value="stmt.bindVar" @input="mutateSelf((s) => { s.bindVar = ($event.target as HTMLInputElement).value }, true)" />
          </span>
        </template>
        <label class="blk-check" @pointerdown.stop>
          <input type="checkbox" :checked="stmt.skipOnFail" :disabled="preview" @change="mutateSelf((s) => { s.skipOnFail = ($event.target as HTMLInputElement).checked })" />
          <span>失敗時は飛ばす</span>
        </label>
      </template>

      <template v-else-if="stmt.kind === 'attr_incr'">
        <template v-if="stmt.customCustomer">
          <span class="w">顧客</span>
          <ExprSlot :expr="stmt.customCustomer" accept="text" :readonly="preview" :path="p('customCustomer')" @update="(v, d) => mutateSelf((s) => { s.customCustomer = v }, d)" />
          <span class="w">の</span>
        </template>
        <span class="w">名簿</span>
        <DropDown :value="stmt.attr" :options="numAttrOpts(stmt.attr)" :disabled="preview" @change="(v) => mutateSelf((s) => { s.attr = v })" />
        <span class="w">を</span>
        <ExprSlot :expr="stmt.delta" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('delta')" @update="(v, d) => mutateSelf((s) => { s.delta = v }, d)" />
        <span class="w">増やす</span>
      </template>

      <template v-else-if="stmt.kind === 'attr_set'">
        <template v-if="stmt.customCustomer">
          <span class="w">顧客</span>
          <ExprSlot :expr="stmt.customCustomer" accept="text" :readonly="preview" :path="p('customCustomer')" @update="(v, d) => mutateSelf((s) => { s.customCustomer = v }, d)" />
          <span class="w">の</span>
        </template>
        <span class="w">名簿</span>
        <DropDown :value="stmt.attr" :options="allAttrOpts(stmt.attr)" :disabled="preview" @change="onAttrKeyChange" />
        <span class="w">を</span>
        <ExprSlot :expr="stmt.value" :accept="attrAccept" :insideStamp="insideStamp" :choiceOptions="attrChoiceOptions" :readonly="preview" :path="p('value')" @update="(v, d) => mutateSelf((s) => { s.value = v }, d)" />
        <span class="w">にする</span>
      </template>

      <template v-else-if="stmt.kind === 'rank_up_check'">
        <span class="w">名簿</span>
        <DropDown :value="stmt.attr" :options="numAttrOpts(stmt.attr)" :disabled="preview" @change="(v) => mutateSelf((s) => { s.attr = v })" />
        <span class="w">を</span>
        <ExprSlot :expr="stmt.delta" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('delta')" @update="(v, d) => mutateSelf((s) => { s.delta = v }, d)" />
        <span class="w">増やして、初めて</span>
        <ExprSlot :expr="stmt.threshold" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('threshold')" @update="(v, d) => mutateSelf((s) => { s.threshold = v }, d)" />
        <span class="w">以上になったら</span>
      </template>

      <template v-else-if="stmt.kind === 'horn_send'">
        <span class="w">全体放送</span>
        <template v-if="studioState.shopEnv.hornTemplates.length === 0 && !hornTpl">
          <button v-if="!preview" type="button" class="blk-btn" @pointerdown.stop @click.stop="studioState.showShopModal = true">テンプレートを登録する</button>
          <span v-else class="w w-dim">（テンプレート）</span>
        </template>
        <template v-else>
          <DropDown v-if="needTemplatePicker" :value="stmt.template" :options="templateOpts" :display="hornTpl ? '変更' : undefined" :disabled="preview" title="テンプレートを選ぶ" @change="onHornTemplateChange" />
          <template v-if="hornTpl">
            <span class="w">「</span>
            <template v-for="(seg, i) in hornSegments" :key="i">
              <span v-if="seg.kind === 'text'" class="w w-quote">{{ seg.text }}</span>
              <ExprSlot
                v-else-if="stmt.values[seg.key]"
                :expr="stmt.values[seg.key]"
                :accept="hornAccept(seg.key)"
                :playerOnly="hornTpl?.vars[seg.key] === 'player'"
                :choiceOptions="hornTpl?.vars[seg.key] === 'item' ? HORN_CHOICE_KEYS : undefined"
                :choiceLabels="hornTpl?.vars[seg.key] === 'item' ? HORN_ITEMS : undefined"
                :insideStamp="insideStamp"
                :readonly="preview"
                :path="p('values', seg.key)"
                @update="(v, d) => mutateSelf((s) => { s.values[seg.key] = v }, d)"
              />
            </template>
            <span class="w">」</span>
          </template>
          <label class="blk-check" @pointerdown.stop>
            <input type="checkbox" :checked="stmt.skipOnLimit" :disabled="preview" @change="mutateSelf((s) => { s.skipOnLimit = ($event.target as HTMLInputElement).checked })" />
            <span>上限なら飛ばす</span>
          </label>
        </template>
      </template>

      <template v-else-if="stmt.kind === 'if_stmt'">
        <span class="w">もし</span>
        <ExprSlot :expr="stmt.cond" accept="bool" :insideStamp="insideStamp" :readonly="preview" :path="p('cond')" @update="(v, d) => mutateSelf((s) => { s.cond = v }, d)" />
        <span class="w">なら</span>
      </template>

      <template v-else-if="stmt.kind === 'safe_try'">
        <span class="w">上限・残高不足なら飛ばす</span>
      </template>

      <template v-else-if="stmt.kind === 'log_stmt' && logMessage">
        <span class="w">ログに出す</span>
        <ExprSlot :expr="logMessage" :insideStamp="insideStamp" :readonly="preview" :path="p('$args')" @update="(v, d) => setList('args', v, d)" />
      </template>

      <template v-else-if="stmt.kind === 'return_stmt'">
        <template v-if="stmt.value">
          <span class="w">値を返して終わる</span>
          <ExprSlot :expr="stmt.value" :insideStamp="insideStamp" :readonly="preview" :path="p('value')" @update="(v, d) => mutateSelf((s) => { s.value = v }, d)" />
          <button v-if="!preview" type="button" class="blk-btn blk-btn-icon" title="戻り値を外す" @pointerdown.stop @click.stop="toggleReturnValue(false)">×</button>
        </template>
        <template v-else>
          <span class="w">ここで終わる</span>
          <button v-if="!preview" type="button" class="blk-btn" @pointerdown.stop @click.stop="toggleReturnValue(true)">＋値を返す</button>
        </template>
      </template>

      <template v-else-if="stmt.kind === 'throw_error'">
        <span class="w">エラーで止める</span>
        <ExprSlot :expr="stmt.message" accept="text" :insideStamp="insideStamp" :readonly="preview" :path="p('message')" @update="(v, d) => mutateSelf((s) => { s.message = v }, d)" />
      </template>

      <template v-else-if="stmt.kind === 'loop_ctrl'">
        <DropDown :value="stmt.action" :options="LOOP_CTRL_OPTS" :disabled="preview" @change="(v) => mutateSelf((s) => { s.action = v })" />
      </template>

      <template v-else-if="stmt.kind === 'var_decl'">
        <span class="w">変数</span>
        <span class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.name, 20) }" :value="stmt.name" @pointerdown.stop @input="mutateSelf((s) => { s.name = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">を作って</span>
        <ExprSlot :expr="stmt.init" :insideStamp="insideStamp" :readonly="preview" :path="p('init')" @update="(v, d) => mutateSelf((s) => { s.init = v }, d)" />
        <span class="w">を入れる</span>
        <DropDown v-if="isAll && !preview" :value="stmt.declKind" :options="DECL_OPTS" title="あとで書き換えるなら let" @change="(v) => mutateSelf((s) => { s.declKind = v })" />
      </template>

      <template v-else-if="stmt.kind === 'var_assign'">
        <span class="w">変数</span>
        <DropDown
          :value="stmt.name"
          :options="varOpts(stmt.name)"
          :disabled="preview"
          @change="onVarPick"
        />
        <span class="w">を</span>
        <ExprSlot :expr="stmt.value" :insideStamp="insideStamp" :readonly="preview" :path="p('value')" @update="(v, d) => mutateSelf((s) => { s.value = v }, d)" />
        <span class="w">にする</span>
      </template>

      <template v-else-if="stmt.kind === 'var_change'">
        <span class="w">変数</span>
        <DropDown
          :value="stmt.name"
          :options="varOpts(stmt.name)"
          :disabled="preview"
          @change="onVarPick"
        />
        <span class="w">を</span>
        <ExprSlot :expr="stmt.delta" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('delta')" @update="(v, d) => mutateSelf((s) => { s.delta = v }, d)" />
        <DropDown
          :value="stmt.op ?? '+='"
          :options="VAR_CHANGE_OPTS"
          :disabled="preview"
          @change="(v) => mutateSelf((s) => { s.op = v })"
        />
      </template>

      <template v-else-if="stmt.kind === 'prop_set'">
        <ExprSlot :expr="stmt.target" :insideStamp="insideStamp" :readonly="preview" :path="p('target')" @update="(v, d) => mutateSelf((s) => { s.target = v }, d)" />
        <span class="w">の項目</span>
        <span class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.prop, 20) }" :value="stmt.prop" @pointerdown.stop @input="mutateSelf((s) => { s.prop = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">を</span>
        <ExprSlot :expr="stmt.value" :insideStamp="insideStamp" :readonly="preview" :path="p('value')" @update="(v, d) => mutateSelf((s) => { s.value = v }, d)" />
        <span class="w">にする</span>
      </template>

      <template v-else-if="stmt.kind === 'list_decl'">
        <span class="w">リスト</span>
        <span class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.name, 20) }" :value="stmt.name" @pointerdown.stop @input="mutateSelf((s) => { s.name = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <template v-if="stmt.items.length === 0">
          <span class="w">を作る</span>
        </template>
        <template v-else>
          <span class="w">を作って</span>
          <ExprSlot
            v-for="(it, idx) in stmt.items"
            :key="idx"
            :expr="it"
            :insideStamp="insideStamp"
            :readonly="preview"
            :path="p('items', idx)"
            @update="(v, d) => mutateSelf((s) => { s.items[idx] = v }, d)"
          />
          <span class="w">を入れる</span>
        </template>
        <span v-if="!preview" class="arrows" @pointerdown.stop>
          <button
            v-if="stmt.items.length > 0"
            type="button"
            class="arrow"
            title="最後の初期値を減らす"
            aria-label="最後の初期値を減らす"
            @click.stop="mutateSelf((s) => { s.items.pop() })"
          >◀</button>
          <button
            type="button"
            class="arrow"
            title="初期値を追加"
            aria-label="初期値を追加"
            @click.stop="mutateSelf((s) => { s.items.push(strLit('')) })"
          >▶</button>
        </span>
        <DropDown v-if="isAll && !preview" :value="stmt.declKind" :options="DECL_OPTS" title="変数そのものを丸ごと入れ替えるなら let" @change="(v) => mutateSelf((s) => { s.declKind = v })" />
      </template>

      <template v-else-if="stmt.kind === 'list_push'">
        <ExprSlot :expr="stmt.item" :insideStamp="insideStamp" :readonly="preview" :path="p('item')" @update="(v, d) => mutateSelf((s) => { s.item = v }, d)" />
        <span class="w">を リスト</span>
        <DropDown v-if="declaredLists.length > 0" :value="stmt.name" :options="listOpts(stmt.name)" :disabled="preview" @change="onListPick" />
        <span v-else class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.name, 20) }" :value="stmt.name" @pointerdown.stop @input="mutateSelf((s) => { s.name = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">に追加</span>
      </template>

      <template v-else-if="stmt.kind === 'list_delete_at'">
        <span class="w">リスト</span>
        <DropDown v-if="declaredLists.length > 0" :value="stmt.name" :options="listOpts(stmt.name)" :disabled="preview" @change="onListPick" />
        <span v-else class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.name, 20) }" :value="stmt.name" @pointerdown.stop @input="mutateSelf((s) => { s.name = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">の</span>
        <ExprSlot :expr="stmt.index" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('index')" @update="(v, d) => mutateSelf((s) => { s.index = v }, d)" />
        <span class="w">番目を削除</span>
      </template>

      <template v-else-if="stmt.kind === 'list_clear'">
        <span class="w">リスト</span>
        <DropDown v-if="declaredLists.length > 0" :value="stmt.name" :options="listOpts(stmt.name)" :disabled="preview" @change="onListPick" />
        <span v-else class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.name, 20) }" :value="stmt.name" @pointerdown.stop @input="mutateSelf((s) => { s.name = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">のすべてを削除</span>
      </template>

      <template v-else-if="stmt.kind === 'list_insert_at'">
        <ExprSlot :expr="stmt.item" :insideStamp="insideStamp" :readonly="preview" :path="p('item')" @update="(v, d) => mutateSelf((s) => { s.item = v }, d)" />
        <span class="w">を リスト</span>
        <DropDown v-if="declaredLists.length > 0" :value="stmt.name" :options="listOpts(stmt.name)" :disabled="preview" @change="onListPick" />
        <span v-else class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.name, 20) }" :value="stmt.name" @pointerdown.stop @input="mutateSelf((s) => { s.name = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">の</span>
        <ExprSlot :expr="stmt.index" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('index')" @update="(v, d) => mutateSelf((s) => { s.index = v }, d)" />
        <span class="w">番目に挿入</span>
      </template>

      <template v-else-if="stmt.kind === 'list_replace_at'">
        <span class="w">リスト</span>
        <DropDown v-if="declaredLists.length > 0" :value="stmt.name" :options="listOpts(stmt.name)" :disabled="preview" @change="onListPick" />
        <span v-else class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.name, 20) }" :value="stmt.name" @pointerdown.stop @input="mutateSelf((s) => { s.name = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">の</span>
        <ExprSlot :expr="stmt.index" accept="num" :insideStamp="insideStamp" :readonly="preview" :path="p('index')" @update="(v, d) => mutateSelf((s) => { s.index = v }, d)" />
        <span class="w">番目を</span>
        <ExprSlot :expr="stmt.item" :insideStamp="insideStamp" :readonly="preview" :path="p('item')" @update="(v, d) => mutateSelf((s) => { s.item = v }, d)" />
        <span class="w">で置き換える</span>
      </template>

      <template v-else-if="stmt.kind === 'chest_raw_set'">
        <span class="w">Chest キー</span>
        <ExprSlot :expr="stmt.key" accept="text" :readonly="preview" :path="p('key')" @update="(v, d) => mutateSelf((s) => { s.key = v }, d)" />
        <span class="w">に</span>
        <ExprSlot :expr="stmt.value" :readonly="preview" :path="p('value')" @update="(v, d) => mutateSelf((s) => { s.value = v }, d)" />
        <span class="w">を保存</span>
      </template>

      <template v-else-if="stmt.kind === 'chest_raw_incr'">
        <span class="w">Chest キー</span>
        <ExprSlot :expr="stmt.key" accept="text" :readonly="preview" :path="p('key')" @update="(v, d) => mutateSelf((s) => { s.key = v }, d)" />
        <span class="w">を</span>
        <ExprSlot :expr="stmt.delta" accept="num" :readonly="preview" :path="p('delta')" @update="(v, d) => mutateSelf((s) => { s.delta = v }, d)" />
        <span class="w">増やす</span>
      </template>

      <template v-else-if="stmt.kind === 'chest_raw_delete'">
        <span class="w">Chest キー</span>
        <ExprSlot :expr="stmt.key" accept="text" :readonly="preview" :path="p('key')" @update="(v, d) => mutateSelf((s) => { s.key = v }, d)" />
        <span class="w">を消す</span>
      </template>

      <template v-else-if="stmt.kind === 'repeat_n'">
        <ExprSlot :expr="stmt.count" accept="num" :readonly="preview" :path="p('count')" @update="(v, d) => mutateSelf((s) => { s.count = v }, d)" />
        <span class="w">回くり返す</span>
      </template>

      <template v-else-if="stmt.kind === 'for_of'">
        <ExprSlot :expr="stmt.list" :readonly="preview" :path="p('list')" @update="(v, d) => mutateSelf((s) => { s.list = v }, d)" />
        <span class="w">の各</span>
        <span class="lit">
          <input type="text" class="lit-input" :disabled="preview" :style="{ width: inputWidth(stmt.itemVar, 20) }" :value="stmt.itemVar" @pointerdown.stop @input="mutateSelf((s) => { s.itemVar = ($event.target as HTMLInputElement).value }, true)" />
        </span>
        <span class="w">について</span>
      </template>

      <template v-else-if="stmt.kind === 'try_catch_raw'">
        <span class="w">try</span>
      </template>

      <template v-else-if="stmt.kind === 'raw_js_stmt'">
        <span class="w">JS</span>
        <span class="lit">
          <input type="text" class="lit-input mono" spellcheck="false" :disabled="preview" :style="{ width: fitWidth(stmt.code, 120, { mono: true, size: 12 }) }" :value="stmt.code" @pointerdown.stop @input="mutateSelf((s) => { s.code = ($event.target as HTMLInputElement).value }, true)" />
        </span>
      </template>

      <button
        v-if="!preview && (hasComment || commentOpen)"
        ref="commentBtnEl"
        type="button"
        class="blk-comment-btn"
        :title="stmt.comment?.trim() || 'コメント'"
        aria-label="コメントを編集"
        @pointerdown.stop
        @click.stop="commentOpen = !commentOpen"
      >//</button>

      <button
        v-if="badge?.warning"
        type="button"
        class="blk-warn"
        title="注意"
        aria-label="注意を見る"
        @pointerdown.stop
        @click.stop="showBubble(stmt.id, badge!.warning!, true)"
      >!</button>
    </div>

    <!-- 詳細設定 -->
    <div v-if="showDetails && !preview" ref="detailsEl" class="blk-row blk-details" @pointerdown.stop>
      <template v-if="stmt.kind === 'payout' || stmt.kind === 'bell_send' || stmt.kind === 'offer_create' || stmt.kind === 'menu_open'">
        <label class="blk-check">
          <input type="checkbox" :checked="Boolean(stmt.customTo)" @change="toggleCustomRecipient(($event.target as HTMLInputElement).checked, 'customTo')" />
          <span>送り先を別に指定</span>
        </label>
      </template>
      <template v-if="stmt.kind === 'attr_incr' || stmt.kind === 'attr_set'">
        <label class="blk-check">
          <input type="checkbox" :checked="Boolean(stmt.customCustomer)" @change="toggleCustomRecipient(($event.target as HTMLInputElement).checked, 'customCustomer')" />
          <span>対象顧客を別に指定</span>
        </label>
      </template>
      <template v-if="stmt.kind === 'cashback_pct' || stmt.kind === 'payout'">
        <span class="w">明細メモ</span>
        <span class="lit">
          <input type="text" class="lit-input" maxlength="64" :style="{ width: inputWidth(stmt.memo ?? '', 60, { placeholder: '例: 来店ポイント' }) }" :value="stmt.memo ?? ''" placeholder="例: 来店ポイント" @input="mutateSelf((s) => { s.memo = ($event.target as HTMLInputElement).value }, true)" />
        </span>
      </template>
      <template v-if="stmt.kind === 'payout'">
        <span class="w">最大</span>
        <span class="lit">
          <input type="text" inputmode="numeric" class="lit-input num" :style="{ width: numWidth(stmt.maxG ?? 1000) }" :value="stmt.maxG ?? 1000" @input="mutateSelf((s) => { s.maxG = safeNum(($event.target as HTMLInputElement).value, 1000) }, true)" />
        </span>
        <span class="w">G</span>
        <template v-if="isAll">
          <span class="w">キー枝番</span>
          <span class="lit">
            <input type="text" class="lit-input" :style="{ width: inputWidth(stmt.keySuffix ?? '', 30, { placeholder: '自動' }) }" :value="stmt.keySuffix ?? ''" placeholder="自動" @input="mutateSelf((s) => { s.keySuffix = ($event.target as HTMLInputElement).value }, true)" />
          </span>
        </template>
      </template>
      <template v-if="stmt.kind === 'offer_create'">
        <label class="blk-check">
          <input type="checkbox" :checked="Boolean(stmt.expiresInHours)" @change="toggleOptionalOfferField(($event.target as HTMLInputElement).checked, 'expiresInHours')" />
          <span>応答期限(時)</span>
        </label>
        <ExprSlot v-if="stmt.expiresInHours" :expr="stmt.expiresInHours" accept="num" :path="p('expiresInHours')" @update="(v, d) => mutateSelf((s) => { s.expiresInHours = v }, d)" />
        <label class="blk-check">
          <input type="checkbox" :checked="Boolean(stmt.start)" @change="toggleOptionalOfferField(($event.target as HTMLInputElement).checked, 'start')" />
          <span>開始日</span>
        </label>
        <ExprSlot v-if="stmt.start" :expr="stmt.start" accept="text" :path="p('start')" @update="(v, d) => mutateSelf((s) => { s.start = v }, d)" />
      </template>
      <template v-if="stmt.kind === 'allay_call'">
        <label class="blk-check">
          <input type="checkbox" :checked="stmt.passCustomer" @change="mutateSelf((s) => { s.passCustomer = ($event.target as HTMLInputElement).checked; if (!s.passCustomer) delete s.customCustomer })" />
          <span>お客さんIDを渡す</span>
        </label>
        <label v-if="stmt.passCustomer" class="blk-check">
          <input type="checkbox" :checked="Boolean(stmt.customCustomer)" @change="toggleCustomRecipient(($event.target as HTMLInputElement).checked, 'customCustomer')" />
          <span>対象顧客を別に指定</span>
        </label>
        <span class="w">戻り値の変数名</span>
        <span class="lit">
          <input type="text" class="lit-input" :style="{ width: inputWidth(stmt.bindVar ?? '', 44, { placeholder: 'なし' }) }" :value="stmt.bindVar ?? ''" placeholder="なし" @input="mutateSelf((s) => { const v = ($event.target as HTMLInputElement).value.trim(); if (v) s.bindVar = v; else delete s.bindVar }, true)" />
        </span>
        <template v-if="isAll">
          <span class="w">キー枝番</span>
          <span class="lit">
            <input type="text" class="lit-input" :style="{ width: inputWidth(stmt.keySuffix ?? '', 30, { placeholder: '自動' }) }" :value="stmt.keySuffix ?? ''" placeholder="自動" @input="mutateSelf((s) => { s.keySuffix = ($event.target as HTMLInputElement).value }, true)" />
          </span>
        </template>
      </template>
      <template v-if="stmt.kind === 'first_visit'">
        <span class="w">記録名</span>
        <span class="lit">
          <input type="text" class="lit-input" :style="{ width: inputWidth(stmt.recordName, 20) }" :value="stmt.recordName" @input="mutateSelf((s) => { s.recordName = ($event.target as HTMLInputElement).value }, true)" />
        </span>
      </template>
    </div>

    <!-- C ブロックの口と腕 -->
    <template v-if="stmt.kind === 'stamp_card'">
      <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="stmt.onComplete" :containerId="stmt.id + ':onComplete'" :insideStamp="true" /></div>
      <div :ref="regLabel" class="blk-row c-label" @pointerdown="onRowPointerDown"><span class="w">たまっている途中なら</span></div>
      <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="stmt.onProgress" :containerId="stmt.id + ':onProgress'" :insideStamp="true" /></div>
      <div class="c-foot" @pointerdown="onRowPointerDown" />
    </template>

    <template v-else-if="stmt.kind === 'first_visit' || stmt.kind === 'time_window'">
      <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="stmt.thenBody" :containerId="stmt.id + ':thenBody'" :insideStamp="insideStamp" /></div>
      <div :ref="regLabel" class="blk-row c-label" @pointerdown="onRowPointerDown">
        <span class="w">{{ stmt.kind === 'first_visit' ? '2回目以降なら' : 'それ以外の時間なら' }}</span>
      </div>
      <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="stmt.elseBody" :containerId="stmt.id + ':elseBody'" :insideStamp="insideStamp" /></div>
      <div class="c-foot" @pointerdown="onRowPointerDown" />
    </template>

    <template v-else-if="stmt.kind === 'rank_up_check' || stmt.kind === 'safe_try' || stmt.kind === 'repeat_n' || stmt.kind === 'for_of'">
      <div :ref="regMouth" class="c-mouth">
        <StmtStack
          v-if="!preview"
          :list="stmt.kind === 'rank_up_check' ? stmt.thenBody : stmt.body"
          :containerId="stmt.id + (stmt.kind === 'rank_up_check' ? ':thenBody' : ':body')"
          :insideStamp="insideStamp"
        />
      </div>
      <div class="c-foot" @pointerdown="onRowPointerDown" />
    </template>

    <template v-else-if="stmt.kind === 'if_stmt'">
      <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="stmt.thenBody" :containerId="stmt.id + ':thenBody'" :insideStamp="insideStamp" /></div>
      <template v-for="(br, bIdx) in stmt.elseIfs" :key="br.id">
        <div :ref="regLabel" class="blk-row c-label" @pointerdown="onRowPointerDown">
          <span class="w">でなければ、もし</span>
          <ExprSlot :expr="br.cond" accept="bool" :insideStamp="insideStamp" :readonly="preview" :path="p('elseIfs', bIdx, 'cond')" @update="(v, d) => mutateSelf((s) => { s.elseIfs[bIdx].cond = v }, d)" />
          <span class="w">なら</span>
          <button v-if="!preview" type="button" class="blk-btn blk-btn-icon" title="この条件を外す" aria-label="この条件を外す" @pointerdown.stop @click.stop="mutateSelf((s) => { s.elseIfs.splice(bIdx, 1) })">×</button>
        </div>
        <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="br.body" :containerId="stmt.id + ':elseIf_' + br.id" :insideStamp="insideStamp" /></div>
      </template>
      <div :ref="regLabel" class="blk-row c-label" @pointerdown="onRowPointerDown">
        <span class="w">でなければ</span>
        <button v-if="!preview" type="button" class="blk-btn" @pointerdown.stop @click.stop="addElseIf">＋ 条件</button>
      </div>
      <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="stmt.elseBody" :containerId="stmt.id + ':elseBody'" :insideStamp="insideStamp" /></div>
      <div class="c-foot" @pointerdown="onRowPointerDown" />
    </template>

    <template v-else-if="stmt.kind === 'try_catch_raw'">
      <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="stmt.tryBody" :containerId="stmt.id + ':tryBody'" :insideStamp="insideStamp" /></div>
      <div :ref="regLabel" class="blk-row c-label" @pointerdown="onRowPointerDown">
        <span class="w">catch</span>
        <span class="lit" @pointerdown.stop>
          <input type="text" class="lit-input mono" :disabled="preview" :style="{ width: fitWidth(stmt.errVar, 14, { mono: true, size: 12 }) }" :value="stmt.errVar" @input="mutateSelf((s) => { s.errVar = ($event.target as HTMLInputElement).value }, true)" />
        </span>
      </div>
      <div :ref="regMouth" class="c-mouth"><StmtStack v-if="!preview" :list="stmt.catchBody" :containerId="stmt.id + ':catchBody'" :insideStamp="insideStamp" /></div>
      <div class="c-foot" @pointerdown="onRowPointerDown" />
    </template>

    <FloatMenu
      v-if="!preview"
      :open="commentOpen"
      :anchor="commentBtnEl ?? headEl"
      :width="240"
      title="コメント"
      focusSelector=".blk-note-input"
      @close="closeComment"
    >
      <div class="blk-note-box">
        <textarea
          class="blk-note-input"
          rows="3"
          :value="stmt.comment ?? ''"
          placeholder="このブロックへのメモ（JS の // コメント）"
          @input="mutateSelf((s) => { s.comment = ($event.target as HTMLTextAreaElement).value }, true)"
        />
        <div v-if="hasComment" class="blk-note-foot">
          <button type="button" class="link-btn is-danger" @click="clearComment">コメントを削除</button>
        </div>
      </div>
    </FloatMenu>

    <FloatMenu v-if="!preview" :open="menuOpen" :anchor="rootEl" :point="menuPoint" :width="220" title="ブロック" @close="menuOpen = false">
      <button type="button" class="menu-item" @click="menuAction(addBelow)">この下にブロックを追加</button>
      <button v-if="index > 0" type="button" class="menu-item" @click="menuAction(() => moveExistingBlock(stmt.id, containerId, index - 1, 'single'))">上へ移動</button>
      <button v-if="index < total - 1" type="button" class="menu-item" @click="menuAction(() => moveExistingBlock(stmt.id, containerId, index + 2, 'single'))">下へ移動</button>
      <button
        v-if="stmt.kind === 'var_decl'"
        type="button"
        class="menu-item"
        @click="menuAction(() => openVarDialog('rename_var', (stmt as any).name, (stmt as any).name))"
      >変数名を変更（参照も一括）</button>
      <button
        v-if="stmt.kind === 'list_decl'"
        type="button"
        class="menu-item"
        @click="menuAction(() => openVarDialog('rename_list', (stmt as any).name, (stmt as any).name))"
      >リスト名を変更（参照も一括）</button>
      <button type="button" class="menu-item" @click="menuAction(() => duplicateSingleBlock(stmt, containerId, index + 1))">複製</button>
      <button v-if="hasDetails" type="button" class="menu-item" @click="menuAction(() => (showDetails = !showDetails))">{{ showDetails ? '詳細を閉じる' : '詳細設定' }}</button>
      <button type="button" class="menu-item" @click="menuAction(() => (commentOpen = true))">{{ hasComment ? 'コメントを編集' : 'コメントを付ける' }}</button>
      <button v-if="hasComment" type="button" class="menu-item" @click="menuAction(clearComment)">コメントを削除</button>
      <button v-if="!containerId.startsWith('scratch:')" type="button" class="menu-item" @click="menuAction(() => parkBlockToScratchpad(stmt.id))">仮置きへ（コードから外す）</button>
      <div class="menu-sep" />
      <button type="button" class="menu-item is-danger" @click="menuAction(() => deleteBlock(stmt.id, 'single'))">削除</button>
    </FloatMenu>
  </div>
</template>
