import { analyzeNozkCode, type AnalysisResult } from './linter'
import {
  getActiveStmtRoots,
  getChildStmtLists,
  strLit,
  type BinaryOperator,
  type BlockProgram,
  type ExprNode,
  type RecordScope,
  type StmtNode,
} from './ir'
import {
  DEFAULT_SHOP_ENV,
  HOPPER_EVENTS,
  TRIGGERS,
  type HornVarType,
  type ServiceId,
  type ShopHornTemplate,
  type TriggerType,
} from './nozkSpec'

export interface CompileEnv {
  /** 放送テンプレートの変数型。num 変数には必ず数値を渡すために使う */
  hornTemplates?: ShopHornTemplate[]
  casinoLicensed?: boolean
}

export interface BlockBadgeInfo {
  costLabel?: string
  reused?: boolean
  warning?: string
}

export interface CompileStats {
  naiveApiCalls: number
  optimizedApiCalls: number
  savedApiCalls: number
  reusedReadBlockIds: string[]
}

export interface CompileOutput {
  code: string
  analysis: AnalysisResult
  requiredServices: ServiceId[]
  lineToBlockIds: Record<number, string[]>
  blockBadges: Record<string, BlockBadgeInfo>
  stats: CompileStats
}

interface CacheEntry {
  exprCode: string
  isNumeric: boolean
  canBeNull: boolean
}

interface ScopeCtx {
  ev: string
  cidExpr: string
  cache: Map<string, CacheEntry>
  usedVars: Set<string>
  mutatedUserVars: Set<string>
  stampCtx?: { varName: string; goal: number; inCompleteBranch?: boolean }
  loopVar?: string
  inLoop?: boolean
  payoutCounter: { count: number }
  offerCounter: { count: number }
  allayCounter: { count: number }
  stats: {
    naiveCalls: number
    actualCalls: number
    reusedBlocks: Set<string>
  }
  currentStmtId?: string
  blockBadges: Record<string, BlockBadgeInfo>
  hornVarTypes: Record<string, Record<string, HornVarType>>
}

const JS_RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else',
  'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let',
  'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void',
  'while', 'with', 'yield', 'await', 'async', 'nozk', 'console', 'Math', 'Date', 'Number', 'String',
  'Boolean', 'Object', 'Array', 'JSON', 'Error', 'Promise', 'undefined', 'NaN',
  'Infinity', 'globalThis', 'arguments', 'eval',
])

function sanitizeVarBase(raw: string, fallback = 'val'): string {
  const ascii = raw.replace(/[^\p{ID_Continue}$\u200c\u200d]/gu, '_')
  if (!ascii || !/^[\p{ID_Start}_$]/u.test(ascii)) {
    const clean = ascii ? `v_${ascii}` : fallback
    return JS_RESERVED.has(clean) ? `${clean}_1` : clean
  }
  return JS_RESERVED.has(ascii) ? `${ascii}_1` : ascii
}

function fmtObjKey(k: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k)
}

function fmtMemberAccess(targetCode: string, prop: string): string {
  return /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(prop)
    ? `${targetCode}.${prop}`
    : `${targetCode}[${JSON.stringify(prop)}]`
}

function allocVar(used: Set<string>, hint: string): string {
  const base = sanitizeVarBase(hint)
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  let idx = 2
  while (used.has(`${base}${idx}`)) idx++
  const name = `${base}${idx}`
  used.add(name)
  return name
}

function cacheKeyForRecord(scope: RecordScope, name: string): string {
  return scope === 'customer' ? `cust:${name}` : `shop:${name}`
}

function cacheKeyForAttr(attr: string): string {
  return `attr:${attr}`
}

function collectMutatedKeysInStmt(stmt: StmtNode, out: Set<string>): void {
  switch (stmt.kind) {
    case 'record_incr':
    case 'record_set':
    case 'record_delete':
      out.add(cacheKeyForRecord(stmt.scope, stmt.name))
      break
    case 'stamp_card':
      out.add(cacheKeyForRecord('customer', stmt.recordName))
      break
    case 'first_visit':
      out.add(cacheKeyForRecord('customer', stmt.recordName))
      break
    case 'attr_incr':
    case 'attr_set':
      if (stmt.customCustomer) out.add('attr:*')
      else out.add(cacheKeyForAttr(stmt.attr))
      break
    case 'rank_up_check':
      out.add(cacheKeyForAttr(stmt.attr))
      break
    case 'chest_raw_set':
    case 'chest_raw_incr':
    case 'chest_raw_delete':
      out.add('chest:*')
      break
    case 'raw_js_stmt':
      out.add('*')
      break
  }
  for (const ch of getChildStmtLists(stmt)) {
    for (const child of ch.list) collectMutatedKeysInStmt(child, out)
  }
}

function invalidateCache(cache: Map<string, CacheEntry>, mutated: Set<string>): void {
  if (mutated.has('*')) {
    cache.clear()
    return
  }
  if (mutated.has('chest:*')) {
    for (const k of [...cache.keys()]) {
      if (k.startsWith('cust:') || k.startsWith('shop:')) cache.delete(k)
    }
  }
  if (mutated.has('attr:*')) {
    for (const k of [...cache.keys()]) {
      if (k.startsWith('attr:')) cache.delete(k)
    }
  }
  for (const m of mutated) {
    cache.delete(m)
  }
}

function collectExprReads(expr: ExprNode, counts: Map<string, number>, unconditionalOnly = false): void {
  switch (expr.kind) {
    case 'record_get': {
      const k = cacheKeyForRecord(expr.scope, expr.name)
      counts.set(k, (counts.get(k) ?? 0) + 1)
      if (expr.fallback && !unconditionalOnly) collectExprReads(expr.fallback, counts, unconditionalOnly)
      break
    }
    case 'attr_get': {
      if (!expr.customCustomer) {
        const k = cacheKeyForAttr(expr.attr)
        counts.set(k, (counts.get(k) ?? 0) + 1)
      }
      if (expr.customCustomer) collectExprReads(expr.customCustomer, counts, unconditionalOnly)
      if (expr.fallback && !unconditionalOnly) collectExprReads(expr.fallback, counts, unconditionalOnly)
      break
    }
    case 'chest_raw_get':
      collectExprReads(expr.key, counts, unconditionalOnly)
      if (expr.fallback && !unconditionalOnly) collectExprReads(expr.fallback, counts, unconditionalOnly)
      break
    case 'market_call':
      if (expr.item) collectExprReads(expr.item, counts, unconditionalOnly)
      if (expr.lotId) collectExprReads(expr.lotId, counts, unconditionalOnly)
      if (expr.days) collectExprReads(expr.days, counts, unconditionalOnly)
      if (expr.limit) collectExprReads(expr.limit, counts, unconditionalOnly)
      break
    case 'is_multiple':
      collectExprReads(expr.value, counts, unconditionalOnly)
      collectExprReads(expr.divisor, counts, unconditionalOnly)
      break
    case 'in_range':
      collectExprReads(expr.value, counts, unconditionalOnly)
      if (!unconditionalOnly) {
        collectExprReads(expr.min, counts, unconditionalOnly)
        collectExprReads(expr.max, counts, unconditionalOnly)
      }
      break
    case 'is_null':
      collectExprReads(expr.value, counts, unconditionalOnly)
      break
    case 'binary':
      collectExprReads(expr.left, counts, unconditionalOnly)
      if (!unconditionalOnly || (expr.op !== '&&' && expr.op !== '||' && expr.op !== '??')) {
        collectExprReads(expr.right, counts, unconditionalOnly)
      }
      break
    case 'unary':
      collectExprReads(expr.arg, counts, unconditionalOnly)
      break
    case 'math_fn':
      for (const a of expr.args) collectExprReads(a, counts, unconditionalOnly)
      break
    case 'text_join':
      for (const p of expr.parts) collectExprReads(p, counts, unconditionalOnly)
      break
    case 'list_lit':
      for (const it of expr.items) collectExprReads(it, counts, unconditionalOnly)
      break
    case 'obj_lit':
      for (const en of expr.entries) collectExprReads(en.value, counts, unconditionalOnly)
      break
    case 'prop_get':
      collectExprReads(expr.target, counts, unconditionalOnly)
      break
    case 'seq_includes':
      collectExprReads(expr.target, counts, unconditionalOnly)
      collectExprReads(expr.item, counts, unconditionalOnly)
      break
    case 'str_slice':
      collectExprReads(expr.target, counts, unconditionalOnly)
      collectExprReads(expr.start, counts, unconditionalOnly)
      if (expr.end) collectExprReads(expr.end, counts, unconditionalOnly)
      break
    case 'str_split':
      collectExprReads(expr.target, counts, unconditionalOnly)
      collectExprReads(expr.sep, counts, unconditionalOnly)
      break
    case 'parse_int':
      collectExprReads(expr.text, counts, unconditionalOnly)
      break
    case 'is_integer':
      collectExprReads(expr.value, counts, unconditionalOnly)
      break
    case 'list_filter':
      collectExprReads(expr.list, counts, unconditionalOnly)
      if (!unconditionalOnly) collectExprReads(expr.cond, counts, unconditionalOnly)
      break
    case 'list_map':
      collectExprReads(expr.list, counts, unconditionalOnly)
      if (!unconditionalOnly) collectExprReads(expr.expr, counts, unconditionalOnly)
      break
    case 'list_sort':
      collectExprReads(expr.list, counts, unconditionalOnly)
      break
    case 'list_get':
      collectExprReads(expr.index, counts, unconditionalOnly)
      break
    case 'list_contains':
    case 'list_index_of':
      collectExprReads(expr.item, counts, unconditionalOnly)
      break
  }
}

function getTopLevelExprsOfStmt(stmt: StmtNode): ExprNode[] {
  switch (stmt.kind) {
    case 'payout':
      return [stmt.amount, ...(stmt.customTo ? [stmt.customTo] : [])]
    case 'offer_create':
      return [
        stmt.name,
        stmt.amount,
        stmt.total,
        ...(stmt.payout ? [stmt.payout] : []),
        ...(stmt.start ? [stmt.start] : []),
        ...(stmt.expiresInHours ? [stmt.expiresInHours] : []),
        ...(stmt.customTo ? [stmt.customTo] : []),
      ]
    case 'record_incr':
      return [stmt.delta]
    case 'record_set':
      return [stmt.value]
    case 'bell_send':
      return [...stmt.parts, ...(stmt.customTo ? [stmt.customTo] : [])]
    case 'menu_open':
      return [
        ...(stmt.customTo ? [stmt.customTo] : []),
        ...stmt.values.map((v) => v.value),
        ...stmt.buttons.flatMap((b) => [...(b.amount ? [b.amount] : []), ...(b.hidden ? [b.hidden] : [])]),
      ]
    case 'allay_call':
      return [
        stmt.fn,
        ...stmt.argsEntries.map((a) => a.value),
        ...(stmt.passCustomer && stmt.customCustomer ? [stmt.customCustomer] : []),
      ]
    case 'attr_incr':
      return [stmt.delta, ...(stmt.customCustomer ? [stmt.customCustomer] : [])]
    case 'attr_set':
      return [stmt.value, ...(stmt.customCustomer ? [stmt.customCustomer] : [])]
    case 'rank_up_check':
      return [stmt.delta, stmt.threshold]
    case 'horn_send':
      return Object.values(stmt.values)
    case 'if_stmt':
      return [stmt.cond]
    case 'log_stmt':
      return stmt.args
    case 'return_stmt':
      return stmt.value ? [stmt.value] : []
    case 'throw_error':
      return [stmt.message]
    case 'var_decl':
      return [stmt.init]
    case 'var_assign':
      return [stmt.value]
    case 'var_change':
      return [stmt.delta]
    case 'prop_set':
      return [stmt.target, stmt.value]
    case 'list_decl':
      return stmt.items
    case 'list_push':
      return [stmt.item]
    case 'list_insert_at':
    case 'list_replace_at':
      return [stmt.index, stmt.item]
    case 'list_delete_at':
      return [stmt.index]
    case 'chest_raw_set':
      return [stmt.key, stmt.value]
    case 'chest_raw_incr':
      return [stmt.key, stmt.delta]
    case 'chest_raw_delete':
      return [stmt.key]
    case 'repeat_n':
      return [stmt.count]
    case 'for_of':
      return [stmt.list]
    default:
      return []
  }
}

function countDominatedReadsAfter(list: StmtNode[], startIdx: number, targetKey: string): number {
  let total = 0
  const walkList = (stmts: StmtNode[], from: number): boolean => {
    for (let i = from; i < stmts.length; i++) {
      const s = stmts[i]
      const topCounts = new Map<string, number>()
      for (const e of getTopLevelExprsOfStmt(s)) collectExprReads(e, topCounts, false)
      total += topCounts.get(targetKey) ?? 0

      if (s.kind === 'raw_js_stmt' || s.kind === 'safe_try' || s.kind === 'try_catch_raw') return false
      if (
        (s.kind === 'record_incr' || s.kind === 'record_set' || s.kind === 'record_delete') &&
        cacheKeyForRecord(s.scope, s.name) === targetKey
      ) {
        return false
      }
      if ((s.kind === 'stamp_card' || s.kind === 'first_visit') && cacheKeyForRecord('customer', s.recordName) === targetKey) {
        return false
      }
      if ((s.kind === 'attr_incr' || s.kind === 'attr_set') && (s.customCustomer || cacheKeyForAttr(s.attr) === targetKey)) {
        return false
      }
      if (s.kind === 'rank_up_check' && cacheKeyForAttr(s.attr) === targetKey) {
        return false
      }
      if (
        (s.kind === 'chest_raw_set' || s.kind === 'chest_raw_incr' || s.kind === 'chest_raw_delete') &&
        (targetKey.startsWith('cust:') || targetKey.startsWith('shop:'))
      ) {
        return false
      }

      const mutInChildren = new Set<string>()
      for (const ch of getChildStmtLists(s)) {
        for (const cs of ch.list) collectMutatedKeysInStmt(cs, mutInChildren)
      }
      if ((s.kind === 'repeat_n' || s.kind === 'for_of') && (mutInChildren.has(targetKey) || mutInChildren.has('*') || mutInChildren.has('chest:*'))) {
        return false
      }
      for (const ch of getChildStmtLists(s)) {
        walkList(ch.list, 0)
      }
      if (
        mutInChildren.has(targetKey) ||
        mutInChildren.has('*') ||
        (mutInChildren.has('chest:*') && (targetKey.startsWith('cust:') || targetKey.startsWith('shop:'))) ||
        (mutInChildren.has('attr:*') && targetKey.startsWith('attr:'))
      ) {
        return false
      }
    }
    return true
  }
  walkList(list, startIdx)
  return total
}

function countCustomerIdUses(program: BlockProgram): number {
  let count = 0
  const walkExpr = (e: ExprNode) => {
    switch (e.kind) {
      case 'event_field':
        if (e.field === 'customer_id') count++
        break
      case 'record_get':
        if (e.scope === 'customer') count++
        if (e.fallback) walkExpr(e.fallback)
        break
      case 'attr_get':
        if (e.customCustomer) walkExpr(e.customCustomer)
        else count++
        if (e.fallback) walkExpr(e.fallback)
        break
      case 'chest_raw_get':
        walkExpr(e.key)
        if (e.fallback) walkExpr(e.fallback)
        break
      case 'market_call':
        if (e.item) walkExpr(e.item)
        if (e.lotId) walkExpr(e.lotId)
        if (e.days) walkExpr(e.days)
        if (e.limit) walkExpr(e.limit)
        break
      case 'is_multiple':
        walkExpr(e.value)
        walkExpr(e.divisor)
        break
      case 'in_range':
        walkExpr(e.value)
        walkExpr(e.min)
        walkExpr(e.max)
        break
      case 'is_null':
        walkExpr(e.value)
        break
      case 'binary':
        walkExpr(e.left)
        walkExpr(e.right)
        break
      case 'unary':
        walkExpr(e.arg)
        break
      case 'math_fn':
        for (const a of e.args) walkExpr(a)
        break
      case 'text_join':
        for (const p of e.parts) walkExpr(p)
        break
      case 'list_lit':
        for (const it of e.items) walkExpr(it)
        break
      case 'obj_lit':
        for (const en of e.entries) walkExpr(en.value)
        break
      case 'prop_get':
        walkExpr(e.target)
        break
      case 'seq_includes':
        walkExpr(e.target)
        walkExpr(e.item)
        break
      case 'str_slice':
        walkExpr(e.target)
        walkExpr(e.start)
        if (e.end) walkExpr(e.end)
        break
      case 'str_split':
        walkExpr(e.target)
        walkExpr(e.sep)
        break
      case 'parse_int':
        walkExpr(e.text)
        break
      case 'is_integer':
        walkExpr(e.value)
        break
      case 'list_filter':
        walkExpr(e.list)
        walkExpr(e.cond)
        break
      case 'list_map':
        walkExpr(e.list)
        walkExpr(e.expr)
        break
      case 'list_sort':
        walkExpr(e.list)
        break
      case 'list_get':
        walkExpr(e.index)
        break
      case 'list_contains':
      case 'list_index_of':
        walkExpr(e.item)
        break
    }
  }
  const walkStmt = (s: StmtNode) => {
    switch (s.kind) {
      case 'cashback_pct':
      case 'stamp_card':
      case 'first_visit':
      case 'rank_up_check':
        count++
        break
      case 'payout':
      case 'offer_create':
      case 'bell_send':
      case 'menu_open':
        if (!s.customTo) count++
        break
      case 'allay_call':
        if (s.passCustomer && !s.customCustomer) count++
        break
      case 'record_incr':
      case 'record_set':
      case 'record_delete':
        if (s.scope === 'customer') count++
        break
      case 'attr_incr':
      case 'attr_set':
        if (!s.customCustomer) count++
        break
    }
    for (const e of getTopLevelExprsOfStmt(s)) walkExpr(e)
    for (const ch of getChildStmtLists(s)) {
      for (const cs of ch.list) walkStmt(cs)
    }
    if (s.kind === 'if_stmt') {
      for (const br of s.elseIfs) walkExpr(br.cond)
    }
  }
  for (const root of getActiveStmtRoots(program)) {
    for (const s of root) walkStmt(s)
  }
  return count
}

function exprDependsOnEvent(expr: ExprNode): boolean {
  switch (expr.kind) {
    case 'event_field':
    case 'form_field':
    case 'arg_field':
    case 'record_get':
    case 'attr_get':
    case 'chest_raw_get':
    case 'market_call':
    case 'var_ref':
    case 'list_get':
    case 'list_length':
    case 'list_contains':
    case 'list_index_of':
    case 'list_filter':
    case 'list_map':
    case 'list_sort':
    case 'prop_get':
    case 'seq_includes':
    case 'str_slice':
    case 'str_split':
    case 'parse_int':
    case 'raw_js_expr':
      return true
    case 'list_lit':
      return expr.items.some(exprDependsOnEvent)
    case 'obj_lit':
      return expr.entries.some((en) => exprDependsOnEvent(en.value))
    case 'is_multiple':
      return exprDependsOnEvent(expr.value) || exprDependsOnEvent(expr.divisor)
    case 'in_range':
      return exprDependsOnEvent(expr.value) || exprDependsOnEvent(expr.min) || exprDependsOnEvent(expr.max)
    case 'is_null':
    case 'is_integer':
      return exprDependsOnEvent(expr.value)
    case 'binary':
      return exprDependsOnEvent(expr.left) || exprDependsOnEvent(expr.right)
    case 'unary':
      return exprDependsOnEvent(expr.arg)
    case 'math_fn':
      if (expr.fn === 'min' && expr.args.some((a) => a.kind === 'num_lit')) return false
      return expr.args.some(exprDependsOnEvent)
    case 'text_join':
      return expr.parts.some(exprDependsOnEvent)
    default:
      return false
  }
}

function foldConstantExpr(expr: ExprNode): ExprNode {
  if (expr.kind === 'binary') {
    const l = foldConstantExpr(expr.left)
    const r = foldConstantExpr(expr.right)
    if (l.kind === 'num_lit' && r.kind === 'num_lit') {
      switch (expr.op) {
        case '+': return { kind: 'num_lit', value: l.value + r.value }
        case '-': return { kind: 'num_lit', value: l.value - r.value }
        case '*': return { kind: 'num_lit', value: l.value * r.value }
        case '/': return r.value !== 0 ? { kind: 'num_lit', value: l.value / r.value } : { ...expr, left: l, right: r }
        case '%': return r.value !== 0 ? { kind: 'num_lit', value: l.value % r.value } : { ...expr, left: l, right: r }
      }
    }
    if (expr.op === '+' && l.kind === 'str_lit' && r.kind === 'str_lit') {
      return { kind: 'str_lit', value: l.value + r.value }
    }
    return { ...expr, left: l, right: r }
  }
  if (expr.kind === 'text_join') {
    const folded: ExprNode[] = []
    for (const rawP of expr.parts) {
      const p = foldConstantExpr(rawP)
      if (p.kind === 'str_lit' && p.value === '' && expr.parts.length > 1) continue
      const prev = folded[folded.length - 1]
      if (prev?.kind === 'str_lit' && p.kind === 'str_lit') {
        folded[folded.length - 1] = { kind: 'str_lit', value: prev.value + p.value }
      } else {
        folded.push(p)
      }
    }
    if (folded.length === 0) return { kind: 'str_lit', value: '' }
    if (folded.length === 1 && folded[0].kind === 'str_lit') return folded[0]
    return { kind: 'text_join', parts: folded }
  }
  return expr
}

const OP_PREC: Record<BinaryOperator, number> = {
  '||': 1,
  '??': 1,
  '&&': 2,
  '===': 3,
  '!==': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
}

function recordKeyCode(scope: RecordScope, name: string, cidExpr: string): string {
  if (scope === 'shop') return JSON.stringify(name)
  return `${JSON.stringify(`${name}:`)} + ${cidExpr}`
}

function emitEventField(field: ExprNode & { kind: 'event_field' }, ctx: ScopeCtx): string {
  const ev = ctx.ev
  switch (field.field) {
    case 'amount': return `${ev}.amount`
    case 'net': return `${ev}.net`
    case 'fee': return `${ev}.fee`
    case 'tax': return `${ev}.tax`
    case 'currency': return `${ev}.currency`
    case 'customer_name': return `${ev}.customer.name`
    case 'customer_id': return ctx.cidExpr
    case 'terminal_name': return `${ev}.terminal.name`
    case 'terminal_id': return `${ev}.terminal.id`
    case 'today_date': return `${ev}.created.slice(0, 10)`
    case 'jst_hour': return `Number(${ev}.created.slice(11, 13))`
    case 'event_id': return `${ev}.id`
    case 'event_type': return `${ev}.type`
    case 'created': return `${ev}.created`
    case 'shop_id': return `${ev}.shop.id`
    case 'shop_world': return `${ev}.shop.world`
    case 'shop_x': return `${ev}.shop.x`
    case 'shop_y': return `${ev}.shop.y`
    case 'shop_z': return `${ev}.shop.z`
    case 'shop_country': return `${ev}.shop.country`
    case 'quantity': return `${ev}.quantity`
    case 'unit_price': return `${ev}.unit_price`
    case 'stock_remaining': return `${ev}.stock.remaining`
    case 'stock_capacity': return `${ev}.stock.capacity`
    case 'item_id': return `${ev}.item.id`
    case 'item_name': return `${ev}.item.name`
    case 'item_count': return `${ev}.item.count`
    case 'item_renamed': return `${ev}.item.renamed`
    case 'item_enchants': return `${ev}.item.enchants`
    case 'form_id': return `${ev}.form.id`
    case 'form_name': return `${ev}.form.name`
    case 'menu_id': return `${ev}.menu.id`
    case 'menu_name': return `${ev}.menu.name`
    case 'button_key': return `${ev}.button.key`
    case 'button_slot': return `${ev}.button.slot`
    case 'lot_id': return `${ev}.lot.id`
    case 'lot_buyout': return `${ev}.lot.buyout`
    case 'lot_start': return `${ev}.lot.start`
    case 'lot_ends_at': return `${ev}.lot.ends_at`
    case 'lot_country': return `${ev}.lot.country`
    case 'decree_id': return `${ev}.decree.id`
    case 'decree_title': return `${ev}.decree.title`
    case 'decree_item': return `${ev}.decree.item`
    case 'decree_quantity': return `${ev}.decree.quantity`
    case 'decree_reward': return `${ev}.decree.reward`
    case 'decree_deadline': return `${ev}.decree.deadline`
    case 'decree_cap': return `${ev}.decree.cap`
    case 'decree_source': return `${ev}.decree.source`
    case 'offer_id': return `${ev}.offer.id`
    case 'offer_name': return `${ev}.offer.name`
    case 'offer_payout': return `${ev}.payout`
    case 'mandate_id': return `${ev}.mandate.id`
    case 'mandate_name': return `${ev}.mandate.name`
    case 'mandate_amount': return `${ev}.mandate.amount`
    case 'mandate_every': return `${ev}.mandate.every`
    case 'mandate_total': return `${ev}.mandate.total`
    case 'mandate_next': return `${ev}.mandate.next`
    case 'charge_amount': return `${ev}.charge.amount`
    case 'charge_shortfall': return `${ev}.charge.shortfall`
    case 'charge_skipped': return `${ev}.charge.skipped`
    case 'charged_total': return `${ev}.charged_total`
    case 'mandate_remaining': return `${ev}.remaining`
    case 'mandate_reason': return `${ev}.reason`
    case 'called_fn': return `${ev}.fn`
    case 'caller_id': return `${ev}.caller.id`
    case 'caller_name': return `${ev}.caller.name`
    case 'origin_type': return `${ev}.origin.type`
    case 'origin_by_customer': return `${ev}.origin.by_customer`
    case 'called_args': return `${ev}.args`
  }
}

function emitExpr(rawExpr: ExprNode, ctx: ScopeCtx, parentPrec = 0, wantNumeric = false, preserveNull = false): string {
  const expr = foldConstantExpr(rawExpr)
  const wrap = (code: string, myPrec: number) => (myPrec < parentPrec ? `(${code})` : code)

  switch (expr.kind) {
    case 'num_lit': {
      const safeNum = Number.isFinite(expr.value) ? expr.value : 0
      return safeNum < 0 ? wrap(String(safeNum), 0) : String(safeNum)
    }
    case 'str_lit':
      return JSON.stringify(expr.value)
    case 'bool_lit':
      return expr.value ? 'true' : 'false'
    case 'null_lit':
      return 'null'
    case 'event_field':
      return emitEventField(expr, ctx)
    case 'form_field': {
      const base = fmtMemberAccess(`${ctx.ev}.fields`, expr.key || 'field')
      return expr.subfield ? `${base}.${expr.subfield}` : base
    }
    case 'arg_field':
      return fmtMemberAccess(`${ctx.ev}.args`, expr.key || 'n')
    case 'stamp_metric': {
      if (ctx.stampCtx) {
        const { varName, goal, inCompleteBranch } = ctx.stampCtx
        if (inCompleteBranch) {
          return expr.metric === 'current' ? String(goal) : '0'
        }
        if (expr.metric === 'current') return wrap(`${varName} % ${goal}`, 6)
        return wrap(`${goal} - (${varName} % ${goal})`, 5)
      }
      return '0'
    }
    case 'record_get': {
      ctx.stats.naiveCalls++
      const ck = cacheKeyForRecord(expr.scope, expr.name)
      const hit = ctx.cache.get(ck)
      if (hit) {
        if (ctx.currentStmtId) {
          ctx.stats.reusedBlocks.add(ctx.currentStmtId)
          ctx.blockBadges[ctx.currentStmtId] = { ...ctx.blockBadges[ctx.currentStmtId], reused: true }
        }
        if (expr.fallback && hit.canBeNull) {
          const fb = emitExpr(expr.fallback, ctx, 2)
          const raw = `${hit.exprCode} ?? ${fb}`
          return wantNumeric ? `Number(${raw})` : wrap(raw, 1)
        }
        if (wantNumeric && !hit.isNumeric) {
          return hit.canBeNull ? `Number(${hit.exprCode} ?? 0)` : `Number(${hit.exprCode})`
        }
        return hit.exprCode
      }
      ctx.stats.actualCalls++
      const keyCode = recordKeyCode(expr.scope, expr.name, ctx.cidExpr)
      const getCall = `await nozk.chest.get(${keyCode})`
      if (preserveNull && !expr.fallback) return wrap(getCall, 1)
      if (expr.fallback) {
        const fb = emitExpr(expr.fallback, ctx, 2)
        const withFb = `(${getCall}) ?? ${fb}`
        return wantNumeric && expr.fallback.kind !== 'num_lit' ? `Number(${withFb})` : wrap(withFb, 1)
      }
      if (wantNumeric) return `Number((${getCall}) ?? 0)`
      return wrap(getCall, 1)
    }
    case 'attr_get': {
      ctx.stats.naiveCalls++
      const ck = !expr.customCustomer ? cacheKeyForAttr(expr.attr) : null
      const hit = ck ? ctx.cache.get(ck) : undefined
      if (hit) {
        if (ctx.currentStmtId) {
          ctx.stats.reusedBlocks.add(ctx.currentStmtId)
          ctx.blockBadges[ctx.currentStmtId] = { ...ctx.blockBadges[ctx.currentStmtId], reused: true }
        }
        if (expr.fallback && hit.canBeNull) {
          const fb = emitExpr(expr.fallback, ctx, 2)
          const raw = `${hit.exprCode} ?? ${fb}`
          return wantNumeric ? `Number(${raw})` : wrap(raw, 1)
        }
        if (wantNumeric && !hit.isNumeric) {
          return hit.canBeNull ? `Number(${hit.exprCode} ?? 0)` : `Number(${hit.exprCode})`
        }
        return hit.exprCode
      }
      ctx.stats.actualCalls++
      const target = expr.customCustomer ? emitExpr(expr.customCustomer, ctx, 0) : ctx.cidExpr
      const getCall = `await nozk.attrs.get(${target}, ${JSON.stringify(expr.attr)})`
      if (preserveNull && !expr.fallback) return wrap(getCall, 1)
      if (expr.fallback) {
        const fb = emitExpr(expr.fallback, ctx, 2)
        const withFb = `(${getCall}) ?? ${fb}`
        return wantNumeric && expr.fallback.kind !== 'num_lit' ? `Number(${withFb})` : wrap(withFb, 1)
      }
      if (wantNumeric) return `Number((${getCall}) ?? 0)`
      return wrap(getCall, 1)
    }
    case 'chest_raw_get': {
      ctx.stats.naiveCalls++
      ctx.stats.actualCalls++
      const kCode = emitExpr(expr.key, ctx, 0)
      const getCall = `await nozk.chest.get(${kCode})`
      if (preserveNull && !expr.fallback) return wrap(getCall, 1)
      if (expr.fallback) {
        const fb = emitExpr(expr.fallback, ctx, 2)
        return wrap(`(${getCall}) ?? ${fb}`, 1)
      }
      return wantNumeric ? `Number((${getCall}) ?? 0)` : wrap(getCall, 1)
    }
    case 'market_call': {
      ctx.stats.naiveCalls++
      ctx.stats.actualCalls++
      switch (expr.method) {
        case 'get': {
          const itemCode = emitExpr(expr.item ?? strLit('diamond'), ctx, 0)
          return wrap(`await nozk.market.get(${itemCode})`, 1)
        }
        case 'auction': {
          const idCode = emitExpr(expr.lotId ?? strLit('1'), ctx, 0)
          return wrap(`await nozk.market.auction(${idCode})`, 1)
        }
        case 'decrees':
          return wrap('await nozk.market.decrees()', 1)
        case 'auctions': {
          const props: string[] = []
          if (expr.item && !(expr.item.kind === 'str_lit' && !expr.item.value)) {
            props.push(`item: ${emitExpr(expr.item, ctx, 0)}`)
          }
          if (expr.limit) props.push(`limit: ${emitExpr(expr.limit, ctx, 0, true)}`)
          const arg = props.length > 0 ? `{ ${props.join(', ')} }` : ''
          return wrap(`await nozk.market.auctions(${arg})`, 1)
        }
        case 'auctionHistory': {
          const props: string[] = [`item: ${emitExpr(expr.item ?? strLit('diamond'), ctx, 0)}`]
          if (expr.days) props.push(`days: ${emitExpr(expr.days, ctx, 0, true)}`)
          if (expr.limit) props.push(`limit: ${emitExpr(expr.limit, ctx, 0, true)}`)
          return wrap(`await nozk.market.auctionHistory({ ${props.join(', ')} })`, 1)
        }
      }
      break
    }
    case 'is_multiple': {
      const v = emitExpr(expr.value, ctx, 6, true)
      const d = emitExpr(expr.divisor, ctx, 7, true)
      return wrap(`${v} % ${d} === 0`, 3)
    }
    case 'in_range': {
      const v = emitExpr(expr.value, ctx, 4, true)
      const lo = emitExpr(expr.min, ctx, 4, true)
      const hi = emitExpr(expr.max, ctx, 4, true)
      return wrap(`${v} >= ${lo} && ${v} <= ${hi}`, 2)
    }
    case 'is_null': {
      const v = emitExpr(expr.value, ctx, 4, false, true)
      return wrap(`${v} ${expr.negated ? '!==' : '==='} null`, 3)
    }
    case 'binary': {
      const prec = OP_PREC[expr.op]
      const numericOp = ['-', '*', '/', '%', '<', '<=', '>', '>='].includes(expr.op)
      const l = emitExpr(expr.left, ctx, prec, numericOp)
      const r = emitExpr(expr.right, ctx, prec + 1, numericOp)
      return wrap(`${l} ${expr.op} ${r}`, prec)
    }
    case 'unary': {
      const a = emitExpr(expr.arg, ctx, 7, expr.op === '-')
      return wrap(`${expr.op}${a}`, 7)
    }
    case 'math_fn': {
      const args = expr.args.map((a) => emitExpr(a, ctx, 0, true)).join(', ')
      return `Math.${expr.fn}(${args})`
    }
    case 'text_join': {
      if (expr.parts.length === 0) return '""'
      if (expr.parts.length === 1) {
        const single = expr.parts[0]
        return single.kind === 'str_lit' ? JSON.stringify(single.value) : `String(${emitExpr(single, ctx, 0)})`
      }
      const chunks = expr.parts.map((p, idx) => {
        if (p.kind === 'str_lit') return JSON.stringify(p.value)
        const c = emitExpr(p, ctx, 6)
        return idx === 0 && expr.parts[1]?.kind !== 'str_lit' ? `String(${c})` : c
      })
      return wrap(chunks.join(' + '), 5)
    }
    case 'var_ref':
      return sanitizeVarBase(expr.name)
    case 'list_lit':
      return `[${expr.items.map((it) => emitExpr(it, ctx, 0)).join(', ')}]`
    case 'obj_lit': {
      if (expr.entries.length === 0) return wrap('{}', 0)
      const inner = expr.entries.map((en) => `${fmtObjKey(en.key)}: ${emitExpr(en.value, ctx, 0)}`).join(', ')
      return wrap(`{ ${inner} }`, 7)
    }
    case 'prop_get': {
      const tgt = emitExpr(expr.target, ctx, 7)
      return fmtMemberAccess(tgt, expr.prop || 'key')
    }
    case 'seq_includes': {
      const tgt = emitExpr(expr.target, ctx, 7)
      const item = emitExpr(expr.item, ctx, 0)
      return `${tgt}.includes(${item})`
    }
    case 'str_slice': {
      const tgt = emitExpr(expr.target, ctx, 7)
      const st = emitExpr(expr.start, ctx, 0, true)
      const en = expr.end ? `, ${emitExpr(expr.end, ctx, 0, true)}` : ''
      return `${tgt}.slice(${st}${en})`
    }
    case 'str_split': {
      const tgt = emitExpr(expr.target, ctx, 7)
      const sep = emitExpr(expr.sep, ctx, 0)
      return `${tgt}.split(${sep})`
    }
    case 'parse_int': {
      const txt = emitExpr(expr.text, ctx, 0)
      return expr.radix !== undefined ? `parseInt(${txt}, ${expr.radix})` : `parseInt(${txt})`
    }
    case 'is_integer':
      return `Number.isInteger(${emitExpr(expr.value, ctx, 0)})`
    case 'list_filter': {
      const tgt = emitExpr(expr.list, ctx, 7)
      const v = sanitizeVarBase(expr.itemVar || 'x', 'x')
      const body = emitExpr(expr.cond, ctx, 0)
      return `${tgt}.filter(${v} => ${body})`
    }
    case 'list_map': {
      const tgt = emitExpr(expr.list, ctx, 7)
      const v = sanitizeVarBase(expr.itemVar || 'x', 'x')
      const body = emitExpr(expr.expr, ctx, 0)
      return `${tgt}.map(${v} => ${body})`
    }
    case 'list_sort': {
      const tgt = emitExpr(expr.list, ctx, 7)
      if (expr.order === 'lex') return `${tgt}.sort()`
      return expr.order === 'desc' ? `${tgt}.sort((a, b) => b - a)` : `${tgt}.sort((a, b) => a - b)`
    }
    case 'list_get': {
      const vName = sanitizeVarBase(expr.name)
      return `${vName}[${emitZeroBasedIndex(expr.index, ctx)}]`
    }
    case 'list_length':
      return `${sanitizeVarBase(expr.name)}.length`
    case 'list_contains': {
      const vName = sanitizeVarBase(expr.name)
      const itemCode = emitExpr(expr.item, ctx, 0)
      return `${vName}.includes(${itemCode})`
    }
    case 'list_index_of': {
      const vName = sanitizeVarBase(expr.name)
      const itemCode = emitExpr(expr.item, ctx, 0)
      return wrap(`${vName}.indexOf(${itemCode}) + 1`, 5)
    }
    case 'raw_js_expr':
      return wrap(expr.code.trim() || 'null', 0)
  }
}

/** Scratch と同じ 1 始まりの番目を JS の 0 始まりに直す */
function emitZeroBasedIndex(rawIndex: ExprNode, ctx: ScopeCtx): string {
  const idx = foldConstantExpr(rawIndex)
  if (idx.kind === 'num_lit' && Number.isInteger(idx.value) && idx.value >= 1) {
    return String(idx.value - 1)
  }
  if (idx.kind === 'binary' && idx.op === '+' && idx.right.kind === 'num_lit' && idx.right.value === 1) {
    return emitExpr(idx.left, ctx, 0, true)
  }
  const code = emitExpr(idx, ctx, 5, true)
  return `${code} - 1`
}

interface LineBuffer {
  lines: string[]
  lineToBlocks: Record<number, string[]>
}

function pushLine(buf: LineBuffer, indent: number, text: string, blockId?: string): void {
  const pad = '  '.repeat(indent)
  for (const sub of text.split('\n')) {
    buf.lines.push(sub.length > 0 ? pad + sub : '')
    const lineNo = buf.lines.length
    if (blockId) {
      if (!buf.lineToBlocks[lineNo]) buf.lineToBlocks[lineNo] = []
      if (!buf.lineToBlocks[lineNo].includes(blockId)) buf.lineToBlocks[lineNo].push(blockId)
    }
  }
}

function makeIdempKeyExpr(counter: { count: number }, ctx: ScopeCtx, customSuffix?: string): string {
  counter.count++
  const n = counter.count
  const ev = ctx.ev
  if (ctx.loopVar) {
    const tag = customSuffix ? `${customSuffix}:` : n > 1 ? `${n}:` : ''
    return `${ev}.id + ":${tag}" + ${ctx.loopVar}`
  }
  if (customSuffix && customSuffix.trim()) {
    return `${ev}.id + ${JSON.stringify(`:${customSuffix.trim()}`)}`
  }
  if (n === 1) return `${ev}.id`
  return `${ev}.id + ":${n}"`
}

function emitStmtList(list: StmtNode[], indent: number, ctx: ScopeCtx, buf: LineBuffer, isTopLevel = false): void {
  for (let i = 0; i < list.length; i++) {
    const stmt = list[i]
    ctx.currentStmtId = stmt.id

    if (stmt.comment && stmt.comment.trim()) {
      for (const cLine of stmt.comment.trim().split('\n')) {
        pushLine(buf, indent, `// ${cLine.replace(/^\/\/\s?/, '')}`, stmt.id)
      }
    }

    // Non-speculative Read CSE
    const uncondReads = new Map<string, number>()
    for (const topE of getTopLevelExprsOfStmt(stmt)) {
      collectExprReads(topE, uncondReads, true)
    }
    for (const [rk] of uncondReads) {
      if (ctx.cache.has(rk)) continue
      const totalDomReads = countDominatedReadsAfter(list, i, rk)
      if (totalDomReads >= 2) {
        if (rk.startsWith('cust:') || rk.startsWith('shop:')) {
          const isCust = rk.startsWith('cust:')
          const rName = rk.slice(5)
          const vName = allocVar(ctx.usedVars, rName)
          const keyCode = recordKeyCode(isCust ? 'customer' : 'shop', rName, ctx.cidExpr)
          ctx.stats.naiveCalls++
          ctx.stats.actualCalls++
          pushLine(buf, indent, `const ${vName} = await nozk.chest.get(${keyCode})`, stmt.id)
          ctx.cache.set(rk, { exprCode: vName, isNumeric: false, canBeNull: true })
        } else if (rk.startsWith('attr:')) {
          const aKey = rk.slice(5)
          const vName = allocVar(ctx.usedVars, aKey)
          ctx.stats.naiveCalls++
          ctx.stats.actualCalls++
          pushLine(buf, indent, `const ${vName} = await nozk.attrs.get(${ctx.cidExpr}, ${JSON.stringify(aKey)})`, stmt.id)
          ctx.cache.set(rk, { exprCode: vName, isNumeric: false, canBeNull: true })
        }
      }
    }

    switch (stmt.kind) {
      case 'cashback_pct': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: '手数料 1G' }
        const pct = Math.max(0, stmt.percent)
        const cap = Math.max(1, Math.min(1000, Math.floor(stmt.maxG || 1000)))
        const baseField = stmt.base === 'net' ? `${ctx.ev}.net` : `${ctx.ev}.amount`
        const vPoint = allocVar(ctx.usedVars, 'point')
        const keyExpr = makeIdempKeyExpr(ctx.payoutCounter, ctx)
        const memoProp = stmt.memo?.trim() ? `, memo: ${JSON.stringify(stmt.memo.trim().slice(0, 64))}` : ''
        pushLine(buf, indent, `const ${vPoint} = Math.min(Math.floor((${baseField} * ${pct}) / 100), ${cap})`, stmt.id)
        const isLastTop = isTopLevel && i === list.length - 1
        if (isLastTop) {
          pushLine(buf, indent, `if (${vPoint} < 1) return`, stmt.id)
          pushLine(buf, indent, `await nozk.payouts.create({ to: ${ctx.cidExpr}, amount: ${vPoint}, key: ${keyExpr}${memoProp} })`, stmt.id)
        } else {
          pushLine(buf, indent, `if (${vPoint} >= 1) {`, stmt.id)
          pushLine(buf, indent + 1, `await nozk.payouts.create({ to: ${ctx.cidExpr}, amount: ${vPoint}, key: ${keyExpr}${memoProp} })`, stmt.id)
          pushLine(buf, indent, '}', stmt.id)
        }
        break
      }

      case 'payout': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: '手数料 1G' }
        const toCode = stmt.customTo ? emitExpr(stmt.customTo, ctx, 0) : ctx.cidExpr
        const keyExpr = makeIdempKeyExpr(ctx.payoutCounter, ctx, stmt.keySuffix)
        const memoProp = stmt.memo?.trim() ? `, memo: ${JSON.stringify(stmt.memo.trim().slice(0, 64))}` : ''
        const foldedAmt = foldConstantExpr(stmt.amount)
        const cap = Math.max(1, Math.min(1000, Math.floor(stmt.maxG ?? 1000)))

        if (foldedAmt.kind === 'num_lit') {
          const intAmt = Math.min(cap, Math.floor(foldedAmt.value))
          if (intAmt >= 1) {
            pushLine(buf, indent, `await nozk.payouts.create({ to: ${toCode}, amount: ${intAmt}, key: ${keyExpr}${memoProp} })`, stmt.id)
          }
        } else {
          const rawAmt = emitExpr(foldedAmt, ctx, 0, true)
          const needsMin = exprDependsOnEvent(foldedAmt) || stmt.maxG != null
          const clampedCode = needsMin ? `Math.min(Math.floor(${rawAmt}), ${cap})` : `Math.floor(${rawAmt})`
          const vAmt = allocVar(ctx.usedVars, 'amount')
          pushLine(buf, indent, `const ${vAmt} = ${clampedCode}`, stmt.id)
          pushLine(buf, indent, `if (${vAmt} >= 1) {`, stmt.id)
          pushLine(buf, indent + 1, `await nozk.payouts.create({ to: ${toCode}, amount: ${vAmt}, key: ${keyExpr}${memoProp} })`, stmt.id)
          pushLine(buf, indent, '}', stmt.id)
        }
        break
      }

      case 'offer_create': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: '無料' }
        const toCode = stmt.customTo ? emitExpr(stmt.customTo, ctx, 0) : ctx.cidExpr
        const nameCode = emitExpr(stmt.name, ctx, 0)
        const amtCode = emitExpr(stmt.amount, ctx, 0, true)
        const totalCode = emitExpr(stmt.total, ctx, 0, true)
        const keyExpr = makeIdempKeyExpr(ctx.offerCounter, ctx, stmt.keySuffix)
        const mandateProps = [
          `amount: ${amtCode}`,
          `every: ${JSON.stringify(stmt.every)}`,
          `total: ${totalCode}`,
          `cancelable: ${stmt.cancelable ? 'true' : 'false'}`,
        ]
        if (stmt.start && !(stmt.start.kind === 'str_lit' && !stmt.start.value.trim())) {
          mandateProps.push(`start: ${emitExpr(stmt.start, ctx, 0)}`)
        }
        const outerProps = [`to: ${toCode}`, `name: ${nameCode}`]
        if (!stmt.cancelable && stmt.payout) {
          outerProps.push(`payout: ${emitExpr(stmt.payout, ctx, 0, true)}`)
        }
        outerProps.push(`mandate: { ${mandateProps.join(', ')} }`)
        if (stmt.expiresInHours) {
          outerProps.push(`expiresInHours: ${emitExpr(stmt.expiresInHours, ctx, 0, true)}`)
        }
        outerProps.push(`key: ${keyExpr}`)
        const callCode = `await nozk.offers.create({ ${outerProps.join(', ')} })`
        if (stmt.bindVar) {
          const v = sanitizeVarBase(stmt.bindVar)
          ctx.usedVars.add(v)
          pushLine(buf, indent, `const ${v} = ${callCode}`, stmt.id)
        } else {
          pushLine(buf, indent, callCode, stmt.id)
        }
        break
      }

      case 'stamp_card': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.125' }
        const goal = Math.max(1, Math.floor(stmt.goal || 10))
        const ck = cacheKeyForRecord('customer', stmt.recordName)
        const vStamp = allocVar(ctx.usedVars, 'n')
        const keyCode = recordKeyCode('customer', stmt.recordName, ctx.cidExpr)
        pushLine(buf, indent, `const ${vStamp} = await nozk.chest.incr(${keyCode}, 1)`, stmt.id)

        const baseCache = new Map(ctx.cache)
        baseCache.set(ck, { exprCode: vStamp, isNumeric: true, canBeNull: false })

        const mutComplete = new Set<string>()
        for (const s of stmt.onComplete) collectMutatedKeysInStmt(s, mutComplete)
        const mutProgress = new Set<string>()
        for (const s of stmt.onProgress) collectMutatedKeysInStmt(s, mutProgress)

        pushLine(buf, indent, `if (${vStamp} % ${goal} === 0) {`, stmt.id)
        emitStmtList(
          stmt.onComplete,
          indent + 1,
          { ...ctx, cache: new Map(baseCache), stampCtx: { varName: vStamp, goal, inCompleteBranch: true } },
          buf,
        )
        if (stmt.onProgress.length > 0) {
          pushLine(buf, indent, '} else {', stmt.id)
          emitStmtList(
            stmt.onProgress,
            indent + 1,
            { ...ctx, cache: new Map(baseCache), stampCtx: { varName: vStamp, goal, inCompleteBranch: false } },
            buf,
          )
        }
        pushLine(buf, indent, '}', stmt.id)

        ctx.cache.set(ck, { exprCode: vStamp, isNumeric: true, canBeNull: false })
        const allMut = new Set([...mutComplete, ...mutProgress])
        invalidateCache(ctx.cache, allMut)
        break
      }

      case 'first_visit': {
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.125' }
        const ck = cacheKeyForRecord('customer', stmt.recordName || 'visits')
        let vVisits: string
        const existing = ctx.cache.get(ck)
        if (existing && existing.isNumeric) {
          vVisits = existing.exprCode
          ctx.stats.naiveCalls++
          ctx.stats.reusedBlocks.add(stmt.id)
          ctx.blockBadges[stmt.id] = { reused: true }
        } else {
          ctx.stats.naiveCalls++
          ctx.stats.actualCalls++
          vVisits = allocVar(ctx.usedVars, 'visits')
          const keyCode = recordKeyCode('customer', stmt.recordName || 'visits', ctx.cidExpr)
          pushLine(buf, indent, `const ${vVisits} = await nozk.chest.incr(${keyCode}, 1)`, stmt.id)
          ctx.cache.set(ck, { exprCode: vVisits, isNumeric: true, canBeNull: false })
        }

        const mutThen = new Set<string>()
        for (const s of stmt.thenBody) collectMutatedKeysInStmt(s, mutThen)
        const mutElse = new Set<string>()
        for (const s of stmt.elseBody) collectMutatedKeysInStmt(s, mutElse)

        pushLine(buf, indent, `if (${vVisits} === 1) {`, stmt.id)
        emitStmtList(stmt.thenBody, indent + 1, { ...ctx, cache: new Map(ctx.cache) }, buf)
        if (stmt.elseBody.length > 0) {
          pushLine(buf, indent, '} else {', stmt.id)
          emitStmtList(stmt.elseBody, indent + 1, { ...ctx, cache: new Map(ctx.cache) }, buf)
        }
        pushLine(buf, indent, '}', stmt.id)
        invalidateCache(ctx.cache, new Set([...mutThen, ...mutElse]))
        break
      }

      case 'time_window': {
        const start = ((Math.floor(stmt.startHour) % 24) + 24) % 24
        const end = ((Math.floor(stmt.endHour) % 24) + 24) % 24
        const vHour = allocVar(ctx.usedVars, 'hour')
        pushLine(buf, indent, `const ${vHour} = Number(${ctx.ev}.created.slice(11, 13))`, stmt.id)
        const cond =
          start === end
            ? 'true'
            : start < end
              ? `${vHour} >= ${start} && ${vHour} < ${end}`
              : `${vHour} >= ${start} || ${vHour} < ${end}`

        const mutThen = new Set<string>()
        for (const s of stmt.thenBody) collectMutatedKeysInStmt(s, mutThen)
        const mutElse = new Set<string>()
        for (const s of stmt.elseBody) collectMutatedKeysInStmt(s, mutElse)

        pushLine(buf, indent, `if (${cond}) {`, stmt.id)
        emitStmtList(stmt.thenBody, indent + 1, { ...ctx, cache: new Map(ctx.cache) }, buf)
        if (stmt.elseBody.length > 0) {
          pushLine(buf, indent, '} else {', stmt.id)
          emitStmtList(stmt.elseBody, indent + 1, { ...ctx, cache: new Map(ctx.cache) }, buf)
        }
        pushLine(buf, indent, '}', stmt.id)
        invalidateCache(ctx.cache, new Set([...mutThen, ...mutElse]))
        break
      }

      case 'record_incr': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.125' }
        const ck = cacheKeyForRecord(stmt.scope, stmt.name)
        const deltaCode = emitExpr(stmt.delta, ctx, 0, true)
        const keyCode = recordKeyCode(stmt.scope, stmt.name, ctx.cidExpr)
        const readsLater = countDominatedReadsAfter(list, i + 1, ck)
        if (readsLater > 0) {
          const vName = allocVar(ctx.usedVars, stmt.name)
          pushLine(buf, indent, `const ${vName} = await nozk.chest.incr(${keyCode}, ${deltaCode})`, stmt.id)
          ctx.cache.set(ck, { exprCode: vName, isNumeric: true, canBeNull: false })
        } else {
          pushLine(buf, indent, `await nozk.chest.incr(${keyCode}, ${deltaCode})`, stmt.id)
          ctx.cache.delete(ck)
        }
        break
      }

      case 'record_set': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.125' }
        const ck = cacheKeyForRecord(stmt.scope, stmt.name)
        const valCode = emitExpr(stmt.value, ctx, 0)
        const keyCode = recordKeyCode(stmt.scope, stmt.name, ctx.cidExpr)
        const readsLater = countDominatedReadsAfter(list, i + 1, ck)
        const isPrimitiveLit =
          stmt.value.kind === 'num_lit' || stmt.value.kind === 'str_lit' || stmt.value.kind === 'bool_lit'
        if (readsLater > 0 && isPrimitiveLit) {
          pushLine(buf, indent, `await nozk.chest.set(${keyCode}, ${valCode})`, stmt.id)
          ctx.cache.set(ck, {
            exprCode: valCode,
            isNumeric: stmt.value.kind === 'num_lit',
            canBeNull: false,
          })
        } else {
          pushLine(buf, indent, `await nozk.chest.set(${keyCode}, ${valCode})`, stmt.id)
          ctx.cache.delete(ck)
        }
        break
      }

      case 'record_delete': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        const ck = cacheKeyForRecord(stmt.scope, stmt.name)
        const keyCode = recordKeyCode(stmt.scope, stmt.name, ctx.cidExpr)
        pushLine(buf, indent, `await nozk.chest.delete(${keyCode})`, stmt.id)
        ctx.cache.set(ck, { exprCode: 'null', isNumeric: false, canBeNull: true })
        break
      }

      case 'bell_send': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: '鉄 0.2' }
        const toCode = stmt.customTo ? emitExpr(stmt.customTo, ctx, 0) : ctx.cidExpr
        const textCode = emitExpr({ kind: 'text_join', parts: stmt.parts }, ctx, 0)
        pushLine(buf, indent, `await nozk.bell.send({ to: ${toCode}, text: ${textCode} })`, stmt.id)
        break
      }

      case 'menu_open': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: '鉄 0.2' }
        const toCode = stmt.customTo ? emitExpr(stmt.customTo, ctx, 0) : ctx.cidExpr
        const props = [`to: ${toCode}`, `menu: ${JSON.stringify(stmt.menu)}`]
        if (stmt.values.length > 0) {
          const vEntries = stmt.values.map((v) => `${fmtObjKey(v.key)}: ${emitExpr(v.value, ctx, 0)}`).join(', ')
          props.push(`values: { ${vEntries} }`)
        }
        if (stmt.buttons.length > 0) {
          const bEntries = stmt.buttons
            .map((b) => {
              const bp: string[] = []
              if (b.icon) bp.push(`icon: ${JSON.stringify(b.icon)}`)
              if (b.amount) bp.push(`amount: ${emitExpr(b.amount, ctx, 0, true)}`)
              if (b.hidden) bp.push(`hidden: ${emitExpr(b.hidden, ctx, 0)}`)
              return `${fmtObjKey(b.key)}: { ${bp.join(', ')} }`
            })
            .join(', ')
          props.push(`buttons: { ${bEntries} }`)
        }
        const openCall = `await nozk.menus.open({ ${props.join(', ')} })`
        if (stmt.skipOnNotNow) {
          const vErr = allocVar(ctx.usedVars, 'e')
          pushLine(buf, indent, 'try {', stmt.id)
          pushLine(buf, indent + 1, openCall, stmt.id)
          pushLine(buf, indent, `} catch (${vErr}) {`, stmt.id)
          pushLine(buf, indent + 1, `if (${vErr}.code !== "not_now" && ${vErr}.code !== "offline") throw ${vErr}`, stmt.id)
          pushLine(buf, indent, '}', stmt.id)
        } else if (stmt.bindVar) {
          const v = sanitizeVarBase(stmt.bindVar)
          ctx.usedVars.add(v)
          pushLine(buf, indent, `const ${v} = ${openCall}`, stmt.id)
        } else {
          pushLine(buf, indent, openCall, stmt.id)
        }
        break
      }

      case 'allay_call': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: '石炭 1' }
        ctx.allayCounter.count++
        const seq = ctx.allayCounter.count
        const suffix = stmt.keySuffix?.trim() || (seq > 1 ? String(seq) : '')
        const keyCode = suffix ? `${ctx.ev}.id + ${JSON.stringify(`:${suffix}`)}` : `${ctx.ev}.id`
        const props: string[] = [`fn: ${emitExpr(stmt.fn, ctx, 0)}`]
        if (stmt.argsEntries.length > 0) {
          const aEntries = stmt.argsEntries
            .map((a) => `${fmtObjKey(a.key || 'arg')}: ${emitExpr(a.value, ctx, 0)}`)
            .join(', ')
          props.push(`args: { ${aEntries} }`)
        }
        if (stmt.passCustomer) {
          const cust = stmt.customCustomer ? emitExpr(stmt.customCustomer, ctx, 0) : ctx.cidExpr
          props.push(`customer: ${cust}`)
        }
        props.push(`key: ${keyCode}`)
        const callCode = `await nozk.allay.call({ ${props.join(', ')} })`
        if (stmt.skipOnFail) {
          const vErr = allocVar(ctx.usedVars, 'e')
          if (stmt.bindVar) {
            const v = sanitizeVarBase(stmt.bindVar)
            ctx.usedVars.add(v)
            pushLine(buf, indent, `let ${v} = null`, stmt.id)
            pushLine(buf, indent, 'try {', stmt.id)
            pushLine(buf, indent + 1, `${v} = ${callCode}`, stmt.id)
          } else {
            pushLine(buf, indent, 'try {', stmt.id)
            pushLine(buf, indent + 1, callCode, stmt.id)
          }
          pushLine(buf, indent, `} catch (${vErr}) {`, stmt.id)
          pushLine(buf, indent + 1, `if (${vErr}.code === "fuel_empty" || ${vErr}.code === "unavailable") throw ${vErr}`, stmt.id)
          pushLine(buf, indent + 1, `console.log("allay skipped:", ${vErr}.code, ${vErr}.message)`, stmt.id)
          pushLine(buf, indent, '}', stmt.id)
        } else if (stmt.bindVar) {
          const v = sanitizeVarBase(stmt.bindVar)
          ctx.usedVars.add(v)
          pushLine(buf, indent, `const ${v} = ${callCode}`, stmt.id)
        } else {
          pushLine(buf, indent, callCode, stmt.id)
        }
        break
      }

      case 'attr_incr': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.0005' }
        const target = stmt.customCustomer ? emitExpr(stmt.customCustomer, ctx, 0) : ctx.cidExpr
        const deltaCode = emitExpr(stmt.delta, ctx, 0, true)
        const ck = !stmt.customCustomer ? cacheKeyForAttr(stmt.attr) : null
        const readsLater = ck ? countDominatedReadsAfter(list, i + 1, ck) : 0
        if (ck && readsLater > 0) {
          const vName = allocVar(ctx.usedVars, stmt.attr)
          pushLine(buf, indent, `const ${vName} = await nozk.attrs.incr(${target}, ${JSON.stringify(stmt.attr)}, ${deltaCode})`, stmt.id)
          ctx.cache.set(ck, { exprCode: vName, isNumeric: true, canBeNull: false })
        } else {
          pushLine(buf, indent, `await nozk.attrs.incr(${target}, ${JSON.stringify(stmt.attr)}, ${deltaCode})`, stmt.id)
          if (ck) ctx.cache.delete(ck)
          else invalidateCache(ctx.cache, new Set(['attr:*']))
        }
        break
      }

      case 'attr_set': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.0005' }
        const target = stmt.customCustomer ? emitExpr(stmt.customCustomer, ctx, 0) : ctx.cidExpr
        const valCode = emitExpr(stmt.value, ctx, 0)
        const ck = !stmt.customCustomer ? cacheKeyForAttr(stmt.attr) : null
        pushLine(buf, indent, `await nozk.attrs.set(${target}, ${JSON.stringify(stmt.attr)}, ${valCode})`, stmt.id)
        const isPrimitiveLit =
          stmt.value.kind === 'num_lit' || stmt.value.kind === 'str_lit' || stmt.value.kind === 'bool_lit'
        if (ck && isPrimitiveLit && countDominatedReadsAfter(list, i + 1, ck) > 0) {
          ctx.cache.set(ck, { exprCode: valCode, isNumeric: stmt.value.kind === 'num_lit', canBeNull: false })
        } else if (ck) {
          ctx.cache.delete(ck)
        } else {
          invalidateCache(ctx.cache, new Set(['attr:*']))
        }
        break
      }

      case 'rank_up_check': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.0005' }
        const ck = cacheKeyForAttr(stmt.attr)
        const deltaFolded = foldConstantExpr(stmt.delta)
        let deltaRef = emitExpr(deltaFolded, ctx, 6, true)
        if (deltaFolded.kind !== 'num_lit' && deltaFolded.kind !== 'event_field' && deltaFolded.kind !== 'var_ref') {
          const vDelta = allocVar(ctx.usedVars, 'added')
          pushLine(buf, indent, `const ${vDelta} = ${deltaRef}`, stmt.id)
          deltaRef = vDelta
        }
        const threshCode = emitExpr(stmt.threshold, ctx, 4, true)
        const vTotal = allocVar(ctx.usedVars, stmt.attr)
        pushLine(buf, indent, `const ${vTotal} = await nozk.attrs.incr(${ctx.cidExpr}, ${JSON.stringify(stmt.attr)}, ${deltaRef})`, stmt.id)
        ctx.cache.set(ck, { exprCode: vTotal, isNumeric: true, canBeNull: false })

        const mutThen = new Set<string>()
        for (const s of stmt.thenBody) collectMutatedKeysInStmt(s, mutThen)

        pushLine(buf, indent, `if (${vTotal} >= ${threshCode} && ${vTotal} - ${deltaRef} < ${threshCode}) {`, stmt.id)
        emitStmtList(stmt.thenBody, indent + 1, { ...ctx, cache: new Map(ctx.cache) }, buf)
        pushLine(buf, indent, '}', stmt.id)
        invalidateCache(ctx.cache, mutThen)
        break
      }

      case 'horn_send': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: '鉄 25' }
        const entries = Object.entries(stmt.values)
        const varTypes = ctx.hornVarTypes[stmt.template] ?? {}
        const valObj =
          entries.length === 0
            ? ''
            : `, { ${entries.map(([k, v]) => `${fmtObjKey(k)}: ${emitExpr(v, ctx, 0, varTypes[k] === 'num')}`).join(', ')} }`
        const sendCall = `await nozk.horn.send(${JSON.stringify(stmt.template)}${valObj})`
        if (stmt.skipOnLimit) {
          const vErr = allocVar(ctx.usedVars, 'e')
          pushLine(buf, indent, 'try {', stmt.id)
          pushLine(buf, indent + 1, sendCall, stmt.id)
          pushLine(buf, indent, `} catch (${vErr}) {`, stmt.id)
          pushLine(buf, indent + 1, `if (${vErr}.code !== "horn_limit" && ${vErr}.code !== "horn_interval") throw ${vErr}`, stmt.id)
          pushLine(buf, indent + 1, `console.log("放送を見送りました: " + ${vErr}.code)`, stmt.id)
          pushLine(buf, indent, '}', stmt.id)
        } else {
          pushLine(buf, indent, sendCall, stmt.id)
        }
        break
      }

      case 'if_stmt': {
        const condCode = emitExpr(stmt.cond, ctx, 0)
        const allMut = new Set<string>()
        for (const s of stmt.thenBody) collectMutatedKeysInStmt(s, allMut)
        for (const br of stmt.elseIfs) {
          for (const s of br.body) collectMutatedKeysInStmt(s, allMut)
        }
        for (const s of stmt.elseBody) collectMutatedKeysInStmt(s, allMut)

        const baseCache = new Map(ctx.cache)
        pushLine(buf, indent, `if (${condCode}) {`, stmt.id)
        emitStmtList(stmt.thenBody, indent + 1, { ...ctx, cache: new Map(baseCache) }, buf)

        for (const br of stmt.elseIfs) {
          const brCond = emitExpr(br.cond, { ...ctx, cache: new Map(baseCache) }, 0)
          pushLine(buf, indent, `} else if (${brCond}) {`, stmt.id)
          emitStmtList(br.body, indent + 1, { ...ctx, cache: new Map(baseCache) }, buf)
        }

        if (stmt.elseBody.length > 0) {
          pushLine(buf, indent, '} else {', stmt.id)
          emitStmtList(stmt.elseBody, indent + 1, { ...ctx, cache: new Map(baseCache) }, buf)
        }
        pushLine(buf, indent, '}', stmt.id)
        invalidateCache(ctx.cache, allMut)
        break
      }

      case 'safe_try': {
        const mut = new Set<string>()
        for (const s of stmt.body) collectMutatedKeysInStmt(s, mut)
        const vErr = allocVar(ctx.usedVars, 'e')
        pushLine(buf, indent, 'try {', stmt.id)
        emitStmtList(stmt.body, indent + 1, { ...ctx, cache: new Map(ctx.cache) }, buf)
        pushLine(buf, indent, `} catch (${vErr}) {`, stmt.id)
        const whitelist = [
          'payout_customer_cap',
          'payout_corp_cap',
          'payout_max',
          'insufficient_funds',
          'limit_holders',
          'horn_limit',
          'horn_interval',
        ]
        const check = whitelist.map((c) => `${vErr}.code !== "${c}"`).join(' && ')
        pushLine(buf, indent + 1, `if (${check}) throw ${vErr}`, stmt.id)
        pushLine(buf, indent + 1, `console.log("上限のためスキップしました: " + ${vErr}.code)`, stmt.id)
        pushLine(buf, indent, '}', stmt.id)
        invalidateCache(ctx.cache, mut)
        break
      }

      case 'log_stmt': {
        const args = stmt.args.map((a) => emitExpr(a, ctx, 0)).join(', ')
        pushLine(buf, indent, `console.log(${args})`, stmt.id)
        break
      }

      case 'return_stmt':
        pushLine(
          buf,
          indent,
          stmt.value ? `return ${emitExpr(stmt.value, ctx, 0)}` : 'return',
          stmt.id,
        )
        break

      case 'throw_error':
        pushLine(buf, indent, `throw new Error(${emitExpr(stmt.message, ctx, 0)})`, stmt.id)
        break

      case 'loop_ctrl':
        if (ctx.inLoop) {
          pushLine(buf, indent, stmt.action, stmt.id)
        } else {
          ctx.blockBadges[stmt.id] = { warning: 'くり返しブロックの中で使ってください' }
          pushLine(buf, indent, 'return', stmt.id)
        }
        break

      case 'var_decl': {
        const vName = sanitizeVarBase(stmt.name)
        ctx.usedVars.add(vName)
        const initCode = emitExpr(stmt.init, ctx, 0)
        const kw = stmt.declKind === 'const' && !ctx.mutatedUserVars.has(vName) ? 'const' : 'let'
        pushLine(buf, indent, `${kw} ${vName} = ${initCode}`, stmt.id)
        break
      }

      case 'var_assign': {
        const vName = sanitizeVarBase(stmt.name)
        const valCode = emitExpr(stmt.value, ctx, 0)
        pushLine(buf, indent, `${vName} = ${valCode}`, stmt.id)
        break
      }

      case 'var_change': {
        const vName = sanitizeVarBase(stmt.name)
        const op = stmt.op ?? '+='
        const dCode = emitExpr(stmt.delta, ctx, 0, true)
        pushLine(buf, indent, `${vName} ${op} ${dCode}`, stmt.id)
        break
      }

      case 'prop_set': {
        const tgt = emitExpr(stmt.target, ctx, 7)
        const lhs = fmtMemberAccess(tgt, stmt.prop || 'key')
        const valCode = emitExpr(stmt.value, ctx, 0)
        pushLine(buf, indent, `${lhs} = ${valCode}`, stmt.id)
        break
      }

      case 'list_decl': {
        const vName = sanitizeVarBase(stmt.name, 'list')
        ctx.usedVars.add(vName)
        const elems = stmt.items.map((it) => emitExpr(it, ctx, 0)).join(', ')
        const kw = stmt.declKind === 'const' && !ctx.mutatedUserVars.has(vName) ? 'const' : 'let'
        pushLine(buf, indent, `${kw} ${vName} = [${elems}]`, stmt.id)
        break
      }

      case 'list_push': {
        const vName = sanitizeVarBase(stmt.name, 'list')
        const itemCode = emitExpr(stmt.item, ctx, 0)
        pushLine(buf, indent, `${vName}.push(${itemCode})`, stmt.id)
        break
      }

      case 'list_insert_at': {
        const vName = sanitizeVarBase(stmt.name, 'list')
        const idxCode = emitZeroBasedIndex(stmt.index, ctx)
        const itemCode = emitExpr(stmt.item, ctx, 0)
        pushLine(buf, indent, `${vName}.splice(${idxCode}, 0, ${itemCode})`, stmt.id)
        break
      }

      case 'list_delete_at': {
        const vName = sanitizeVarBase(stmt.name, 'list')
        const idxCode = emitZeroBasedIndex(stmt.index, ctx)
        pushLine(buf, indent, `${vName}.splice(${idxCode}, 1)`, stmt.id)
        break
      }

      case 'list_clear': {
        const vName = sanitizeVarBase(stmt.name, 'list')
        pushLine(buf, indent, `${vName}.length = 0`, stmt.id)
        break
      }

      case 'list_replace_at': {
        const vName = sanitizeVarBase(stmt.name, 'list')
        const idxCode = emitZeroBasedIndex(stmt.index, ctx)
        const itemCode = emitExpr(stmt.item, ctx, 0)
        pushLine(buf, indent, `${vName}[${idxCode}] = ${itemCode}`, stmt.id)
        break
      }

      case 'chest_raw_set': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.125' }
        const kCode = emitExpr(stmt.key, ctx, 0)
        const vCode = emitExpr(stmt.value, ctx, 0)
        pushLine(buf, indent, `await nozk.chest.set(${kCode}, ${vCode})`, stmt.id)
        invalidateCache(ctx.cache, new Set(['chest:*']))
        break
      }

      case 'chest_raw_incr': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        ctx.blockBadges[stmt.id] = { costLabel: 'RS 0.125' }
        const kCode = emitExpr(stmt.key, ctx, 0)
        const dCode = emitExpr(stmt.delta, ctx, 0, true)
        if (stmt.bindVar) {
          const v = sanitizeVarBase(stmt.bindVar)
          ctx.usedVars.add(v)
          pushLine(buf, indent, `const ${v} = await nozk.chest.incr(${kCode}, ${dCode})`, stmt.id)
        } else {
          pushLine(buf, indent, `await nozk.chest.incr(${kCode}, ${dCode})`, stmt.id)
        }
        invalidateCache(ctx.cache, new Set(['chest:*']))
        break
      }

      case 'chest_raw_delete': {
        ctx.stats.naiveCalls++
        ctx.stats.actualCalls++
        const kCode = emitExpr(stmt.key, ctx, 0)
        pushLine(buf, indent, `await nozk.chest.delete(${kCode})`, stmt.id)
        invalidateCache(ctx.cache, new Set(['chest:*']))
        break
      }

      case 'repeat_n': {
        ctx.blockBadges[stmt.id] = { warning: 'ループ内API注意' }
        const mut = new Set<string>()
        for (const s of stmt.body) collectMutatedKeysInStmt(s, mut)
        invalidateCache(ctx.cache, mut)
        const cntCode = emitExpr(stmt.count, ctx, 4, true)
        const vIdx = allocVar(ctx.usedVars, 'i')
        pushLine(buf, indent, `for (let ${vIdx} = 0; ${vIdx} < ${cntCode}; ${vIdx}++) {`, stmt.id)
        emitStmtList(stmt.body, indent + 1, { ...ctx, cache: new Map(ctx.cache), loopVar: vIdx, inLoop: true }, buf)
        pushLine(buf, indent, '}', stmt.id)
        invalidateCache(ctx.cache, mut)
        break
      }

      case 'for_of': {
        ctx.blockBadges[stmt.id] = { warning: 'ループ内API注意' }
        const mut = new Set<string>()
        for (const s of stmt.body) collectMutatedKeysInStmt(s, mut)
        invalidateCache(ctx.cache, mut)
        const vItem = sanitizeVarBase(stmt.itemVar || 'item', 'item')
        ctx.usedVars.add(vItem)
        const listCode = emitExpr(stmt.list, ctx, 0)
        pushLine(buf, indent, `for (const ${vItem} of ${listCode}) {`, stmt.id)
        emitStmtList(stmt.body, indent + 1, { ...ctx, cache: new Map(ctx.cache), loopVar: vItem, inLoop: true }, buf)
        pushLine(buf, indent, '}', stmt.id)
        invalidateCache(ctx.cache, mut)
        break
      }

      case 'try_catch_raw': {
        const mut = new Set<string>()
        for (const s of stmt.tryBody) collectMutatedKeysInStmt(s, mut)
        for (const s of stmt.catchBody) collectMutatedKeysInStmt(s, mut)
        const errV = sanitizeVarBase(stmt.errVar || 'e', 'e')
        ctx.usedVars.add(errV)
        pushLine(buf, indent, 'try {', stmt.id)
        emitStmtList(stmt.tryBody, indent + 1, { ...ctx, cache: new Map(ctx.cache) }, buf)
        pushLine(buf, indent, `} catch (${errV}) {`, stmt.id)
        const catchCache = new Map(ctx.cache)
        invalidateCache(catchCache, mut)
        emitStmtList(stmt.catchBody, indent + 1, { ...ctx, cache: catchCache }, buf)
        pushLine(buf, indent, '}', stmt.id)
        invalidateCache(ctx.cache, mut)
        break
      }

      case 'raw_js_stmt': {
        pushLine(buf, indent, stmt.code.trim(), stmt.id)
        ctx.cache.clear()
        break
      }
    }
  }
}

export function compileProgram(program: BlockProgram, env: CompileEnv = {}): CompileOutput {
  const trigger: TriggerType = program.trigger ?? 'terminal.paid'
  const handlers = program.handlers ?? []
  const hornVarTypes: Record<string, Record<string, HornVarType>> = {}
  for (const t of env.hornTemplates ?? DEFAULT_SHOP_ENV.hornTemplates) hornVarTypes[t.key] = t.vars
  const ev = sanitizeVarBase(program.eventParamName || 'event', 'event')
  const usedVars = new Set<string>([ev])

  const mutatedUserVars = new Set<string>()
  let hasOfferCreate = false
  const harvestUserVars = (list: StmtNode[]) => {
    for (const s of list) {
      if (s.kind === 'offer_create') hasOfferCreate = true
      if (s.kind === 'var_decl') usedVars.add(sanitizeVarBase(s.name))
      if (s.kind === 'list_decl') usedVars.add(sanitizeVarBase(s.name, 'list'))
      if (s.kind === 'for_of') usedVars.add(sanitizeVarBase(s.itemVar || 'item', 'item'))
      if (s.kind === 'var_assign' || s.kind === 'var_change') mutatedUserVars.add(sanitizeVarBase(s.name))
      if ((s.kind === 'chest_raw_incr' || s.kind === 'menu_open' || s.kind === 'offer_create' || s.kind === 'allay_call') && s.bindVar) {
        usedVars.add(sanitizeVarBase(s.bindVar))
      }
      if (s.kind === 'try_catch_raw') usedVars.add(sanitizeVarBase(s.errVar || 'e', 'e'))
      for (const ch of getChildStmtLists(s)) harvestUserVars(ch.list)
    }
  }
  for (const root of getActiveStmtRoots(program)) harvestUserVars(root)

  const singleHandlerOnly = program.body.length === 0 && handlers.length === 1
  // corp.called では event.customer が null になり得るため、先頭で event.customer.id を無条件参照しない
  const canHoistMainCustomer = (TRIGGERS[trigger].hasCustomer && trigger !== 'corp.called') || singleHandlerOnly
  const cidUses = canHoistMainCustomer ? countCustomerIdUses(program) : 0
  const hoistCid = canHoistMainCustomer && cidUses >= 2 && !usedVars.has('customerId')
  const cidExpr = hoistCid ? allocVar(usedVars, 'customerId') : `${ev}.customer.id`

  const buf: LineBuffer = { lines: [], lineToBlocks: {} }
  if (program.preambleRawJs && program.preambleRawJs.length > 0) {
    for (const raw of program.preambleRawJs) {
      pushLine(buf, 0, raw.trim())
      pushLine(buf, 0, '')
    }
  }

  const jsdocTypes = singleHandlerOnly
    ? HOPPER_EVENTS[handlers[0].eventType].jsdocType
    : [TRIGGERS[trigger].jsdocType, ...handlers.map((h) => HOPPER_EVENTS[h.eventType].jsdocType)].join(' | ')
  pushLine(buf, 0, `/** @param {${jsdocTypes}} ${ev} */`)
  pushLine(buf, 0, `export default async function (${ev}) {`)

  const ctx: ScopeCtx = {
    ev,
    cidExpr,
    cache: new Map(),
    usedVars,
    mutatedUserVars,
    payoutCounter: { count: 0 },
    offerCounter: { count: 0 },
    allayCounter: { count: 0 },
    stats: {
      naiveCalls: 0,
      actualCalls: 0,
      reusedBlocks: new Set(),
    },
    blockBadges: {},
    hornVarTypes,
  }

  if (singleHandlerOnly) {
    const h = handlers[0]
    pushLine(buf, 1, `if (${ev}.type !== ${JSON.stringify(h.eventType)}) return`)
    if (hoistCid) pushLine(buf, 1, `const ${cidExpr} = ${ev}.customer.id`)
    if (h.body.length > 0) {
      emitStmtList(h.body, 1, { ...ctx, cache: new Map() }, buf, true)
    }
  } else {
    if (hoistCid) {
      pushLine(buf, 1, `const ${cidExpr} = ${ev}.customer.id`)
    }
    for (const h of handlers) {
      pushLine(buf, 1, `if (${ev}.type === ${JSON.stringify(h.eventType)}) {`)
      emitStmtList(h.body, 2, { ...ctx, cache: new Map() }, buf, false)
      pushLine(buf, 2, 'return')
      pushLine(buf, 1, '}')
    }
    if (program.body.length === 0 && handlers.length === 0) {
      pushLine(buf, 1, '// ブロックを左から並べて機能を作ろう')
    } else if (program.body.length > 0) {
      // Hopper を使う関数には offer.accepted / mandate.* も届くため、主トリガー以外が素通りしないよう守る
      if (handlers.length > 0 || hasOfferCreate) {
        pushLine(buf, 1, `if (${ev}.type !== ${JSON.stringify(trigger)}) return`)
      }
      emitStmtList(program.body, 1, ctx, buf, true)
    }
  }

  pushLine(buf, 0, '}')
  const code = buf.lines.join('\n') + '\n'
  const analysis = analyzeNozkCode(code, undefined, { trigger, casinoLicensed: env.casinoLicensed })

  return {
    code,
    analysis,
    requiredServices: analysis.usedServices,
    lineToBlockIds: buf.lineToBlocks,
    blockBadges: ctx.blockBadges,
    stats: {
      naiveApiCalls: ctx.stats.naiveCalls,
      optimizedApiCalls: ctx.stats.actualCalls,
      savedApiCalls: Math.max(0, ctx.stats.naiveCalls - ctx.stats.actualCalls),
      reusedReadBlockIds: [...ctx.stats.reusedBlocks],
    },
  }
}
