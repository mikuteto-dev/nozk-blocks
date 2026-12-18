import { computed, nextTick, reactive, watch } from 'vue'
import { declaredListNames, declaredVarNames, programActiveEvents } from '../core/catalog'
import { compileProgram, type CompileOutput } from '../core/compiler'
import { decompileJsToProgram } from '../core/decompiler'
import {
  boolLit,
  cloneStmt,
  deepClone,
  extractFromProgram,
  getActiveStmtRoots,
  getChildStmtLists,
  inspectAndOptimizeIR,
  isAncestorOfContainer,
  nextBlockId,
  numLit,
  resolveListByContainerId,
  strLit,
  type BlockProgram,
  type ExprNode,
  type StmtNode,
} from '../core/ir'
import {
  DEFAULT_SHOP_ENV,
  HOPPER_EVENT_ORDER,
  TRIGGERS,
  normalizeShopEnv,
  type AllEventType,
  type HopperEventType,
  type ShopEnvironment,
  type TriggerType,
} from '../core/nozkSpec'
import { simulatePreviewVars, type PreviewContext } from '../core/preview'
import {
  SAMPLE_CUSTOMERS,
  buildSimulatedEventPayload,
  createInitialWorldState,
  makeJstIsoAtHour,
  runSimulatedPayment,
  type SimulatedPaymentInput,
  type SimulatorWorldState,
} from '../core/simulator'
import type { LintFinding } from '../core/linter'
import { findStaleReads } from '../core/staleReads'

interface HistorySnapshot {
  program: BlockProgram
  codeText: string
}

const STORAGE_KEY = 'nozk_blocks'

function loadPersisted(): { program: BlockProgram; shopEnv: ShopEnvironment; paletteMode: 'easy' | 'all' } | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && parsed.program && Array.isArray(parsed.program.body)) {
      return {
        program: parsed.program,
        shopEnv: normalizeShopEnv(parsed.shopEnv),
        paletteMode: parsed.paletteMode === 'all' ? 'all' : 'easy',
      }
    }
  } catch {}
  return null
}

const persisted = typeof window !== 'undefined' ? loadPersisted() : null
const initialProgram: BlockProgram = persisted?.program ?? { body: [] }
const initialEnv: ShopEnvironment = persisted?.shopEnv ?? normalizeShopEnv(DEFAULT_SHOP_ENV)
const initialCompiled = compileWithEnv(initialProgram, initialEnv)

export const studioState = reactive({
  program: initialProgram,
  codeText: initialCompiled.code,
  compiled: initialCompiled as CompileOutput,
  decompileError: null as { message: string; line: number } | null,
  paletteMode: (persisted?.paletteMode ?? 'easy') as 'easy' | 'all',
  shopEnv: initialEnv as ShopEnvironment,
  showShopModal: false,
  highlightedBlockIds: [] as string[],
  toastMessage: null as string | null,

  view: 'blocks' as 'blocks' | 'code' | 'test',
  rightTab: 'code' as 'code' | 'test',

  undoStack: [] as HistorySnapshot[],
  redoStack: [] as HistorySnapshot[],

  // Simulator state
  simWorld: createInitialWorldState() as SimulatorWorldState,
  simCustomerId: SAMPLE_CUSTOMERS[0].id,
  simTerminalId: '1',
  simAmount: 1200,
  simShopId: '101',
  simQuantity: 2,
  simFormId: 'fm_wishlist',
  simFormValues: { item: 'minecraft:diamond', max: 100, friend: 'Hanako_Craft' } as Record<string, string | number>,
  simMenuId: 'mn_3f2a9c1b7d40',
  simButtonKey: 'exchange',
  simAuctionItem: 'DIAMOND',
  simAuctionBuyout: 80,
  simAuctionCount: 1,
  simAuctionEnchant: '',
  simDecreeItem: 'DIAMOND',
  simDecreeQty: 10,
  simDecreeReward: 1800,
  simCalledFn: 'add-points',
  simCallerId: 'sample-shop',
  simCallerName: 'サンプル商店',
  simCalledArgsJson: '{"n":12,"item":"DIAMOND","qty":2}',
  simCalledWithCustomer: true,
  simHourMode: 'now' as 'now' | '21' | '12' | '1',
  simBusy: false,
  simBanner: null as { kind: 'ok' | 'warn' | 'err'; text: string } | null,
  dryRunFindings: [] as LintFinding[],
})

export const irOptimizations = computed(() => inspectAndOptimizeIR(studioState.program, false).suggestions)
export const declaredVars = computed(() => declaredVarNames(studioState.program))
export const declaredLists = computed(() => declaredListNames(studioState.program))
export const activeEvents = computed(() => programActiveEvents(studioState.program))

function compileCurrent(prog: BlockProgram): CompileOutput {
  return compileWithEnv(prog, studioState.shopEnv)
}

function compileWithEnv(prog: BlockProgram, env: ShopEnvironment): CompileOutput {
  const out = compileProgram(prog, {
    hornTemplates: env.hornTemplates,
    casinoLicensed: Boolean(env.casinoLicensed),
  })
  const labelFor = (key: string) => {
    if (key.startsWith('attr:')) {
      const k = key.slice(5)
      return `名簿「${env.attrs.find((a) => a.key === k)?.name ?? k}」`
    }
    const [, scope, ...name] = key.split(':')
    return `${scope === 'shop' ? '店' : '客'}メモ「${name.join(':')}」`
  }
  for (const s of findStaleReads(prog, labelFor)) {
    const msg = `${s.label} をこのあと更新しています。ここでは更新前の値が使われます（更新した後に置くと最新の値になります）。`
    out.blockBadges[s.blockId] = { ...out.blockBadges[s.blockId], warning: msg }
    const line = Number(Object.keys(out.lineToBlockIds).find((l) => out.lineToBlockIds[Number(l)]?.includes(s.blockId)) ?? 1)
    out.analysis.findings.push({ rule: 'stale_read', severity: 'risk', line, col: 0, message: msg })
  }
  return out
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let pendingBeforeDebounce: HistorySnapshot | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null

export function showToast(msg: string): void {
  studioState.toastMessage = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    studioState.toastMessage = null
  }, 2400)
}

function pushUndoSnapshot(snap: HistorySnapshot): void {
  studioState.undoStack.push(deepClone(snap))
  if (studioState.undoStack.length > 60) studioState.undoStack.shift()
  studioState.redoStack = []
}

function currentSnapshot(): HistorySnapshot {
  return {
    program: deepClone(studioState.program),
    codeText: studioState.codeText,
  }
}

export function commitBlockMutation(mutator: (prog: BlockProgram) => void, debounced = false): void {
  if (debounced) {
    if (!pendingBeforeDebounce) {
      pendingBeforeDebounce = currentSnapshot()
    }
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      if (pendingBeforeDebounce) {
        pushUndoSnapshot(pendingBeforeDebounce)
        pendingBeforeDebounce = null
      }
      debounceTimer = null
    }, 380)
  } else {
    if (debounceTimer && pendingBeforeDebounce) {
      clearTimeout(debounceTimer)
      pushUndoSnapshot(pendingBeforeDebounce)
      pendingBeforeDebounce = null
      debounceTimer = null
    }
    pushUndoSnapshot(currentSnapshot())
  }

  mutator(studioState.program)
  const out = compileCurrent(studioState.program)
  studioState.compiled = out
  studioState.codeText = out.code
  studioState.decompileError = null
}

export function setProgramTrigger(next: TriggerType): void {
  commitBlockMutation((prog) => {
    if (next === 'terminal.paid') delete prog.trigger
    else prog.trigger = next
  })
}

export function addHopperHandler(eventType?: HopperEventType): void {
  const used = new Set((studioState.program.handlers ?? []).map((h) => h.eventType))
  const pick = eventType ?? HOPPER_EVENT_ORDER.find((t) => !used.has(t))
  if (!pick) {
    showToast('Hopper のイベント帽子はすべて追加済みです')
    return
  }
  if (used.has(pick)) {
    showToast('同じイベントの帽子がすでにあります')
    return
  }
  commitBlockMutation((prog) => {
    if (!prog.handlers) prog.handlers = []
    prog.handlers.push({ id: nextBlockId('hat'), eventType: pick, body: [] })
  })
}

export function changeHopperHandlerType(handlerId: string, next: HopperEventType): void {
  if (studioState.program.handlers?.some((h) => h.id !== handlerId && h.eventType === next)) {
    showToast('同じイベントの帽子がすでにあります')
    return
  }
  commitBlockMutation((prog) => {
    const hit = prog.handlers?.find((h) => h.id === handlerId)
    if (hit) hit.eventType = next
  })
}

export function removeHopperHandler(handlerId: string): void {
  commitBlockMutation((prog) => {
    if (!prog.handlers) return
    prog.handlers = prog.handlers.filter((h) => h.id !== handlerId)
    if (prog.handlers.length === 0) delete prog.handlers
  })
}

export function updateFromJsEditor(newCode: string): void {
  if (!pendingBeforeDebounce) {
    pendingBeforeDebounce = currentSnapshot()
  }
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    if (pendingBeforeDebounce) {
      pushUndoSnapshot(pendingBeforeDebounce)
      pendingBeforeDebounce = null
    }
    debounceTimer = null
  }, 450)

  studioState.codeText = newCode
  const res = decompileJsToProgram(newCode)
  if (res.ok && res.program) {
    res.program.scratchpad = studioState.program.scratchpad
    // Preserve explicit trigger selection if JS had no trigger-specific hints
    if (!res.program.trigger && studioState.program.trigger && res.program.body.length === 0 && !res.program.handlers?.length) {
      res.program.trigger = studioState.program.trigger
    }
    studioState.program = res.program
    studioState.compiled = compileCurrent(studioState.program)
    studioState.decompileError = null
    if (hasAdvancedBlocks(res.program)) {
      studioState.paletteMode = 'all'
    }
  } else {
    studioState.decompileError = {
      message: res.error ?? '構文エラー',
      line: res.line ?? 1,
    }
  }
}

export function formatJsFromBlocks(): void {
  const out = compileCurrent(studioState.program)
  studioState.compiled = out
  studioState.codeText = out.code
  studioState.decompileError = null
  showToast('コードを整形しました')
}

function hasAdvancedBlocks(prog: BlockProgram): boolean {
  return /"kind":"(raw_js_stmt|raw_js_expr|chest_raw_set|chest_raw_incr|chest_raw_delete|chest_raw_get|try_catch_raw|obj_lit|prop_get|prop_set|list_filter|list_map|list_sort|seq_includes|str_slice|str_split|parse_int|loop_ctrl)"/.test(
    JSON.stringify(getActiveStmtRoots(prog)),
  )
}

export function undoStudio(): void {
  if (debounceTimer && pendingBeforeDebounce) {
    clearTimeout(debounceTimer)
    pushUndoSnapshot(pendingBeforeDebounce)
    pendingBeforeDebounce = null
    debounceTimer = null
  }
  const prev = studioState.undoStack.pop()
  if (!prev) return
  studioState.redoStack.push(currentSnapshot())
  studioState.program = prev.program
  studioState.compiled = compileCurrent(studioState.program)
  studioState.codeText = prev.codeText
  studioState.decompileError = null
}

export function redoStudio(): void {
  const next = studioState.redoStack.pop()
  if (!next) return
  studioState.undoStack.push(currentSnapshot())
  studioState.program = next.program
  studioState.compiled = compileCurrent(studioState.program)
  studioState.codeText = next.codeText
  studioState.decompileError = null
}

export function applyTierBOptimizations(): void {
  const count = irOptimizations.value.length
  if (count === 0) return
  commitBlockMutation((prog) => {
    const res = inspectAndOptimizeIR(prog, true)
    prog.body = res.program.body
    prog.handlers = res.program.handlers
  })
  showToast(`${count}箇所のブロックを統合して燃料を最適化しました`)
}

function prepareNewBlock(stmt: StmtNode, containerId = 'root'): void {
  if (stmt.kind === 'horn_send' && !stmt.template) {
    const tpl = studioState.shopEnv.hornTemplates[0]
    if (tpl) {
      stmt.template = tpl.key
      stmt.values = defaultHornValues(tpl.vars)
    }
  }
  if (stmt.kind === 'menu_open') {
    const firstMenu = studioState.shopEnv.menus?.[0]
    if (firstMenu && !studioState.shopEnv.menus.some((m) => m.id === stmt.menu)) {
      stmt.menu = firstMenu.id
    }
  }
  const inHopperHat = containerId.startsWith('handler:')
  const trig = studioState.program.trigger ?? 'terminal.paid'
  const hasCust = inHopperHat || TRIGGERS[trig].hasCustomer
  if (!hasCust) {
    if ((stmt.kind === 'bell_send' || stmt.kind === 'payout' || stmt.kind === 'offer_create' || stmt.kind === 'menu_open') && !stmt.customTo) {
      stmt.customTo = strLit(SAMPLE_CUSTOMERS[0].id)
    }
    if ((stmt.kind === 'attr_incr' || stmt.kind === 'attr_set') && !stmt.customCustomer) {
      stmt.customCustomer = strLit(SAMPLE_CUSTOMERS[0].id)
    }
    if ((stmt.kind === 'record_incr' || stmt.kind === 'record_set' || stmt.kind === 'record_delete') && stmt.scope === 'customer') {
      stmt.scope = 'shop'
    }
  }
}

export function defaultHornValues(vars: Record<string, 'num' | 'player' | 'item'>, prev: Record<string, ExprNode> = {}) {
  const out: Record<string, ExprNode> = {}
  for (const [vk, vt] of Object.entries(vars)) {
    if (prev[vk]) out[vk] = prev[vk]
    else if (vt === 'player') out[vk] = { kind: 'event_field', field: 'customer_name' }
    else if (vt === 'item') out[vk] = { kind: 'str_lit', value: 'DIAMOND' }
    else out[vk] = { kind: 'event_field', field: 'amount' }
  }
  return out
}

export function insertBlockIntoContainer(stmt: StmtNode, containerId = 'root', index?: number): void {
  prepareNewBlock(stmt, containerId)
  commitBlockMutation((prog) => {
    if (containerId === 'scratch:new') {
      if (!prog.scratchpad) prog.scratchpad = []
      prog.scratchpad.push({
        id: nextBlockId('pad'),
        title: '仮置きブロック',
        blocks: [stmt],
      })
      return
    }
    const targetRoot = resolveListByContainerId(prog, containerId.startsWith('handler:') ? containerId : 'root') ?? prog.body
    let addedTopDecl = false
    if ((stmt.kind === 'var_assign' || stmt.kind === 'var_change') && stmt.name.trim()) {
      const existing = declaredVarNames(prog)
      if (!existing.includes(stmt.name.trim())) {
        let topIdx = 0
        while (topIdx < targetRoot.length && (targetRoot[topIdx].kind === 'var_decl' || targetRoot[topIdx].kind === 'list_decl')) {
          topIdx++
        }
        targetRoot.splice(topIdx, 0, {
          id: nextBlockId(),
          kind: 'var_decl',
          declKind: 'let',
          name: stmt.name.trim(),
          init: numLit(0),
        })
        const isSameRoot = containerId === 'root' || (containerId.startsWith('handler:') && resolveListByContainerId(prog, containerId) === targetRoot)
        addedTopDecl = isSameRoot && index !== undefined && index >= topIdx
      }
    }
    const list = resolveListByContainerId(prog, containerId) ?? prog.body
    const adjIndex = index !== undefined ? index + (addedTopDecl ? 1 : 0) : undefined
    const pos = adjIndex !== undefined ? Math.max(0, Math.min(list.length, adjIndex)) : list.length
    list.splice(pos, 0, stmt)
  })
  pulseBlock(stmt.id)
}

export function moveExistingBlock(
  stmtId: string,
  targetContainerId: string,
  targetIndex: number,
  mode: 'single' | 'stack' = 'single',
): void {
  commitBlockMutation((prog) => {
    const targetListBefore =
      targetContainerId === 'scratch:new' ? null : resolveListByContainerId(prog, targetContainerId)
    let adjustedIdx = targetIndex
    if (targetListBefore) {
      const oldIdx = targetListBefore.findIndex((s) => s.id === stmtId)
      if (oldIdx >= 0) {
        const countRemoving = mode === 'stack' ? targetListBefore.length - oldIdx : 1
        if (targetIndex > oldIdx) {
          adjustedIdx = Math.max(oldIdx, targetIndex - countRemoving)
        }
      }
    }

    const extracted = extractFromProgram(prog, stmtId, mode)
    if (extracted.length === 0) return
    if (extracted.some((node) => isAncestorOfContainer(node, targetContainerId))) {
      prog.body.push(...extracted)
      return
    }

    if (targetContainerId === 'scratch:new') {
      if (!prog.scratchpad) prog.scratchpad = []
      prog.scratchpad.push({
        id: nextBlockId('pad'),
        title: '仮置き',
        blocks: extracted,
      })
      return
    }

    const dest = resolveListByContainerId(prog, targetContainerId) ?? prog.body
    const clamped = Math.max(0, Math.min(dest.length, adjustedIdx))
    dest.splice(clamped, 0, ...extracted)
  })
  pulseBlock(stmtId)
}

export function parkBlockToScratchpad(stmtId: string): void {
  moveExistingBlock(stmtId, 'scratch:new', 0, 'single')
  showToast('仮置きスペースへ移動しました（コードからは除外されます）')
}

export function duplicateSingleBlock(stmt: StmtNode, containerId: string, indexAfter: number): void {
  const copy = cloneStmt(stmt, true)
  insertBlockIntoContainer(copy, containerId, indexAfter)
}

export function deleteBlock(stmtId: string, mode: 'single' | 'stack' = 'single'): void {
  commitBlockMutation((prog) => {
    extractFromProgram(prog, stmtId, mode)
  })
}

export type SlotPath = Array<string | number>

function findStmtById(prog: BlockProgram, id: string): StmtNode | null {
  const walk = (list: StmtNode[]): StmtNode | null => {
    for (const s of list) {
      if (s.id === id) return s
      for (const ch of getChildStmtLists(s)) {
        const hit = walk(ch.list)
        if (hit) return hit
      }
    }
    return null
  }
  for (const root of getActiveStmtRoots(prog)) {
    const hit = walk(root)
    if (hit) return hit
  }
  return (prog.scratchpad ?? []).reduce<StmtNode | null>((acc, g) => acc ?? walk(g.blocks), null)
}

const VIRTUAL_LISTS: Record<string, string> = { $parts: 'parts', $args: 'args' }

function realKeys(stmt: any, keys: Array<string | number>): Array<string | number> | null {
  const v = VIRTUAL_LISTS[String(keys[0])]
  if (!v) return keys
  if (keys.length === 1) return null
  const list = stmt[v] as ExprNode[]
  return list.length === 1 ? [v, 0, ...keys.slice(1)] : [v, ...keys.slice(2)]
}

export function virtualListValue(list: ExprNode[]): ExprNode {
  return list.length === 1 ? list[0] : { kind: 'text_join', parts: list }
}

export function getExprAt(prog: BlockProgram, path: SlotPath): ExprNode | undefined {
  const stmt = findStmtById(prog, String(path[0])) as any
  if (!stmt) return undefined
  const keys = realKeys(stmt, path.slice(1))
  if (!keys) return virtualListValue(stmt[VIRTUAL_LISTS[String(path[1])]])
  let cur: any = stmt
  for (const k of keys) cur = cur?.[k]
  return cur
}

function setExprAt(prog: BlockProgram, path: SlotPath, expr: ExprNode): void {
  const stmt = findStmtById(prog, String(path[0])) as any
  if (!stmt) return
  const keys = realKeys(stmt, path.slice(1))
  if (!keys) {
    stmt[VIRTUAL_LISTS[String(path[1])]] = expr.kind === 'text_join' ? [...expr.parts] : [expr]
    return
  }
  let cur: any = stmt
  for (const k of keys.slice(0, -1)) cur = cur?.[k]
  if (cur) cur[keys[keys.length - 1]] = expr
}

export function emptyValueFor(accept: string): ExprNode {
  if (accept === 'bool') return { kind: 'bool_lit', value: false }
  if (accept === 'num') return { kind: 'num_lit', value: 0 }
  return { kind: 'str_lit', value: '' }
}

export function prepareNewExpr(expr: ExprNode): ExprNode {
  const attrs = studioState.shopEnv.attrs
  const forms = studioState.shopEnv.forms
  const vars = declaredVars.value
  const lists = declaredLists.value
  const fix = (e: ExprNode) => {
    if (e.kind === 'attr_get' && !attrs.some((a) => a.key === e.attr) && attrs[0]) e.attr = attrs[0].key
    if (e.kind === 'form_field' && forms?.[0]?.fields?.[0] && !forms[0].fields.some((f) => f.key === e.key)) {
      e.key = forms[0].fields[0].key
    }
    if (e.kind === 'var_ref' && !vars.includes(e.name) && !lists.includes(e.name) && (vars[0] || lists[0])) {
      e.name = vars[0] ?? lists[0]
    }
    if (
      (e.kind === 'list_get' || e.kind === 'list_length' || e.kind === 'list_contains' || e.kind === 'list_index_of') &&
      !lists.includes(e.name) &&
      lists[0]
    ) {
      e.name = lists[0]
    }
    if (e.kind === 'is_null' && e.value.kind === 'attr_get') fix(e.value)
  }
  fix(expr)
  return expr
}

const VAR_STMT_KINDS = new Set(['var_decl', 'var_assign', 'var_change'])
const LIST_STMT_KINDS = new Set([
  'list_decl',
  'list_push',
  'list_insert_at',
  'list_delete_at',
  'list_clear',
  'list_replace_at',
])
const LIST_EXPR_KINDS = new Set(['list_get', 'list_length', 'list_contains', 'list_index_of'])

export function createVariable(rawName: string, kind: 'var' | 'list' = 'var'): string | null {
  const name = rawName.trim()
  if (!name) return null
  if (declaredVars.value.includes(name) || declaredLists.value.includes(name)) {
    showToast(`「${name}」はすでに作られています`)
    return null
  }
  const stmt: StmtNode =
    kind === 'list'
      ? { id: nextBlockId(), kind: 'list_decl', declKind: 'let', name, items: [] }
      : { id: nextBlockId(), kind: 'var_decl', declKind: 'let', name, init: numLit(0) }
  commitBlockMutation((prog) => {
    const targetBody = prog.body.length === 0 && prog.handlers?.length ? prog.handlers[0].body : prog.body
    let idx = 0
    while (idx < targetBody.length && (targetBody[idx].kind === 'var_decl' || targetBody[idx].kind === 'list_decl')) {
      idx++
    }
    targetBody.splice(idx, 0, stmt)
  })
  pulseBlock(stmt.id)
  return name
}

function mapProgramExprs(
  prog: BlockProgram,
  visit: (e: ExprNode, slotAccept: 'bool' | 'text' | 'num' | 'any') => ExprNode,
): void {
  const tx = (e: ExprNode, accept: 'bool' | 'text' | 'num' | 'any' = 'any'): ExprNode => {
    let cur: ExprNode = e
    switch (cur.kind) {
      case 'record_get':
      case 'attr_get':
        cur = {
          ...cur,
          ...(cur.fallback ? { fallback: tx(cur.fallback, 'any') } : {}),
          ...('customCustomer' in cur && cur.customCustomer ? { customCustomer: tx(cur.customCustomer, 'text') } : {}),
        } as ExprNode
        break
      case 'chest_raw_get':
        cur = { ...cur, key: tx(cur.key, 'text'), ...(cur.fallback ? { fallback: tx(cur.fallback, 'any') } : {}) }
        break
      case 'market_call':
        cur = {
          ...cur,
          ...(cur.item ? { item: tx(cur.item, 'text') } : {}),
          ...(cur.lotId ? { lotId: tx(cur.lotId, 'text') } : {}),
          ...(cur.days ? { days: tx(cur.days, 'num') } : {}),
          ...(cur.limit ? { limit: tx(cur.limit, 'num') } : {}),
        }
        break
      case 'is_multiple':
        cur = { ...cur, value: tx(cur.value, 'num'), divisor: tx(cur.divisor, 'num') }
        break
      case 'in_range':
        cur = { ...cur, value: tx(cur.value, 'num'), min: tx(cur.min, 'num'), max: tx(cur.max, 'num') }
        break
      case 'is_null':
        cur = { ...cur, value: tx(cur.value, 'any') }
        break
      case 'is_integer':
        cur = { ...cur, value: tx(cur.value, 'any') }
        break
      case 'binary': {
        const subAcc = cur.op === '&&' || cur.op === '||' ? 'bool' : ['+', '-', '*', '/', '%'].includes(cur.op) ? 'num' : 'any'
        cur = { ...cur, left: tx(cur.left, subAcc), right: tx(cur.right, subAcc) }
        break
      }
      case 'unary':
        cur = { ...cur, arg: tx(cur.arg, cur.op === '!' ? 'bool' : 'num') }
        break
      case 'math_fn':
        cur = { ...cur, args: cur.args.map((a) => tx(a, 'num')) }
        break
      case 'text_join':
        cur = { ...cur, parts: cur.parts.map((p) => tx(p, 'text')) }
        break
      case 'list_lit':
        cur = { ...cur, items: cur.items.map((it) => tx(it, 'any')) }
        break
      case 'obj_lit':
        cur = { ...cur, entries: cur.entries.map((en) => ({ ...en, value: tx(en.value, 'any') })) }
        break
      case 'prop_get':
        cur = { ...cur, target: tx(cur.target, 'any') }
        break
      case 'seq_includes':
        cur = { ...cur, target: tx(cur.target, 'any'), item: tx(cur.item, 'any') }
        break
      case 'str_slice':
        cur = {
          ...cur,
          target: tx(cur.target, 'text'),
          start: tx(cur.start, 'num'),
          ...(cur.end ? { end: tx(cur.end, 'num') } : {}),
        }
        break
      case 'str_split':
        cur = { ...cur, target: tx(cur.target, 'text'), sep: tx(cur.sep, 'text') }
        break
      case 'parse_int':
        cur = { ...cur, text: tx(cur.text, 'text') }
        break
      case 'list_filter':
        cur = { ...cur, list: tx(cur.list, 'any'), cond: tx(cur.cond, 'bool') }
        break
      case 'list_map':
        cur = { ...cur, list: tx(cur.list, 'any'), expr: tx(cur.expr, 'any') }
        break
      case 'list_sort':
        cur = { ...cur, list: tx(cur.list, 'any') }
        break
      case 'list_get':
        cur = { ...cur, index: tx(cur.index, 'num') }
        break
      case 'list_contains':
      case 'list_index_of':
        cur = { ...cur, item: tx(cur.item, 'any') }
        break
    }
    return visit(cur, accept)
  }

  const walkStmts = (list: StmtNode[]) => {
    for (const s of list) {
      switch (s.kind) {
        case 'payout':
          s.amount = tx(s.amount, 'num')
          if (s.customTo) s.customTo = tx(s.customTo, 'text')
          break
        case 'offer_create':
          s.name = tx(s.name, 'text')
          s.amount = tx(s.amount, 'num')
          s.total = tx(s.total, 'num')
          if (s.payout) s.payout = tx(s.payout, 'num')
          if (s.start) s.start = tx(s.start, 'text')
          if (s.expiresInHours) s.expiresInHours = tx(s.expiresInHours, 'num')
          if (s.customTo) s.customTo = tx(s.customTo, 'text')
          break
        case 'record_incr':
        case 'attr_incr':
          s.delta = tx(s.delta, 'num')
          if ('customCustomer' in s && s.customCustomer) s.customCustomer = tx(s.customCustomer, 'text')
          break
        case 'record_set':
        case 'attr_set':
          s.value = tx(s.value, 'any')
          if ('customCustomer' in s && s.customCustomer) s.customCustomer = tx(s.customCustomer, 'text')
          break
        case 'rank_up_check':
          s.delta = tx(s.delta, 'num')
          s.threshold = tx(s.threshold, 'num')
          break
        case 'bell_send':
          s.parts = s.parts.map((p) => tx(p, 'text'))
          if (s.customTo) s.customTo = tx(s.customTo, 'text')
          break
        case 'menu_open':
          if (s.customTo) s.customTo = tx(s.customTo, 'text')
          for (const v of s.values) v.value = tx(v.value, 'any')
          for (const b of s.buttons) {
            if (b.amount) b.amount = tx(b.amount, 'num')
            if (b.hidden) b.hidden = tx(b.hidden, 'bool')
          }
          break
        case 'allay_call':
          s.fn = tx(s.fn, 'text')
          for (const a of s.argsEntries) a.value = tx(a.value, 'any')
          if (s.customCustomer) s.customCustomer = tx(s.customCustomer, 'text')
          break
        case 'return_stmt':
          if (s.value) s.value = tx(s.value, 'any')
          break
        case 'throw_error':
          s.message = tx(s.message, 'text')
          break
        case 'horn_send':
          for (const k of Object.keys(s.values)) s.values[k] = tx(s.values[k], 'any')
          break
        case 'if_stmt':
          s.cond = tx(s.cond, 'bool')
          for (const br of s.elseIfs) br.cond = tx(br.cond, 'bool')
          break
        case 'log_stmt':
          s.args = s.args.map((a) => tx(a, 'any'))
          break
        case 'var_decl':
          s.init = tx(s.init, 'any')
          break
        case 'var_assign':
          s.value = tx(s.value, 'any')
          break
        case 'var_change':
          s.delta = tx(s.delta, 'num')
          break
        case 'prop_set':
          s.target = tx(s.target, 'any')
          s.value = tx(s.value, 'any')
          break
        case 'list_decl':
          s.items = s.items.map((it) => tx(it, 'any'))
          break
        case 'list_push':
          s.item = tx(s.item, 'any')
          break
        case 'list_insert_at':
        case 'list_replace_at':
          s.index = tx(s.index, 'num')
          s.item = tx(s.item, 'any')
          break
        case 'list_delete_at':
          s.index = tx(s.index, 'num')
          break
        case 'chest_raw_set':
          s.key = tx(s.key, 'text')
          s.value = tx(s.value, 'any')
          break
        case 'chest_raw_incr':
          s.key = tx(s.key, 'text')
          s.delta = tx(s.delta, 'num')
          break
        case 'chest_raw_delete':
          s.key = tx(s.key, 'text')
          break
        case 'repeat_n':
          s.count = tx(s.count, 'num')
          break
        case 'for_of':
          s.list = tx(s.list, 'any')
          break
      }
      for (const ch of getChildStmtLists(s)) walkStmts(ch.list)
    }
  }

  for (const root of getActiveStmtRoots(prog)) walkStmts(root)
  for (const g of prog.scratchpad ?? []) walkStmts(g.blocks)
}

export function renameVariable(oldName: string, rawNewName: string, kind: 'var' | 'list'): boolean {
  const next = rawNewName.trim()
  if (!next || next === oldName) return false
  const opposite = kind === 'var' ? declaredLists.value : declaredVars.value
  if (opposite.includes(next)) {
    showToast(`同じ名前の${kind === 'var' ? 'リスト' : '変数'}がすでにあります`)
    return false
  }
  const targetKinds = kind === 'var' ? VAR_STMT_KINDS : LIST_STMT_KINDS
  commitBlockMutation((prog) => {
    const renameStmts = (list: StmtNode[]) => {
      for (const s of list) {
        if (targetKinds.has(s.kind) && (s as any).name.trim() === oldName) {
          ;(s as any).name = next
        } else if (kind === 'var' && s.kind === 'for_of' && s.itemVar.trim() === oldName) {
          s.itemVar = next
        } else if (
          kind === 'var' &&
          (s.kind === 'allay_call' || s.kind === 'offer_create' || s.kind === 'menu_open' || s.kind === 'chest_raw_incr') &&
          s.bindVar?.trim() === oldName
        ) {
          s.bindVar = next
        }
        for (const ch of getChildStmtLists(s)) renameStmts(ch.list)
      }
    }
    for (const root of getActiveStmtRoots(prog)) renameStmts(root)
    for (const g of prog.scratchpad ?? []) renameStmts(g.blocks)

    mapProgramExprs(prog, (e) => {
      if (e.kind === 'var_ref' && e.name.trim() === oldName) return { ...e, name: next }
      if (kind === 'list' && LIST_EXPR_KINDS.has(e.kind) && (e as any).name.trim() === oldName) {
        return { ...(e as any), name: next }
      }
      return e
    })
  })
  showToast(`「${oldName}」を「${next}」に変更しました`)
  return true
}

export function deleteVariable(targetName: string, kind: 'var' | 'list'): void {
  const targetKinds = kind === 'var' ? VAR_STMT_KINDS : LIST_STMT_KINDS
  commitBlockMutation((prog) => {
    const prune = (list: StmtNode[]) => {
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i]
        if (targetKinds.has(s.kind) && (s as any).name.trim() === targetName) {
          list.splice(i, 1)
          continue
        }
        if (
          kind === 'var' &&
          (s.kind === 'allay_call' || s.kind === 'offer_create' || s.kind === 'menu_open' || s.kind === 'chest_raw_incr') &&
          s.bindVar?.trim() === targetName
        ) {
          delete s.bindVar
        }
        for (const ch of getChildStmtLists(s)) prune(ch.list)
      }
    }
    for (const root of getActiveStmtRoots(prog)) prune(root)
    for (const g of prog.scratchpad ?? []) prune(g.blocks)
    if (prog.scratchpad) prog.scratchpad = prog.scratchpad.filter((g) => g.blocks.length > 0)

    mapProgramExprs(prog, (e, accept) => {
      const hitVar = e.kind === 'var_ref' && e.name.trim() === targetName
      const hitList = kind === 'list' && LIST_EXPR_KINDS.has(e.kind) && (e as any).name.trim() === targetName
      if (!hitVar && !hitList) return e
      if (e.kind === 'list_contains' || accept === 'bool') return boolLit(false)
      if (accept === 'text') return strLit('')
      return numLit(0)
    })
  })
  showToast(`${kind === 'list' ? 'リスト' : '変数'}「${targetName}」を削除しました（戻すで元に戻せます）`)
}

export function applyExprDrop(opts: {
  expr: ExprNode
  from?: { path: SlotPath; accept: string }
  to?: SlotPath
}): void {
  commitBlockMutation((prog) => {
    const moving = deepClone(opts.expr)
    if (!opts.from) prepareNewExpr(moving)
    if (opts.from) setExprAt(prog, opts.from.path, emptyValueFor(opts.from.accept))
    if (opts.to) setExprAt(prog, opts.to, moving)
  })
  if (opts.to) pulseBlock(String(opts.to[0]))
}

export function setExprAtPath(path: SlotPath, expr: ExprNode): void {
  commitBlockMutation((prog) => setExprAt(prog, path, expr))
}

export function buildPreviewContext(stamp?: PreviewContext['stamp'], stopAfterStmtId?: string): PreviewContext {
  const base = currentSimInputBase()
  const world = studioState.simWorld
  const { event } = buildSimulatedEventPayload(studioState.shopEnv, world, base, 'evt_3f2a9c1b0000')
  const amount = typeof event.amount === 'number' ? event.amount : base.amount
  const fee = typeof event.fee === 'number' ? event.fee : Math.round(amount * 0.01)
  const tax = typeof event.tax === 'number' ? event.tax : Math.floor(amount * 0.03)
  const net = typeof event.net === 'number' ? event.net : amount - fee - tax
  const ctx: PreviewContext = {
    amount,
    fee,
    tax,
    net,
    currency: event.currency ?? 'G',
    customerId: base.customerId,
    customerName: base.customerName,
    terminalId: base.terminalId,
    terminalName: base.terminalName,
    created: base.createdIso ?? makeJstIsoAtHour(),
    eventId: 'evt_3f2a9c1b0000',
    eventType: event.type,
    rawEvent: event,
    memo: (scope, name) => world.chest[scope === 'shop' ? name : `${name}:${base.customerId}`] ?? null,
    chest: (key) => world.chest[key] ?? null,
    attr: (key) => world.attrs[base.customerId]?.[key] ?? null,
    stamp,
  }
  const activeRoot =
    studioState.program.body.length === 0 && studioState.program.handlers?.length
      ? studioState.program.handlers[0].body
      : studioState.program.body
  ctx.vars = simulatePreviewVars(activeRoot, ctx, stopAfterStmtId)
  return ctx
}

let pulseTimer: ReturnType<typeof setTimeout> | null = null

export function pulseBlock(id: string): void {
  studioState.highlightedBlockIds = [id]
  if (pulseTimer) clearTimeout(pulseTimer)
  pulseTimer = setTimeout(() => {
    studioState.highlightedBlockIds = []
    pulseTimer = null
  }, 700)
  if (typeof document !== 'undefined') {
    void nextTick(() => {
      document.querySelector(`[data-stmt-id="${id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }
}

export function resetSimulation(): void {
  studioState.simWorld = createInitialWorldState()
  studioState.simBanner = null
}

function currentSimInputBase(overrideEventType?: AllEventType): SimulatedPaymentInput {
  const cust = SAMPLE_CUSTOMERS.find((c) => c.id === studioState.simCustomerId) ?? SAMPLE_CUSTOMERS[0]
  const term =
    studioState.shopEnv.terminals.find((t) => t.id === studioState.simTerminalId) ??
    studioState.shopEnv.terminals[0] ?? { id: '1', name: '本店のレジ' }
  const createdIso =
    studioState.simHourMode === 'now' ? makeJstIsoAtHour() : makeJstIsoAtHour(Number(studioState.simHourMode))
  const defaultEvent: AllEventType =
    studioState.program.body.length === 0 && studioState.program.handlers?.length === 1
      ? studioState.program.handlers[0].eventType
      : (studioState.program.trigger ?? 'terminal.paid')
  return {
    eventType: overrideEventType ?? defaultEvent,
    customerId: cust.id,
    customerName: cust.name,
    terminalId: term.id,
    terminalName: term.name,
    amount: Math.max(1, Math.floor(Number(studioState.simAmount) || 100)),
    shopId: studioState.simShopId,
    quantity: Math.max(1, Math.floor(Number(studioState.simQuantity) || 1)),
    formId: studioState.simFormId,
    formValues: { ...studioState.simFormValues },
    menuId: studioState.simMenuId,
    buttonKey: studioState.simButtonKey,
    auctionItem: studioState.simAuctionItem,
    auctionBuyout: Math.max(1, Math.floor(Number(studioState.simAuctionBuyout) || 80)),
    auctionCount: Math.max(1, Math.floor(Number(studioState.simAuctionCount) || 1)),
    auctionEnchant: studioState.simAuctionEnchant,
    decreeItem: studioState.simDecreeItem,
    decreeQuantity: Math.max(1, Math.floor(Number(studioState.simDecreeQty) || 10)),
    decreeReward: Math.max(1, Math.floor(Number(studioState.simDecreeReward) || 1800)),
    calledFn: studioState.simCalledFn || 'add-points',
    callerId: studioState.simCallerId || 'sample-shop',
    callerName: studioState.simCallerName || 'サンプル商店',
    calledNoCustomer: !studioState.simCalledWithCustomer,
    calledArgs: (() => {
      try {
        const parsed = JSON.parse(studioState.simCalledArgsJson)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { n: 12 }
      } catch {
        return { n: 12 }
      }
    })(),
    createdIso,
  }
}

export async function triggerRegisterPayment(times = 1, overrideEventType?: AllEventType): Promise<void> {
  if (studioState.simBusy) return
  studioState.simBusy = true
  studioState.simBanner = null
  try {
    const code = studioState.codeText
    const svcs = studioState.compiled.requiredServices
    for (let i = 0; i < times; i++) {
      const { world, result } = await runSimulatedPayment(
        code,
        svcs,
        studioState.shopEnv,
        studioState.simWorld,
        currentSimInputBase(overrideEventType),
      )
      studioState.simWorld = world
      if (result.status !== 'ok') {
        studioState.simBanner = {
          kind: 'err',
          text: `${i + 1}回目の実行でエラー (${result.errorCode}): ${result.errorMessage}`,
        }
        return
      }
    }
  } finally {
    studioState.simBusy = false
  }
}

export async function triggerHopperLifecycle(
  offerId: string,
  eventType: HopperEventType,
  reason: 'completed' | 'defaulted' | 'customer' = 'defaulted',
): Promise<void> {
  if (studioState.simBusy) return
  studioState.simBusy = true
  studioState.simBanner = null
  try {
    const code = studioState.codeText
    const svcs = studioState.compiled.requiredServices
    const { world, result } = await runSimulatedPayment(code, svcs, studioState.shopEnv, studioState.simWorld, {
      ...currentSimInputBase(eventType),
      eventType,
      offerId,
      mandateReason: reason,
    })
    studioState.simWorld = world
    if (result.status !== 'ok') {
      studioState.simBanner = {
        kind: 'err',
        text: `Hopper イベント (${eventType}) でエラー (${result.errorCode}): ${result.errorMessage}`,
      }
    }
  } finally {
    studioState.simBusy = false
  }
}

let dryRunSeq = 0

/**
 * 手動テストの simWorld を一切汚さず、隔離ワールドで公開前ドライラン・少額10G・再送冪等性・燃料切れ再試行を自動検査する。
 */
export async function runBackgroundDryRun(): Promise<LintFinding[]> {
  const mySeq = ++dryRunSeq
  if (
    studioState.decompileError ||
    studioState.compiled.analysis.findings.some((f) => f.severity === 'error')
  ) {
    studioState.dryRunFindings = []
    return []
  }

  const code = studioState.codeText
  const svcs = [...studioState.compiled.requiredServices]
  const staticFindings = studioState.compiled.analysis.findings
  const totalStaticCalls = studioState.compiled.analysis.totalApiCallsStatic
  const env = deepClone(studioState.shopEnv)
  const base = currentSimInputBase()
  const out: LintFinding[] = []

  // 1. 2連続ドライラン（Hopper 申し出は同一客の未承諾重複を避けて2人目で検証）
  const r1 = await runSimulatedPayment(code, svcs, env, createInitialWorldState(), { ...base, amount: 100 })
  if (mySeq !== dryRunSeq) return studioState.dryRunFindings
  if (r1.result.status !== 'ok') {
    out.push({
      rule: 'dry_run',
      severity: 'error',
      line: 1,
      col: 0,
      message: `試し実行エラー (${r1.result.errorCode}): ${r1.result.errorMessage}`,
    })
    studioState.dryRunFindings = out
    return out
  }
  const secondBase =
    r1.world.offers.some((o) => o.status === 'pending') && SAMPLE_CUSTOMERS[1]
      ? { ...base, customerId: SAMPLE_CUSTOMERS[1].id, customerName: SAMPLE_CUSTOMERS[1].name, amount: 100 }
      : { ...base, amount: 100 }
  const r2 = await runSimulatedPayment(code, svcs, env, r1.world, secondBase)
  if (mySeq !== dryRunSeq) return studioState.dryRunFindings
  if (r2.result.status !== 'ok') {
    out.push({
      rule: 'dry_run',
      severity: 'error',
      line: 1,
      col: 0,
      message: `2回目の試し実行エラー (${r2.result.errorCode}): ${r2.result.errorMessage}`,
    })
    studioState.dryRunFindings = out
    return out
  }

  // 2. 決済端末の少額 (10G) 端数エラー検査
  if (svcs.includes('payouts') && base.eventType === 'terminal.paid') {
    const small = await runSimulatedPayment(code, svcs, env, createInitialWorldState(), { ...base, amount: 10 })
    if (mySeq !== dryRunSeq) return studioState.dryRunFindings
    if (small.result.status !== 'ok') {
      out.push({
        rule: 'dry_run',
        severity: 'error',
        line: 1,
        col: 0,
        message: `少額10Gの支払いでエラー (${small.result.errorCode}): ${small.result.errorMessage}`,
      })
    }
  }

  // 3. 同一 event.id 再送での二重払い出し検査（静的検査で既に key 指摘がある場合は重複表示しない）
  if (svcs.includes('payouts') && !staticFindings.some((f) => f.rule === 'key')) {
    const dupId = 'evt_d0d0cafe0001'
    const d1 = await runSimulatedPayment(code, svcs, env, createInitialWorldState(), { ...base, eventId: dupId })
    const d2 = await runSimulatedPayment(code, svcs, env, d1.world, { ...base, eventId: dupId })
    if (mySeq !== dryRunSeq) return studioState.dryRunFindings
    if (d1.result.payoutTotalG > 0 && d2.result.payoutTotalG > 0) {
      out.push({
        rule: 'key',
        severity: 'risk',
        line: 1,
        col: 0,
        message: '同じイベントIDの再送で二重還元が発生しました。key に event.id を含めてください。',
      })
    }
  }

  // 4. 燃料切れ (fuel_empty) 握り潰し・自動リトライ再生検査
  if (
    svcs.length > 0 &&
    !staticFindings.some((f) => f.rule === 'swallow' || f.rule === 'retry_swallow')
  ) {
    const targetCall = totalStaticCalls >= 2 ? 2 : 1
    const retryEvtId = 'evt_f0e1c2a30001'
    const att1 = await runSimulatedPayment(code, svcs, env, createInitialWorldState(), {
      ...base,
      eventId: retryEvtId,
      injectFuelEmptyAtCall: targetCall,
    })
    if (mySeq !== dryRunSeq) return studioState.dryRunFindings
    if (r1.result.calls.length >= targetCall) {
      if (att1.result.status === 'ok') {
        out.push({
          rule: 'retry_swallow',
          severity: 'risk',
          line: 1,
          col: 0,
          message: '燃料切れ (fuel_empty) が catch 内で握り潰されており、自動再試行が効きません。',
        })
      } else {
        const att2 = await runSimulatedPayment(code, svcs, env, att1.world, {
          ...base,
          eventId: retryEvtId,
          replayCache: att1.result.succeededReplayEntries,
        })
        if (mySeq !== dryRunSeq) return studioState.dryRunFindings
        if (att2.result.status !== 'ok') {
          out.push({
            rule: 'dry_run',
            severity: 'error',
            line: 1,
            col: 0,
            message: `燃料切れ後の自動再試行でエラー (${att2.result.errorCode}): ${att2.result.errorMessage}`,
          })
        }
      }
    }
  }

  studioState.dryRunFindings = out
  return out
}

if (typeof window !== 'undefined') {
  let dryRunTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleDryRun = () => {
    if (dryRunTimer) clearTimeout(dryRunTimer)
    dryRunTimer = setTimeout(() => {
      dryRunTimer = null
      void runBackgroundDryRun()
    }, 200)
  }
  watch(() => [studioState.codeText, studioState.shopEnv, studioState.program.trigger], scheduleDryRun, {
    deep: true,
    immediate: true,
  })
  watch(
    () => studioState.shopEnv,
    () => {
      if (studioState.decompileError) return
      const out = compileCurrent(studioState.program)
      studioState.compiled = out
      studioState.codeText = out.code
    },
    { deep: true },
  )

  watch(
    () => [studioState.program, studioState.shopEnv, studioState.paletteMode],
    () => {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            program: studioState.program,
            shopEnv: studioState.shopEnv,
            paletteMode: studioState.paletteMode,
          }),
        )
      } catch {}
    },
    { deep: true },
  )
}
