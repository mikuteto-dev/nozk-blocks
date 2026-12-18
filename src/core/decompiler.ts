import * as acorn from 'acorn'
import {
  deepClone,
  evField,
  getChildStmtLists,
  nextBlockId,
  numLit,
  strLit,
  type BinaryOperator,
  type BlockProgram,
  type ElseIfBranch,
  type EventFieldKind,
  type EventHandlerHat,
  type ExprNode,
  type MathFnKind,
  type MenuButtonOverride,
  type RecordScope,
  type StmtNode,
} from './ir'
import { HOPPER_EVENTS, TRIGGERS, type HopperEventType, type TriggerType } from './nozkSpec'

export interface DecompileResult {
  ok: boolean
  program?: BlockProgram
  error?: string
  line?: number
}

interface KeyClassification {
  kind: 'scoped'
  scope: RecordScope
  name: string
}

interface DecompCtx {
  source: string
  evName: string | null
  cidAliases: Set<string>
  eventFieldAliases: Map<string, ExprNode>
  eventSubObjAliases: Map<string, string>
  keyAliases: Map<string, KeyClassification>
  forwardedExprs: Map<string, { expr: ExprNode; invalidateKey: string }>
  mutatedVars: Set<string>
  commentsByLine: Map<number, string[]>
  stampTotalVar?: { name: string; goal: number }
}

const FN_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])
const BIN_OPS = new Set<string>(['+', '-', '*', '/', '%', '===', '!==', '>=', '<=', '>', '<', '&&', '||', '??'])
const MATH_FNS = new Set<string>(['floor', 'ceil', 'round', 'min', 'max', 'abs'])
const EVENT_SUB_OBJS = new Set([
  'customer',
  'terminal',
  'shop',
  'item',
  'stock',
  'form',
  'fields',
  'menu',
  'button',
  'lot',
  'decree',
  'offer',
  'mandate',
  'charge',
  'caller',
  'origin',
  'args',
])

function shadowVarInCtx(ctx: DecompCtx, varName: string): DecompCtx {
  const cidAliases = new Set(ctx.cidAliases)
  cidAliases.delete(varName)
  const eventFieldAliases = new Map(ctx.eventFieldAliases)
  eventFieldAliases.delete(varName)
  const eventSubObjAliases = new Map(ctx.eventSubObjAliases)
  eventSubObjAliases.delete(varName)
  const keyAliases = new Map(ctx.keyAliases)
  keyAliases.delete(varName)
  const forwardedExprs = new Map(ctx.forwardedExprs)
  forwardedExprs.delete(varName)
  return {
    ...ctx,
    cidAliases,
    eventFieldAliases,
    eventSubObjAliases,
    keyAliases,
    forwardedExprs,
  }
}

function propName(member: any): string | null {
  if (!member || member.type !== 'MemberExpression') return null
  if (member.computed) {
    return member.property?.type === 'Literal' && typeof member.property.value === 'string'
      ? member.property.value
      : null
  }
  return member.property?.type === 'Identifier' ? member.property.name : null
}

function objKeyName(prop: any): string | null {
  if (prop?.type !== 'Property') return null
  if (!prop.computed && prop.key?.type === 'Identifier') return prop.key.name
  if (prop.key?.type === 'Literal' && (typeof prop.key.value === 'string' || typeof prop.key.value === 'number')) {
    return String(prop.key.value)
  }
  return null
}

function getEventSubObjKind(node: any, ctx: DecompCtx): string | null {
  if (!node) return null
  if (
    ctx.evName &&
    node.type === 'MemberExpression' &&
    node.object?.type === 'Identifier' &&
    node.object.name === ctx.evName
  ) {
    const p = propName(node)
    if (p && EVENT_SUB_OBJS.has(p)) return p
  }
  if (node.type === 'Identifier' && ctx.eventSubObjAliases.has(node.name)) {
    return ctx.eventSubObjAliases.get(node.name)!
  }
  return null
}

function isEventMember(node: any, ctx: DecompCtx, field: string): boolean {
  if (!node) return false
  if (
    ctx.evName &&
    node.type === 'MemberExpression' &&
    node.object?.type === 'Identifier' &&
    node.object.name === ctx.evName &&
    propName(node) === field
  ) {
    return true
  }
  if (node.type === 'Identifier' && ctx.eventFieldAliases.has(node.name)) {
    const mapped = ctx.eventFieldAliases.get(node.name)!
    if (mapped.kind === 'event_field') {
      if (field === 'id' && mapped.field === 'event_id') return true
      if (field === 'type' && mapped.field === 'event_type') return true
      return mapped.field === field
    }
  }
  return false
}

function isCustomerObj(node: any, ctx: DecompCtx): boolean {
  return getEventSubObjKind(node, ctx) === 'customer'
}

function isCustomerIdNode(node: any, ctx: DecompCtx): boolean {
  if (!node) return false
  if (node.type === 'Identifier' && ctx.cidAliases.has(node.name)) return true
  if (node.type === 'MemberExpression' && propName(node) === 'id' && isCustomerObj(node.object, ctx)) return true
  return false
}

function isEventIdNode(node: any, ctx: DecompCtx): boolean {
  return (
    isEventMember(node, ctx, 'id') ||
    (node?.type === 'Identifier' &&
      ctx.eventFieldAliases.get(node.name)?.kind === 'event_field' &&
      (ctx.eventFieldAliases.get(node.name) as any).field === 'event_id')
  )
}

function classifyChestKeyNode(node: any, ctx: DecompCtx): KeyClassification | null {
  if (!node) return null
  if (node.type === 'Identifier' && ctx.keyAliases.has(node.name)) {
    return ctx.keyAliases.get(node.name)!
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return { kind: 'scoped', scope: 'shop', name: node.value }
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return { kind: 'scoped', scope: 'shop', name: node.quasis[0].value.cooked ?? node.quasis[0].value.raw }
  }
  if (
    node.type === 'BinaryExpression' &&
    node.operator === '+' &&
    node.left?.type === 'Literal' &&
    typeof node.left.value === 'string' &&
    node.left.value.endsWith(':') &&
    node.left.value.length >= 2 &&
    isCustomerIdNode(node.right, ctx)
  ) {
    return { kind: 'scoped', scope: 'customer', name: node.left.value.slice(0, -1) }
  }
  if (
    node.type === 'TemplateLiteral' &&
    node.expressions.length === 1 &&
    node.quasis.length === 2 &&
    (node.quasis[1].value.cooked ?? '') === '' &&
    (node.quasis[0].value.cooked ?? '').endsWith(':') &&
    (node.quasis[0].value.cooked ?? '').length >= 2 &&
    isCustomerIdNode(node.expressions[0], ctx)
  ) {
    const prefix = (node.quasis[0].value.cooked ?? '').slice(0, -1)
    return { kind: 'scoped', scope: 'customer', name: prefix }
  }
  return null
}

function matchNozkCall(node: any): { svc: string; method: string; args: any[] } | null {
  const call = node?.type === 'AwaitExpression' ? node.argument : node
  if (!call || call.type !== 'CallExpression') return null
  const callee = call.callee
  if (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'MemberExpression' &&
    callee.object.object?.type === 'Identifier' &&
    callee.object.object.name === 'nozk'
  ) {
    const svc = propName(callee.object)
    const method = propName(callee)
    if (svc && method) return { svc, method, args: call.arguments }
  }
  return null
}

function isJstHourNode(node: any, ctx: DecompCtx): boolean {
  if (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'Number' &&
    node.arguments.length === 1
  ) {
    const arg = node.arguments[0]
    if (
      arg?.type === 'CallExpression' &&
      arg.callee?.type === 'MemberExpression' &&
      propName(arg.callee) === 'slice' &&
      isEventMember(arg.callee.object, ctx, 'created') &&
      arg.arguments.length === 2 &&
      arg.arguments[0]?.value === 11 &&
      arg.arguments[1]?.value === 13
    ) {
      return true
    }
  }
  return false
}

function isTodayDateNode(node: any, ctx: DecompCtx): boolean {
  return (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'MemberExpression' &&
    propName(node.callee) === 'slice' &&
    isEventMember(node.callee.object, ctx, 'created') &&
    node.arguments.length === 2 &&
    node.arguments[0]?.value === 0 &&
    node.arguments[1]?.value === 10
  )
}

function unwrapStringCallNode(node: any, ctx: DecompCtx): ExprNode {
  if (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'String' &&
    node.arguments.length === 1
  ) {
    return liftExpr(node.arguments[0], ctx)
  }
  return liftExpr(node, ctx)
}

function flattenPlusParts(node: any, ctx: DecompCtx): ExprNode[] {
  if (node?.type === 'TemplateLiteral') {
    const parts: ExprNode[] = []
    for (let i = 0; i < node.quasis.length; i++) {
      const s = node.quasis[i].value.cooked ?? node.quasis[i].value.raw
      if (s.length > 0) parts.push(strLit(s))
      if (i < node.expressions.length) {
        parts.push(liftExpr(node.expressions[i], ctx))
      }
    }
    return parts.length > 0 ? parts : [strLit('')]
  }
  if (node?.type === 'BinaryExpression' && node.operator === '+') {
    const leftParts = flattenPlusParts(node.left, ctx)
    const rightIsStr =
      (node.right?.type === 'Literal' && typeof node.right.value === 'string') ||
      node.right?.type === 'TemplateLiteral'
    const rightParts = rightIsStr ? flattenPlusParts(node.right, ctx) : [unwrapStringCallNode(node.right, ctx)]
    const combined = [...leftParts, ...rightParts]
    if (combined.some((p) => p.kind === 'str_lit')) return combined
    return [
      {
        kind: 'binary',
        op: '+',
        left: liftExpr(node.left, ctx),
        right: liftExpr(node.right, ctx),
      },
    ]
  }
  return [unwrapStringCallNode(node, ctx)]
}

const DIRECT_EVENT_FIELDS: Record<string, EventFieldKind> = {
  amount: 'amount',
  net: 'net',
  fee: 'fee',
  tax: 'tax',
  currency: 'currency',
  id: 'event_id',
  type: 'event_type',
  created: 'created',
  quantity: 'quantity',
  unit_price: 'unit_price',
  payout: 'offer_payout',
  charged_total: 'charged_total',
  remaining: 'mandate_remaining',
  reason: 'mandate_reason',
  fn: 'called_fn',
  args: 'called_args',
}

const SUB_OBJ_EVENT_FIELDS: Record<string, Record<string, EventFieldKind>> = {
  customer: { id: 'customer_id', name: 'customer_name' },
  terminal: { id: 'terminal_id', name: 'terminal_name' },
  shop: { id: 'shop_id', world: 'shop_world', x: 'shop_x', y: 'shop_y', z: 'shop_z', country: 'shop_country' },
  item: { id: 'item_id', name: 'item_name', count: 'item_count', renamed: 'item_renamed', enchants: 'item_enchants' },
  stock: { remaining: 'stock_remaining', capacity: 'stock_capacity' },
  form: { id: 'form_id', name: 'form_name' },
  menu: { id: 'menu_id', name: 'menu_name' },
  button: { key: 'button_key', slot: 'button_slot' },
  lot: { id: 'lot_id', buyout: 'lot_buyout', start: 'lot_start', ends_at: 'lot_ends_at', country: 'lot_country' },
  decree: {
    id: 'decree_id',
    title: 'decree_title',
    item: 'decree_item',
    quantity: 'decree_quantity',
    reward: 'decree_reward',
    deadline: 'decree_deadline',
    cap: 'decree_cap',
    source: 'decree_source',
  },
  caller: { id: 'caller_id', name: 'caller_name' },
  origin: { type: 'origin_type', by_customer: 'origin_by_customer' },
  offer: { id: 'offer_id', name: 'offer_name' },
  mandate: {
    id: 'mandate_id',
    name: 'mandate_name',
    amount: 'mandate_amount',
    every: 'mandate_every',
    total: 'mandate_total',
    next: 'mandate_next',
  },
  charge: { amount: 'charge_amount', shortfall: 'charge_shortfall', skipped: 'charge_skipped' },
}

function matchSortComparatorOrder(fnNode: any): 'asc' | 'desc' | null {
  if (!fnNode || (fnNode.type !== 'ArrowFunctionExpression' && fnNode.type !== 'FunctionExpression')) return null
  if (fnNode.params.length !== 2 || fnNode.params[0]?.type !== 'Identifier' || fnNode.params[1]?.type !== 'Identifier') {
    return null
  }
  const aName = fnNode.params[0].name
  const bName = fnNode.params[1].name
  let expr = fnNode.body
  if (expr?.type === 'BlockStatement') {
    if (expr.body.length !== 1 || expr.body[0]?.type !== 'ReturnStatement') return null
    expr = expr.body[0].argument
  }
  if (expr?.type !== 'BinaryExpression' || expr.operator !== '-') return null
  if (expr.left?.type === 'Identifier' && expr.right?.type === 'Identifier') {
    if (expr.left.name === aName && expr.right.name === bName) return 'asc'
    if (expr.left.name === bName && expr.right.name === aName) return 'desc'
  }
  return null
}

function extractSingleParamArrowExpr(fnNode: any): { param: string; bodyExpr: any } | null {
  if (!fnNode || (fnNode.type !== 'ArrowFunctionExpression' && fnNode.type !== 'FunctionExpression')) return null
  if (fnNode.params.length !== 1 || fnNode.params[0]?.type !== 'Identifier') return null
  const param = fnNode.params[0].name
  if (fnNode.body?.type === 'BlockStatement') {
    if (fnNode.body.body.length !== 1 || fnNode.body.body[0]?.type !== 'ReturnStatement' || !fnNode.body.body[0].argument) {
      return null
    }
    return { param, bodyExpr: fnNode.body.body[0].argument }
  }
  return { param, bodyExpr: fnNode.body }
}

function liftMarketCall(callHit: { svc: string; method: string; args: any[] }, ctx: DecompCtx): ExprNode | null {
  if (callHit.svc !== 'market') return null
  if (callHit.method === 'get' && callHit.args.length === 1 && callHit.args[0]?.type !== 'SpreadElement') {
    return { kind: 'market_call', method: 'get', item: liftExpr(callHit.args[0], ctx) }
  }
  if (callHit.method === 'auction' && callHit.args.length === 1 && callHit.args[0]?.type !== 'SpreadElement') {
    return { kind: 'market_call', method: 'auction', lotId: liftExpr(callHit.args[0], ctx) }
  }
  if (callHit.method === 'decrees' && callHit.args.length === 0) {
    return { kind: 'market_call', method: 'decrees' }
  }
  if (callHit.method === 'auctions' && callHit.args.length <= 1) {
    if (callHit.args.length === 0) return { kind: 'market_call', method: 'auctions' }
    const obj = callHit.args[0]
    if (obj?.type !== 'ObjectExpression') return null
    let item: ExprNode | undefined
    let limit: ExprNode | undefined
    for (const p of obj.properties) {
      const k = objKeyName(p)
      if (k === 'item') item = liftExpr(p.value, ctx)
      else if (k === 'limit') limit = liftExpr(p.value, ctx)
      else return null
    }
    return { kind: 'market_call', method: 'auctions', ...(item ? { item } : {}), ...(limit ? { limit } : {}) }
  }
  if (callHit.method === 'auctionHistory' && callHit.args.length === 1 && callHit.args[0]?.type === 'ObjectExpression') {
    let item: ExprNode | undefined
    let days: ExprNode | undefined
    let limit: ExprNode | undefined
    for (const p of callHit.args[0].properties) {
      const k = objKeyName(p)
      if (k === 'item') item = liftExpr(p.value, ctx)
      else if (k === 'days') days = liftExpr(p.value, ctx)
      else if (k === 'limit') limit = liftExpr(p.value, ctx)
      else return null
    }
    if (!item) return null
    return {
      kind: 'market_call',
      method: 'auctionHistory',
      item,
      ...(days ? { days } : {}),
      ...(limit ? { limit } : {}),
    }
  }
  return null
}

function liftExpr(node: any, ctx: DecompCtx): ExprNode {
  if (!node) return { kind: 'null_lit' }

  // Unwrap Number((await nozk.chest.get(...)) ?? 0) wrapper emitted by compiler
  if (
    node.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'Number' &&
    node.arguments.length === 1
  ) {
    if (isJstHourNode(node, ctx)) return evField('jst_hour')
    const inner = node.arguments[0]
    if (
      inner?.type === 'LogicalExpression' &&
      inner.operator === '??' &&
      inner.right?.type === 'Literal' &&
      inner.right.value === 0
    ) {
      const liftedInner = liftExpr(inner.left, ctx)
      if (liftedInner.kind === 'record_get' || liftedInner.kind === 'attr_get' || liftedInner.kind === 'chest_raw_get') {
        return liftedInner
      }
    }
  }

  // Number.isInteger(val)
  if (
    node.type === 'CallExpression' &&
    node.arguments.length === 1 &&
    node.arguments[0] &&
    node.arguments[0].type !== 'SpreadElement' &&
    node.callee?.type === 'MemberExpression' &&
    node.callee.object?.type === 'Identifier' &&
    node.callee.object.name === 'Number' &&
    propName(node.callee) === 'isInteger'
  ) {
    return { kind: 'is_integer', value: liftExpr(node.arguments[0], ctx) }
  }

  // parseInt(str, radix?) / Number.parseInt(str, radix?)
  if (
    node.type === 'CallExpression' &&
    (node.arguments.length === 1 || node.arguments.length === 2) &&
    node.arguments[0] &&
    node.arguments[0].type !== 'SpreadElement' &&
    ((node.callee?.type === 'Identifier' && node.callee.name === 'parseInt') ||
      (node.callee?.type === 'MemberExpression' &&
        node.callee.object?.type === 'Identifier' &&
        node.callee.object.name === 'Number' &&
        propName(node.callee) === 'parseInt'))
  ) {
    const rArg = node.arguments[1]
    if (!rArg) {
      return { kind: 'parse_int', text: liftExpr(node.arguments[0], ctx) }
    }
    if (rArg.type === 'Literal' && typeof rArg.value === 'number' && Number.isInteger(rArg.value) && rArg.value >= 2 && rArg.value <= 36) {
      return { kind: 'parse_int', text: liftExpr(node.arguments[0], ctx), radix: rArg.value }
    }
  }

  if (isTodayDateNode(node, ctx)) return evField('today_date')
  if (isJstHourNode(node, ctx)) return evField('jst_hour')

  if (node.type === 'Literal') {
    if (typeof node.value === 'number') return numLit(node.value)
    if (typeof node.value === 'string') return strLit(node.value)
    if (typeof node.value === 'boolean') return { kind: 'bool_lit', value: node.value }
    if (node.value === null) return { kind: 'null_lit' }
  }

  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    node.argument?.type === 'Literal' &&
    typeof node.argument.value === 'number'
  ) {
    return numLit(-node.argument.value)
  }

  // Stamp metric inside stamp_card
  if (ctx.stampTotalVar) {
    const { name: sVar, goal } = ctx.stampTotalVar
    if (
      node.type === 'BinaryExpression' &&
      node.operator === '%' &&
      node.left?.type === 'Identifier' &&
      node.left.name === sVar &&
      node.right?.type === 'Literal' &&
      node.right.value === goal
    ) {
      return { kind: 'stamp_metric', metric: 'current' }
    }
    if (
      node.type === 'BinaryExpression' &&
      node.operator === '-' &&
      node.left?.type === 'Literal' &&
      node.left.value === goal &&
      node.right?.type === 'BinaryExpression' &&
      node.right.operator === '%' &&
      node.right.left?.type === 'Identifier' &&
      node.right.left.name === sVar &&
      node.right.right?.type === 'Literal' &&
      node.right.right.value === goal
    ) {
      return { kind: 'stamp_metric', metric: 'remaining' }
    }
  }

  if (node.type === 'Identifier') {
    if (node.name === 'undefined') return { kind: 'raw_js_expr', code: 'undefined' }
    if (ctx.cidAliases.has(node.name)) return evField('customer_id')
    if (ctx.eventFieldAliases.has(node.name)) return deepClone(ctx.eventFieldAliases.get(node.name)!)
    if (ctx.forwardedExprs.has(node.name)) return deepClone(ctx.forwardedExprs.get(node.name)!.expr)
    return { kind: 'var_ref', name: node.name }
  }

  if (
    node.type === 'ArrayExpression' &&
    Array.isArray(node.elements) &&
    node.elements.every((el: any) => el && el.type !== 'SpreadElement')
  ) {
    return { kind: 'list_lit', items: node.elements.map((el: any) => liftExpr(el, ctx)) }
  }

  if (
    node.type === 'ObjectExpression' &&
    Array.isArray(node.properties) &&
    node.properties.every((p: any) => p?.type === 'Property' && p.kind === 'init' && !p.method && objKeyName(p) !== null)
  ) {
    return {
      kind: 'obj_lit',
      entries: node.properties.map((p: any) => ({ key: objKeyName(p)!, value: liftExpr(p.value, ctx) })),
    }
  }

  // Event & general member access
  if (node.type === 'MemberExpression') {
    const prop = propName(node)
    if (ctx.evName && node.object?.type === 'Identifier' && node.object.name === ctx.evName && prop) {
      const direct = DIRECT_EVENT_FIELDS[prop]
      if (direct) return evField(direct)
    }
    const subKind = getEventSubObjKind(node.object, ctx)
    if (subKind && prop) {
      if (subKind === 'fields') {
        return { kind: 'form_field', key: prop }
      }
      if (subKind === 'args') {
        return { kind: 'arg_field', key: prop }
      }
      const mapped = SUB_OBJ_EVENT_FIELDS[subKind]?.[prop]
      if (mapped) return evField(mapped)
    }
    // event.fields.<key>.id / event.fields.<key>.name
    if ((prop === 'id' || prop === 'name') && node.object?.type === 'MemberExpression') {
      const parentSub = getEventSubObjKind(node.object.object, ctx)
      const fieldKey = propName(node.object)
      if (parentSub === 'fields' && fieldKey) {
        return { kind: 'form_field', key: fieldKey, subfield: prop }
      }
    }

    if (isUserVarIdent(node.object, ctx)) {
      if (!node.computed && prop === 'length') {
        return { kind: 'list_length', name: node.object.name }
      }
      if (node.computed && !(node.property?.type === 'Literal' && typeof node.property.value === 'string')) {
        return { kind: 'list_get', name: node.object.name, index: liftOneBasedIndex(node.property, ctx) }
      }
    }

    if (prop !== null && !(node.object?.type === 'Identifier' && BUILTIN_OBJS.has(node.object.name))) {
      return { kind: 'prop_get', target: liftExpr(node.object, ctx), prop }
    }
  }

  // (await nozk.chest.get(k)) ?? fallback
  if (node.type === 'LogicalExpression' && node.operator === '??') {
    const leftHit = matchNozkCall(node.left)
    if (leftHit?.svc === 'chest' && leftHit.method === 'get' && leftHit.args.length >= 1) {
      const kc = classifyChestKeyNode(leftHit.args[0], ctx)
      const fb = liftExpr(node.right, ctx)
      if (kc) return { kind: 'record_get', scope: kc.scope, name: kc.name, fallback: fb }
      return { kind: 'chest_raw_get', key: liftExpr(leftHit.args[0], ctx), fallback: fb }
    }
    if (leftHit?.svc === 'attrs' && leftHit.method === 'get' && leftHit.args.length >= 2 && leftHit.args[1]?.type === 'Literal') {
      const isDefaultCust = isCustomerIdNode(leftHit.args[0], ctx)
      return {
        kind: 'attr_get',
        attr: String(leftHit.args[1].value),
        fallback: liftExpr(node.right, ctx),
        ...(isDefaultCust ? {} : { customCustomer: liftExpr(leftHit.args[0], ctx) }),
      }
    }
    if (node.left?.type === 'Identifier' && ctx.forwardedExprs.has(node.left.name)) {
      const fwd = deepClone(ctx.forwardedExprs.get(node.left.name)!.expr)
      if (fwd.kind === 'record_get' || fwd.kind === 'attr_get') {
        fwd.fallback = liftExpr(node.right, ctx)
        return fwd
      }
    }
  }

  // Direct await nozk.chest.get / attrs.get / market.*
  const callHit = matchNozkCall(node)
  if (callHit) {
    if (callHit.svc === 'chest' && callHit.method === 'get' && callHit.args.length >= 1) {
      const kc = classifyChestKeyNode(callHit.args[0], ctx)
      if (kc) return { kind: 'record_get', scope: kc.scope, name: kc.name }
      return { kind: 'chest_raw_get', key: liftExpr(callHit.args[0], ctx) }
    }
    if (callHit.svc === 'attrs' && callHit.method === 'get' && callHit.args.length >= 2 && callHit.args[1]?.type === 'Literal') {
      const isDefaultCust = isCustomerIdNode(callHit.args[0], ctx)
      return {
        kind: 'attr_get',
        attr: String(callHit.args[1].value),
        ...(isDefaultCust ? {} : { customCustomer: liftExpr(callHit.args[0], ctx) }),
      }
    }
    const mkt = liftMarketCall(callHit, ctx)
    if (mkt) return mkt
  }

  // Friendly condition: x % d === 0 -> is_multiple
  if (
    node.type === 'BinaryExpression' &&
    node.operator === '===' &&
    node.right?.type === 'Literal' &&
    node.right.value === 0 &&
    node.left?.type === 'BinaryExpression' &&
    node.left.operator === '%'
  ) {
    return {
      kind: 'is_multiple',
      value: liftExpr(node.left.left, ctx),
      divisor: liftExpr(node.left.right, ctx),
    }
  }

  // Friendly condition: x === null / x !== null -> is_null
  if (
    node.type === 'BinaryExpression' &&
    (node.operator === '===' || node.operator === '!==') &&
    node.right?.type === 'Literal' &&
    node.right.value === null
  ) {
    return {
      kind: 'is_null',
      value: liftExpr(node.left, ctx),
      negated: node.operator === '!==',
    }
  }

  // Friendly condition: v >= min && v <= max -> in_range
  if (
    node.type === 'LogicalExpression' &&
    node.operator === '&&' &&
    node.left?.type === 'BinaryExpression' &&
    node.left.operator === '>=' &&
    node.right?.type === 'BinaryExpression' &&
    node.right.operator === '<=' &&
    ctx.source.slice(node.left.left.start, node.left.left.end) === ctx.source.slice(node.right.left.start, node.right.left.end)
  ) {
    return {
      kind: 'in_range',
      value: liftExpr(node.left.left, ctx),
      min: liftExpr(node.left.right, ctx),
      max: liftExpr(node.right.right, ctx),
    }
  }

  if (node.type === 'TemplateLiteral') {
    const parts = flattenPlusParts(node, ctx)
    return parts.length === 1 && parts[0].kind === 'str_lit' ? parts[0] : { kind: 'text_join', parts }
  }

  // list.indexOf(item) + 1 -> list_index_of (1-based)
  if (
    node.type === 'BinaryExpression' &&
    node.operator === '+' &&
    node.right?.type === 'Literal' &&
    node.right.value === 1 &&
    isUserMethodCall(node.left, 'indexOf', 1, ctx)
  ) {
    return {
      kind: 'list_index_of',
      name: node.left.callee.object.name,
      item: liftExpr(node.left.arguments[0], ctx),
    }
  }

  if ((node.type === 'BinaryExpression' || node.type === 'LogicalExpression') && BIN_OPS.has(node.operator)) {
    if (node.operator === '+') {
      const parts = flattenPlusParts(node, ctx)
      if (parts.length >= 2 && parts.some((p) => p.kind === 'str_lit')) {
        return { kind: 'text_join', parts }
      }
    }
    const op: BinaryOperator =
      node.operator === '==' ? '===' : node.operator === '!=' ? '!==' : (node.operator as BinaryOperator)
    return {
      kind: 'binary',
      op,
      left: liftExpr(node.left, ctx),
      right: liftExpr(node.right, ctx),
    }
  }

  if (node.type === 'UnaryExpression' && (node.operator === '!' || node.operator === '-')) {
    return {
      kind: 'unary',
      op: node.operator,
      arg: liftExpr(node.argument, ctx),
    }
  }

  // list.includes(item) -> list_contains (bare user list var)
  if (isUserMethodCall(node, 'includes', 1, ctx)) {
    return {
      kind: 'list_contains',
      name: node.callee.object.name,
      item: liftExpr(node.arguments[0], ctx),
    }
  }

  // General method calls: filter / map / sort / includes / slice / split / Math.<fn>
  if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression') {
    const m = propName(node.callee)
    if (node.callee.object?.type === 'Identifier' && node.callee.object.name === 'Math') {
      if (m && MATH_FNS.has(m)) {
        return {
          kind: 'math_fn',
          fn: m as MathFnKind,
          args: node.arguments.map((a: any) => liftExpr(a, ctx)),
        }
      }
    } else if (!(node.callee.object?.type === 'Identifier' && BUILTIN_OBJS.has(node.callee.object.name))) {
      const args = node.arguments ?? []
      const noSpread = args.every((a: any) => a && a.type !== 'SpreadElement')
      if (noSpread) {
        if (m === 'filter' && args.length === 1) {
          const arrow = extractSingleParamArrowExpr(args[0])
          if (arrow) {
            const subCtx = shadowVarInCtx(ctx, arrow.param)
            return {
              kind: 'list_filter',
              list: liftExpr(node.callee.object, ctx),
              itemVar: arrow.param,
              cond: liftExpr(arrow.bodyExpr, subCtx),
            }
          }
        }
        if (m === 'map' && args.length === 1) {
          const arrow = extractSingleParamArrowExpr(args[0])
          if (arrow) {
            const subCtx = shadowVarInCtx(ctx, arrow.param)
            return {
              kind: 'list_map',
              list: liftExpr(node.callee.object, ctx),
              itemVar: arrow.param,
              expr: liftExpr(arrow.bodyExpr, subCtx),
            }
          }
        }
        if (m === 'sort' && args.length <= 1) {
          if (args.length === 0) {
            return { kind: 'list_sort', list: liftExpr(node.callee.object, ctx), order: 'lex' }
          }
          const ord = matchSortComparatorOrder(args[0])
          if (ord) {
            return { kind: 'list_sort', list: liftExpr(node.callee.object, ctx), order: ord }
          }
        }
        if (m === 'includes' && args.length === 1) {
          return {
            kind: 'seq_includes',
            target: liftExpr(node.callee.object, ctx),
            item: liftExpr(args[0], ctx),
          }
        }
        if (m === 'slice' && (args.length === 1 || args.length === 2)) {
          return {
            kind: 'str_slice',
            target: liftExpr(node.callee.object, ctx),
            start: liftExpr(args[0], ctx),
            ...(args[1] ? { end: liftExpr(args[1], ctx) } : {}),
          }
        }
        if (m === 'split' && args.length === 1) {
          return {
            kind: 'str_split',
            target: liftExpr(node.callee.object, ctx),
            sep: liftExpr(args[0], ctx),
          }
        }
      }
    }
  }

  return { kind: 'raw_js_expr', code: ctx.source.slice(node.start, node.end) }
}

const BUILTIN_OBJS = new Set([
  'nozk',
  'Math',
  'console',
  'JSON',
  'Object',
  'Number',
  'String',
  'Boolean',
  'Array',
  'Date',
  'Promise',
  'Error',
])

function isUserVarIdent(node: any, ctx: DecompCtx): node is { type: 'Identifier'; name: string } {
  return (
    node?.type === 'Identifier' &&
    node.name !== ctx.evName &&
    !BUILTIN_OBJS.has(node.name) &&
    !ctx.cidAliases.has(node.name) &&
    !ctx.eventFieldAliases.has(node.name) &&
    !ctx.eventSubObjAliases.has(node.name) &&
    !ctx.forwardedExprs.has(node.name)
  )
}

function isUserMethodCall(node: any, method: string, arity: number, ctx: DecompCtx): boolean {
  return (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'MemberExpression' &&
    isUserVarIdent(node.callee.object, ctx) &&
    propName(node.callee) === method &&
    Array.isArray(node.arguments) &&
    node.arguments.length === arity &&
    node.arguments.every((a: any) => a && a.type !== 'SpreadElement')
  )
}

/** JS の 0 始まり添字を Scratch の 1 始まりに戻す */
function liftOneBasedIndex(node: any, ctx: DecompCtx): ExprNode {
  if (node?.type === 'Literal' && typeof node.value === 'number' && Number.isInteger(node.value) && node.value >= 0) {
    return numLit(node.value + 1)
  }
  if (
    node?.type === 'BinaryExpression' &&
    node.operator === '-' &&
    node.right?.type === 'Literal' &&
    node.right.value === 1
  ) {
    return liftExpr(node.left, ctx)
  }
  return { kind: 'binary', op: '+', left: liftExpr(node, ctx), right: numLit(1) }
}

function extractIdempKeySuffix(keyNode: any, ctx: DecompCtx): { ok: true; keySuffix?: string } | null {
  if (!keyNode) return null
  if (isEventIdNode(keyNode, ctx)) return { ok: true }
  if (
    keyNode.type === 'BinaryExpression' &&
    keyNode.operator === '+' &&
    isEventIdNode(keyNode.left, ctx) &&
    keyNode.right?.type === 'Literal' &&
    typeof keyNode.right.value === 'string' &&
    keyNode.right.value.startsWith(':')
  ) {
    const rawSuf = keyNode.right.value.slice(1)
    return { ok: true, keySuffix: /^\d+$/.test(rawSuf) ? undefined : rawSuf }
  }
  if (
    keyNode.type === 'TemplateLiteral' &&
    keyNode.expressions.length === 1 &&
    keyNode.quasis.length === 2 &&
    (keyNode.quasis[0].value.cooked ?? '') === '' &&
    (keyNode.quasis[1].value.cooked ?? '').startsWith(':') &&
    isEventIdNode(keyNode.expressions[0], ctx)
  ) {
    const rawSuf = (keyNode.quasis[1].value.cooked ?? '').slice(1)
    return { ok: true, keySuffix: /^\d+$/.test(rawSuf) ? undefined : rawSuf }
  }
  return null
}

function extractPayoutProps(objNode: any, ctx: DecompCtx): {
  toDefault: boolean
  customTo?: ExprNode
  amountNode: any
  keySuffix?: string
  memo?: string
} | null {
  if (!objNode || objNode.type !== 'ObjectExpression') return null
  let toNode: any = null
  let amountNode: any = null
  let keyNode: any = null
  let memoNode: any = null
  for (const p of objNode.properties) {
    const k = objKeyName(p)
    if (k === null) return null
    if (k === 'to') toNode = p.value
    else if (k === 'amount') amountNode = p.value
    else if (k === 'key') keyNode = p.value
    else if (k === 'memo') memoNode = p.value
    else return null
  }
  if (!toNode || !amountNode || !keyNode) return null

  const toDefault = isCustomerIdNode(toNode, ctx)
  const keyInfo = extractIdempKeySuffix(keyNode, ctx)
  if (!keyInfo) return null

  let memo: string | undefined
  if (memoNode) {
    if (memoNode.type === 'Literal' && typeof memoNode.value === 'string') memo = memoNode.value
    else return null
  }

  return {
    toDefault,
    ...(toDefault ? {} : { customTo: liftExpr(toNode, ctx) }),
    amountNode,
    ...(keyInfo.keySuffix ? { keySuffix: keyInfo.keySuffix } : {}),
    ...(memo ? { memo } : {}),
  }
}

function matchOfferCreateNode(
  nz: { svc: string; method: string; args: any[] },
  bindVar: string | undefined,
  ctx: DecompCtx,
  comment?: string,
): StmtNode | null {
  if (nz.svc !== 'offers' || nz.method !== 'create' || nz.args.length !== 1 || nz.args[0]?.type !== 'ObjectExpression') {
    return null
  }
  let toNode: any = null
  let nameNode: any = null
  let payoutNode: any = null
  let mandateNode: any = null
  let expiresNode: any = null
  let keyNode: any = null
  for (const p of nz.args[0].properties) {
    const k = objKeyName(p)
    if (k === 'to') toNode = p.value
    else if (k === 'name') nameNode = p.value
    else if (k === 'payout') payoutNode = p.value
    else if (k === 'mandate') mandateNode = p.value
    else if (k === 'expiresInHours') expiresNode = p.value
    else if (k === 'key') keyNode = p.value
    else return null
  }
  if (!toNode || !nameNode || !mandateNode || mandateNode.type !== 'ObjectExpression' || !keyNode) return null
  const keyInfo = extractIdempKeySuffix(keyNode, ctx)
  if (!keyInfo) return null

  let amountNode: any = null
  let everyVal: 'day' | 'week' | 'month' | null = null
  let totalNode: any = null
  let cancelableVal: boolean | null = null
  let startNode: any = null
  for (const mp of mandateNode.properties) {
    const mk = objKeyName(mp)
    if (mk === 'amount') amountNode = mp.value
    else if (mk === 'every' && mp.value?.type === 'Literal' && ['day', 'week', 'month'].includes(mp.value.value)) {
      everyVal = mp.value.value
    } else if (mk === 'total') totalNode = mp.value
    else if (mk === 'cancelable' && mp.value?.type === 'Literal' && typeof mp.value.value === 'boolean') {
      cancelableVal = mp.value.value
    } else if (mk === 'start') startNode = mp.value
    else return null
  }
  if (!amountNode || !everyVal || !totalNode || cancelableVal === null) return null
  const toDefault = isCustomerIdNode(toNode, ctx)

  return {
    id: nextBlockId(),
    kind: 'offer_create',
    name: liftExpr(nameNode, ctx),
    cancelable: cancelableVal,
    ...(payoutNode ? { payout: liftExpr(payoutNode, ctx) } : {}),
    amount: liftExpr(amountNode, ctx),
    every: everyVal,
    total: liftExpr(totalNode, ctx),
    ...(startNode ? { start: liftExpr(startNode, ctx) } : {}),
    ...(expiresNode ? { expiresInHours: liftExpr(expiresNode, ctx) } : {}),
    ...(toDefault ? {} : { customTo: liftExpr(toNode, ctx) }),
    ...(keyInfo.keySuffix ? { keySuffix: keyInfo.keySuffix } : {}),
    ...(bindVar ? { bindVar } : {}),
    ...(comment ? { comment } : {}),
  }
}

function matchMenuOpenNode(
  nz: { svc: string; method: string; args: any[] },
  skipOnNotNow: boolean,
  bindVar: string | undefined,
  ctx: DecompCtx,
  comment?: string,
): StmtNode | null {
  if (nz.svc !== 'menus' || nz.method !== 'open' || nz.args.length !== 1 || nz.args[0]?.type !== 'ObjectExpression') {
    return null
  }
  let toNode: any = null
  let menuId: string | null = null
  let valuesNode: any = null
  let buttonsNode: any = null
  for (const p of nz.args[0].properties) {
    const k = objKeyName(p)
    if (k === 'to') toNode = p.value
    else if (k === 'menu' && p.value?.type === 'Literal' && typeof p.value.value === 'string') menuId = p.value.value
    else if (k === 'values') valuesNode = p.value
    else if (k === 'buttons') buttonsNode = p.value
    else return null
  }
  if (!toNode || menuId === null) return null

  const values: Array<{ key: string; value: ExprNode }> = []
  if (valuesNode) {
    if (valuesNode.type !== 'ObjectExpression') return null
    for (const vp of valuesNode.properties) {
      const vk = objKeyName(vp)
      if (!vk) return null
      values.push({ key: vk, value: liftExpr(vp.value, ctx) })
    }
  }

  const buttons: MenuButtonOverride[] = []
  if (buttonsNode) {
    if (buttonsNode.type !== 'ObjectExpression') return null
    for (const bp of buttonsNode.properties) {
      const bk = objKeyName(bp)
      if (!bk || bp.value?.type !== 'ObjectExpression') return null
      const entry: MenuButtonOverride = { key: bk }
      for (const opt of bp.value.properties) {
        const ok = objKeyName(opt)
        if (ok === 'icon' && opt.value?.type === 'Literal' && typeof opt.value.value === 'string') {
          entry.icon = opt.value.value
        } else if (ok === 'amount') {
          entry.amount = liftExpr(opt.value, ctx)
        } else if (ok === 'hidden') {
          entry.hidden = liftExpr(opt.value, ctx)
        } else return null
      }
      buttons.push(entry)
    }
  }

  const toDefault = isCustomerIdNode(toNode, ctx)
  return {
    id: nextBlockId(),
    kind: 'menu_open',
    menu: menuId,
    ...(toDefault ? {} : { customTo: liftExpr(toNode, ctx) }),
    values,
    buttons,
    skipOnNotNow,
    ...(bindVar ? { bindVar } : {}),
    ...(comment ? { comment } : {}),
  }
}

function matchAllayCallNode(
  nz: { svc: string; method: string; args: any[] },
  skipOnFail: boolean,
  bindVar: string | undefined,
  ctx: DecompCtx,
  comment?: string,
): StmtNode | null {
  if (nz.svc !== 'allay' || nz.method !== 'call' || nz.args.length !== 1 || nz.args[0]?.type !== 'ObjectExpression') {
    return null
  }
  let fnNode: any = null
  let argsNode: any = null
  let custNode: any = null
  let keyNode: any = null
  for (const p of nz.args[0].properties) {
    const k = objKeyName(p)
    if (k === 'fn') fnNode = p.value
    else if (k === 'args') argsNode = p.value
    else if (k === 'customer') custNode = p.value
    else if (k === 'key') keyNode = p.value
    else return null
  }
  if (!fnNode || !keyNode) return null
  const keyInfo = extractIdempKeySuffix(keyNode, ctx)
  if (!keyInfo) return null

  const argsEntries: Array<{ key: string; value: ExprNode }> = []
  if (argsNode) {
    if (argsNode.type !== 'ObjectExpression') return null
    for (const ap of argsNode.properties) {
      const ak = objKeyName(ap)
      if (!ak) return null
      argsEntries.push({ key: ak, value: liftExpr(ap.value, ctx) })
    }
  }

  let passCustomer = false
  let customCustomer: ExprNode | undefined
  if (custNode && !(custNode.type === 'Literal' && custNode.value === null)) {
    passCustomer = true
    if (!isCustomerIdNode(custNode, ctx)) {
      customCustomer = liftExpr(custNode, ctx)
    }
  }

  return {
    id: nextBlockId(),
    kind: 'allay_call',
    fn: liftExpr(fnNode, ctx),
    argsEntries,
    passCustomer,
    ...(customCustomer ? { customCustomer } : {}),
    ...(keyInfo.keySuffix ? { keySuffix: keyInfo.keySuffix } : {}),
    skipOnFail,
    ...(bindVar ? { bindVar } : {}),
    ...(comment ? { comment } : {}),
  }
}

function isAllaySafeCatch(catchStmts: any[], errVar: string): boolean {
  if (catchStmts.length < 1 || catchStmts.length > 2) return false
  const first = catchStmts[0]
  if (first?.type !== 'IfStatement') return false
  const cons = first.consequent?.type === 'BlockStatement' ? first.consequent.body[0] : first.consequent
  if (cons?.type !== 'ThrowStatement' || cons.argument?.type !== 'Identifier' || cons.argument.name !== errVar) {
    return false
  }
  return true
}

function matchPercentFormula(
  expr: any,
  ctx: DecompCtx,
): { base: 'amount' | 'net'; percent: number; maxG: number } | null {
  if (
    expr?.type !== 'CallExpression' ||
    expr.callee?.type !== 'MemberExpression' ||
    expr.callee.object?.name !== 'Math' ||
    propName(expr.callee) !== 'min' ||
    expr.arguments.length !== 2
  ) {
    return null
  }
  const [floorCall, capArg] = expr.arguments
  if (capArg?.type !== 'Literal' || typeof capArg.value !== 'number') return null
  if (
    floorCall?.type !== 'CallExpression' ||
    floorCall.callee?.type !== 'MemberExpression' ||
    floorCall.callee.object?.name !== 'Math' ||
    propName(floorCall.callee) !== 'floor' ||
    floorCall.arguments.length !== 1
  ) {
    return null
  }
  const inner = floorCall.arguments[0]
  if (inner?.type === 'BinaryExpression' && inner.operator === '*') {
    const isAmtL = isEventMember(inner.left, ctx, 'amount')
    const isNetL = isEventMember(inner.left, ctx, 'net')
    if ((isAmtL || isNetL) && inner.right?.type === 'Literal' && typeof inner.right.value === 'number') {
      return {
        base: isNetL ? 'net' : 'amount',
        percent: Math.round(inner.right.value * 10000) / 100,
        maxG: capArg.value,
      }
    }
  }
  if (
    inner?.type === 'BinaryExpression' &&
    inner.operator === '/' &&
    inner.right?.type === 'Literal' &&
    inner.right.value === 100 &&
    inner.left?.type === 'BinaryExpression' &&
    inner.left.operator === '*' &&
    inner.left.right?.type === 'Literal' &&
    typeof inner.left.right.value === 'number'
  ) {
    const isAmtL = isEventMember(inner.left.left, ctx, 'amount')
    const isNetL = isEventMember(inner.left.left, ctx, 'net')
    if (isAmtL || isNetL) {
      return {
        base: isNetL ? 'net' : 'amount',
        percent: inner.left.right.value,
        maxG: capArg.value,
      }
    }
  }
  return null
}

function invalidateForwardedFromLiftedStmts(ctx: DecompCtx, lifted: StmtNode[]): void {
  const walk = (list: StmtNode[]) => {
    for (const s of list) {
      if (s.kind === 'record_incr' || s.kind === 'record_set' || s.kind === 'record_delete') {
        invalidateForwardedByKey(ctx, `${s.scope === 'customer' ? 'cust' : 'shop'}:${s.name}`)
      } else if (s.kind === 'stamp_card' || s.kind === 'first_visit') {
        invalidateForwardedByKey(ctx, `cust:${s.recordName}`)
      } else if (s.kind === 'attr_incr' || s.kind === 'attr_set' || s.kind === 'rank_up_check') {
        invalidateForwardedByKey(ctx, `attr:${s.attr}`)
      } else if (s.kind === 'chest_raw_set' || s.kind === 'chest_raw_incr' || s.kind === 'chest_raw_delete') {
        invalidateForwardedByKey(ctx, 'chest:*')
      } else if (s.kind === 'raw_js_stmt') {
        invalidateForwardedByKey(ctx, '*')
      }
      for (const ch of getChildStmtLists(s)) walk(ch.list)
    }
  }
  walk(lifted)
}

function invalidateForwardedByKey(ctx: DecompCtx, key: string): void {
  for (const [varName, entry] of [...ctx.forwardedExprs.entries()]) {
    if (
      key === '*' ||
      entry.invalidateKey === key ||
      (key === 'chest:*' && (entry.invalidateKey.startsWith('cust:') || entry.invalidateKey.startsWith('shop:')))
    ) {
      ctx.forwardedExprs.delete(varName)
    }
  }
}

function takeComment(stmt: any, ctx: DecompCtx): string | undefined {
  const line = stmt.loc?.start?.line
  if (!line) return undefined
  const lines = ctx.commentsByLine.get(line)
  if (lines && lines.length > 0) {
    ctx.commentsByLine.delete(line)
    return lines.join('\n')
  }
  return undefined
}

function countIdentUsesInNodes(nodes: any[], targetName: string): number {
  let count = 0
  const stack: any[] = [...nodes]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (!cur || typeof cur !== 'object') continue
    if (cur.type === 'Identifier' && cur.name === targetName) count++
    for (const k of Object.keys(cur)) {
      if (k === 'loc') continue
      if (k === 'property' && cur.type === 'MemberExpression' && !cur.computed) continue
      const v = cur[k]
      if (Array.isArray(v)) for (const x of v) stack.push(x)
      else if (v && typeof v === 'object' && typeof v.type === 'string') stack.push(v)
    }
  }
  return count
}

function liftStmtList(stmts: any[], ctx: DecompCtx): StmtNode[] {
  const out: StmtNode[] = []
  let i = 0

  while (i < stmts.length) {
    const s = stmts[i]
    const comment = takeComment(s, ctx)

    // 1. VariableDeclaration analysis
    if (s.type === 'VariableDeclaration' && s.declarations.length === 1) {
      const decl = s.declarations[0]

      // let <v> = null; try { <v> = await nozk.allay.call(...) } catch (e) { ... }
      if (
        s.kind === 'let' &&
        decl.id?.type === 'Identifier' &&
        (!decl.init || (decl.init.type === 'Literal' && decl.init.value === null)) &&
        i + 1 < stmts.length &&
        stmts[i + 1].type === 'TryStatement' &&
        stmts[i + 1].handler &&
        !stmts[i + 1].finalizer
      ) {
        const tryNode = stmts[i + 1]
        const tBody = tryNode.block.body
        const cParam = tryNode.handler.param?.type === 'Identifier' ? tryNode.handler.param.name : 'e'
        if (
          tBody.length === 1 &&
          tBody[0].type === 'ExpressionStatement' &&
          tBody[0].expression?.type === 'AssignmentExpression' &&
          tBody[0].expression.operator === '=' &&
          tBody[0].expression.left?.type === 'Identifier' &&
          tBody[0].expression.left.name === decl.id.name &&
          isAllaySafeCatch(tryNode.handler.body.body, cParam)
        ) {
          const nz = matchNozkCall(tBody[0].expression.right)
          if (nz?.svc === 'allay' && nz.method === 'call') {
            const allayStmt = matchAllayCallNode(nz, true, decl.id.name, ctx, comment)
            if (allayStmt) {
              out.push(allayStmt)
              i += 2
              continue
            }
          }
        }
      }

      // Destructuring of event or event.customer or event.<subObj>
      if (decl.id?.type === 'ObjectPattern' && s.kind === 'const') {
        const fromEvent = ctx.evName && decl.init?.type === 'Identifier' && decl.init.name === ctx.evName
        const fromSub = getEventSubObjKind(decl.init, ctx)
        if (fromEvent || fromSub) {
          let allMapped = true
          for (const p of decl.id.properties) {
            const k = objKeyName(p)
            const local = p.value?.type === 'Identifier' ? p.value.name : null
            if (!k || !local || ctx.mutatedVars.has(local)) {
              allMapped = false
              break
            }
            if (fromEvent && !DIRECT_EVENT_FIELDS[k] && !EVENT_SUB_OBJS.has(k)) {
              allMapped = false
              break
            }
            if (fromSub && fromSub !== 'fields' && fromSub !== 'args' && !SUB_OBJ_EVENT_FIELDS[fromSub]?.[k]) {
              allMapped = false
              break
            }
          }
          if (allMapped) {
            for (const p of decl.id.properties) {
              const k = objKeyName(p)!
              const local = p.value.name
              if (fromEvent) {
                if (DIRECT_EVENT_FIELDS[k]) ctx.eventFieldAliases.set(local, evField(DIRECT_EVENT_FIELDS[k]))
                else if (EVENT_SUB_OBJS.has(k)) ctx.eventSubObjAliases.set(local, k)
              } else if (fromSub === 'customer' && k === 'id') {
                ctx.cidAliases.add(local)
              } else if (fromSub === 'fields') {
                ctx.eventFieldAliases.set(local, { kind: 'form_field', key: k })
              } else if (fromSub === 'args') {
                ctx.eventFieldAliases.set(local, { kind: 'arg_field', key: k })
              } else if (fromSub && SUB_OBJ_EVENT_FIELDS[fromSub]?.[k]) {
                ctx.eventFieldAliases.set(local, evField(SUB_OBJ_EVENT_FIELDS[fromSub][k]))
              }
            }
            i++
            continue
          }
        }
      }

      if (decl.id?.type === 'Identifier' && !ctx.mutatedVars.has(decl.id.name) && decl.init) {
        const vName = decl.id.name
        const init = decl.init

        // 1a. Pure customerId alias: const id = event.customer.id
        if (isCustomerIdNode(init, ctx)) {
          ctx.cidAliases.add(vName)
          i++
          continue
        }

        // 1a2. Pure event sub-object alias: const d = event.decree
        const subObjAlias = getEventSubObjKind(init, ctx)
        if (subObjAlias && s.kind === 'const') {
          ctx.eventSubObjAliases.set(vName, subObjAlias)
          i++
          continue
        }

        // 1b. Pure customer-scoped Chest key alias
        const kcAlias = classifyChestKeyNode(init, ctx)
        if (kcAlias && kcAlias.scope === 'customer') {
          ctx.keyAliases.set(vName, kcAlias)
          i++
          continue
        }

        // 1c. Time window idiom
        if (isJstHourNode(init, ctx) && i + 1 < stmts.length && stmts[i + 1].type === 'IfStatement') {
          const ifNode = stmts[i + 1]
          const cond = ifNode.test
          if (
            cond?.type === 'LogicalExpression' &&
            (cond.operator === '&&' || cond.operator === '||') &&
            cond.left?.type === 'BinaryExpression' &&
            cond.left.operator === '>=' &&
            cond.left.left?.type === 'Identifier' &&
            cond.left.left.name === vName &&
            cond.left.right?.type === 'Literal' &&
            typeof cond.left.right.value === 'number' &&
            cond.right?.type === 'BinaryExpression' &&
            cond.right.operator === '<' &&
            cond.right.left?.type === 'Identifier' &&
            cond.right.left.name === vName &&
            cond.right.right?.type === 'Literal' &&
            typeof cond.right.right.value === 'number'
          ) {
            const thenBody = liftBlockOrSingle(ifNode.consequent, { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) })
            const elseBody = ifNode.alternate
              ? liftBlockOrSingle(ifNode.alternate, { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) })
              : []
            out.push({
              id: nextBlockId(),
              kind: 'time_window',
              startHour: cond.left.right.value,
              endHour: cond.right.right.value,
              thenBody,
              elseBody,
              ...(comment ? { comment } : {}),
            })
            i += 2
            continue
          }
        }

        // 1d. Cashback % OR clamped dynamic payout idiom
        const pctInfo = matchPercentFormula(init, ctx)
        if (i + 1 < stmts.length && stmts[i + 1].type === 'IfStatement') {
          const if1 = stmts[i + 1]
          if (
            i + 2 < stmts.length &&
            !if1.alternate &&
            if1.test?.type === 'BinaryExpression' &&
            if1.test.operator === '<' &&
            if1.test.left?.type === 'Identifier' &&
            if1.test.left.name === vName &&
            if1.test.right?.value === 1 &&
            (if1.consequent?.type === 'ReturnStatement' ||
              (if1.consequent?.type === 'BlockStatement' &&
                if1.consequent.body.length === 1 &&
                if1.consequent.body[0].type === 'ReturnStatement'))
          ) {
            const payStmt = stmts[i + 2]
            const payCall = payStmt.type === 'ExpressionStatement' ? matchNozkCall(payStmt.expression) : null
            if (payCall?.svc === 'payouts' && payCall.method === 'create') {
              const pProps = extractPayoutProps(payCall.args[0], ctx)
              if (pProps && pProps.toDefault && pProps.amountNode?.type === 'Identifier' && pProps.amountNode.name === vName) {
                if (pctInfo) {
                  out.push({
                    id: nextBlockId(),
                    kind: 'cashback_pct',
                    percent: pctInfo.percent,
                    maxG: pctInfo.maxG,
                    base: pctInfo.base,
                    ...(pProps.memo ? { memo: pProps.memo } : {}),
                    ...(comment ? { comment } : {}),
                  })
                  i += 3
                  continue
                }
              }
            }
          }
          if (
            !if1.alternate &&
            if1.test?.type === 'BinaryExpression' &&
            if1.test.operator === '>=' &&
            if1.test.left?.type === 'Identifier' &&
            if1.test.left.name === vName &&
            if1.test.right?.value === 1
          ) {
            const innerList = if1.consequent?.type === 'BlockStatement' ? if1.consequent.body : [if1.consequent]
            if (innerList.length === 1 && innerList[0]?.type === 'ExpressionStatement') {
              const payCall = matchNozkCall(innerList[0].expression)
              if (payCall?.svc === 'payouts' && payCall.method === 'create') {
                const pProps = extractPayoutProps(payCall.args[0], ctx)
                if (pProps && pProps.amountNode?.type === 'Identifier' && pProps.amountNode.name === vName) {
                  if (pctInfo && pProps.toDefault) {
                    out.push({
                      id: nextBlockId(),
                      kind: 'cashback_pct',
                      percent: pctInfo.percent,
                      maxG: pctInfo.maxG,
                      base: pctInfo.base,
                      ...(pProps.memo ? { memo: pProps.memo } : {}),
                      ...(comment ? { comment } : {}),
                    })
                    i += 2
                    continue
                  }
                  if (
                    init.type === 'CallExpression' &&
                    init.callee?.object?.name === 'Math' &&
                    propName(init.callee) === 'min' &&
                    init.arguments.length === 2 &&
                    init.arguments[1]?.type === 'Literal' &&
                    typeof init.arguments[1].value === 'number' &&
                    init.arguments[0]?.type === 'CallExpression' &&
                    init.arguments[0].callee?.object?.name === 'Math' &&
                    propName(init.arguments[0].callee) === 'floor'
                  ) {
                    out.push({
                      id: nextBlockId(),
                      kind: 'payout',
                      amount: liftExpr(init.arguments[0].arguments[0], ctx),
                      maxG: init.arguments[1].value,
                      ...(pProps.customTo ? { customTo: pProps.customTo } : {}),
                      ...(pProps.memo ? { memo: pProps.memo } : {}),
                      ...(pProps.keySuffix ? { keySuffix: pProps.keySuffix } : {}),
                      ...(comment ? { comment } : {}),
                    })
                    i += 2
                    continue
                  }
                  if (
                    init.type === 'CallExpression' &&
                    init.callee?.object?.name === 'Math' &&
                    propName(init.callee) === 'floor' &&
                    init.arguments.length === 1
                  ) {
                    out.push({
                      id: nextBlockId(),
                      kind: 'payout',
                      amount: liftExpr(init.arguments[0], ctx),
                      ...(pProps.customTo ? { customTo: pProps.customTo } : {}),
                      ...(pProps.memo ? { memo: pProps.memo } : {}),
                      ...(pProps.keySuffix ? { keySuffix: pProps.keySuffix } : {}),
                      ...(comment ? { comment } : {}),
                    })
                    i += 2
                    continue
                  }
                }
              }
            }
          }
        }

        // 1e. Chest / Scoreboard / Shulker / Hopper calls assigned to const
        const nzCall = matchNozkCall(init)
        if (nzCall) {
          if (nzCall.svc === 'offers' && nzCall.method === 'create') {
            const offerStmt = matchOfferCreateNode(nzCall, vName, ctx, comment)
            if (offerStmt) {
              out.push(offerStmt)
              i++
              continue
            }
          }
          if (nzCall.svc === 'menus' && nzCall.method === 'open') {
            const menuStmt = matchMenuOpenNode(nzCall, false, vName, ctx, comment)
            if (menuStmt) {
              out.push(menuStmt)
              i++
              continue
            }
          }
          if (nzCall.svc === 'allay' && nzCall.method === 'call') {
            const allayStmt = matchAllayCallNode(nzCall, false, vName, ctx, comment)
            if (allayStmt) {
              out.push(allayStmt)
              i++
              continue
            }
          }
          if (nzCall.svc === 'chest' && nzCall.method === 'incr' && nzCall.args.length >= 1) {
            const kc = classifyChestKeyNode(nzCall.args[0], ctx)
            const deltaExpr = nzCall.args[1] ? liftExpr(nzCall.args[1], ctx) : numLit(1)
            if (kc) {
              if (
                kc.scope === 'customer' &&
                deltaExpr.kind === 'num_lit' &&
                deltaExpr.value === 1 &&
                i + 1 < stmts.length &&
                stmts[i + 1].type === 'IfStatement'
              ) {
                const nextIf = stmts[i + 1]
                if (
                  nextIf.test?.type === 'BinaryExpression' &&
                  nextIf.test.operator === '===' &&
                  nextIf.test.right?.value === 0 &&
                  nextIf.test.left?.type === 'BinaryExpression' &&
                  nextIf.test.left.operator === '%' &&
                  nextIf.test.left.left?.type === 'Identifier' &&
                  nextIf.test.left.left.name === vName &&
                  nextIf.test.left.right?.type === 'Literal' &&
                  typeof nextIf.test.left.right.value === 'number' &&
                  countIdentUsesInNodes(stmts.slice(i + 2), vName) === 0
                ) {
                  const goal = nextIf.test.left.right.value
                  const subCtx: DecompCtx = {
                    ...ctx,
                    forwardedExprs: new Map(ctx.forwardedExprs),
                    stampTotalVar: { name: vName, goal },
                  }
                  subCtx.forwardedExprs.set(vName, {
                    expr: { kind: 'record_get', scope: 'customer', name: kc.name },
                    invalidateKey: `cust:${kc.name}`,
                  })
                  const onComplete = liftBlockOrSingle(nextIf.consequent, subCtx)
                  const onProgress = nextIf.alternate ? liftBlockOrSingle(nextIf.alternate, subCtx) : []
                  out.push({
                    id: nextBlockId(),
                    kind: 'stamp_card',
                    recordName: kc.name,
                    goal,
                    onComplete,
                    onProgress,
                    ...(comment ? { comment } : {}),
                  })
                  i += 2
                  continue
                }
                if (
                  nextIf.test?.type === 'BinaryExpression' &&
                  nextIf.test.operator === '===' &&
                  nextIf.test.left?.type === 'Identifier' &&
                  nextIf.test.left.name === vName &&
                  nextIf.test.right?.value === 1 &&
                  countIdentUsesInNodes(stmts.slice(i + 2), vName) === 0
                ) {
                  const subCtx: DecompCtx = { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) }
                  subCtx.forwardedExprs.set(vName, {
                    expr: { kind: 'record_get', scope: 'customer', name: kc.name },
                    invalidateKey: `cust:${kc.name}`,
                  })
                  const thenBody = liftBlockOrSingle(nextIf.consequent, subCtx)
                  const elseBody = nextIf.alternate ? liftBlockOrSingle(nextIf.alternate, subCtx) : []
                  out.push({
                    id: nextBlockId(),
                    kind: 'first_visit',
                    recordName: kc.name,
                    thenBody,
                    elseBody,
                    ...(comment ? { comment } : {}),
                  })
                  i += 2
                  continue
                }
              }

              invalidateForwardedByKey(ctx, `${kc.scope === 'customer' ? 'cust' : 'shop'}:${kc.name}`)
              out.push({
                id: nextBlockId(),
                kind: 'record_incr',
                scope: kc.scope,
                name: kc.name,
                delta: deltaExpr,
                ...(comment ? { comment } : {}),
              })
              ctx.forwardedExprs.set(vName, {
                expr: { kind: 'record_get', scope: kc.scope, name: kc.name },
                invalidateKey: `${kc.scope === 'customer' ? 'cust' : 'shop'}:${kc.name}`,
              })
              i++
              continue
            } else {
              invalidateForwardedByKey(ctx, 'chest:*')
              out.push({
                id: nextBlockId(),
                kind: 'chest_raw_incr',
                key: liftExpr(nzCall.args[0], ctx),
                delta: deltaExpr,
                bindVar: vName,
                ...(comment ? { comment } : {}),
              })
              i++
              continue
            }
          }

          if (
            nzCall.svc === 'attrs' &&
            nzCall.method === 'incr' &&
            nzCall.args.length >= 2 &&
            nzCall.args[1]?.type === 'Literal' &&
            typeof nzCall.args[1].value === 'string'
          ) {
            const attrKey = nzCall.args[1].value
            const isDefaultCust = isCustomerIdNode(nzCall.args[0], ctx)
            const deltaRaw = nzCall.args[2]
            const deltaExpr = deltaRaw ? liftExpr(deltaRaw, ctx) : numLit(1)

            if (isDefaultCust && deltaRaw && i + 1 < stmts.length && stmts[i + 1].type === 'IfStatement') {
              const nextIf = stmts[i + 1]
              const deltaSlice = ctx.source.slice(deltaRaw.start, deltaRaw.end)
              if (
                !nextIf.alternate &&
                nextIf.test?.type === 'LogicalExpression' &&
                nextIf.test.operator === '&&' &&
                nextIf.test.left?.type === 'BinaryExpression' &&
                nextIf.test.left.operator === '>=' &&
                nextIf.test.left.left?.type === 'Identifier' &&
                nextIf.test.left.left.name === vName &&
                nextIf.test.right?.type === 'BinaryExpression' &&
                nextIf.test.right.operator === '<' &&
                nextIf.test.right.left?.type === 'BinaryExpression' &&
                nextIf.test.right.left.operator === '-' &&
                nextIf.test.right.left.left?.type === 'Identifier' &&
                nextIf.test.right.left.left.name === vName &&
                ctx.source.slice(nextIf.test.right.left.right.start, nextIf.test.right.left.right.end) === deltaSlice &&
                ctx.source.slice(nextIf.test.left.right.start, nextIf.test.left.right.end) ===
                  ctx.source.slice(nextIf.test.right.right.start, nextIf.test.right.right.end)
              ) {
                const subCtx: DecompCtx = { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) }
                subCtx.forwardedExprs.set(vName, {
                  expr: { kind: 'attr_get', attr: attrKey },
                  invalidateKey: `attr:${attrKey}`,
                })
                const thenBody = liftBlockOrSingle(nextIf.consequent, subCtx)
                out.push({
                  id: nextBlockId(),
                  kind: 'rank_up_check',
                  attr: attrKey,
                  delta: deltaExpr,
                  threshold: liftExpr(nextIf.test.left.right, ctx),
                  thenBody,
                  ...(comment ? { comment } : {}),
                })
                ctx.forwardedExprs.set(vName, {
                  expr: { kind: 'attr_get', attr: attrKey },
                  invalidateKey: `attr:${attrKey}`,
                })
                i += 2
                continue
              }
              if (
                !nextIf.alternate &&
                nextIf.test?.type === 'LogicalExpression' &&
                nextIf.test.operator === '||' &&
                nextIf.test.left?.type === 'BinaryExpression' &&
                nextIf.test.left.operator === '<' &&
                nextIf.test.left.left?.type === 'Identifier' &&
                nextIf.test.left.left.name === vName &&
                nextIf.test.right?.type === 'BinaryExpression' &&
                nextIf.test.right.operator === '>=' &&
                nextIf.test.right.left?.type === 'BinaryExpression' &&
                nextIf.test.right.left.operator === '-' &&
                nextIf.test.right.left.left?.type === 'Identifier' &&
                nextIf.test.right.left.left.name === vName &&
                ctx.source.slice(nextIf.test.right.left.right.start, nextIf.test.right.left.right.end) === deltaSlice &&
                (nextIf.consequent?.type === 'ReturnStatement' ||
                  (nextIf.consequent?.type === 'BlockStatement' &&
                    nextIf.consequent.body.length === 1 &&
                    nextIf.consequent.body[0].type === 'ReturnStatement'))
              ) {
                const subCtx: DecompCtx = { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) }
                subCtx.forwardedExprs.set(vName, {
                  expr: { kind: 'attr_get', attr: attrKey },
                  invalidateKey: `attr:${attrKey}`,
                })
                const thenBody = liftStmtList(stmts.slice(i + 2), subCtx)
                out.push({
                  id: nextBlockId(),
                  kind: 'rank_up_check',
                  attr: attrKey,
                  delta: deltaExpr,
                  threshold: liftExpr(nextIf.test.left.right, ctx),
                  thenBody,
                  ...(comment ? { comment } : {}),
                })
                return out
              }
            }

            invalidateForwardedByKey(ctx, `attr:${attrKey}`)
            out.push({
              id: nextBlockId(),
              kind: 'attr_incr',
              attr: attrKey,
              delta: deltaExpr,
              ...(isDefaultCust ? {} : { customCustomer: liftExpr(nzCall.args[0], ctx) }),
              ...(comment ? { comment } : {}),
            })
            if (isDefaultCust) {
              ctx.forwardedExprs.set(vName, {
                expr: { kind: 'attr_get', attr: attrKey },
                invalidateKey: `attr:${attrKey}`,
              })
            }
            i++
            continue
          }

          if (
            (nzCall.svc === 'chest' && nzCall.method === 'get' && nzCall.args.length >= 1) ||
            (nzCall.svc === 'attrs' && nzCall.method === 'get' && nzCall.args.length >= 2)
          ) {
            const liftedRead = liftExpr(init, ctx)
            if (
              (liftedRead.kind === 'record_get' || liftedRead.kind === 'attr_get') &&
              countIdentUsesInNodes(stmts.slice(i + 1), vName) >= 1
            ) {
              const invKey =
                liftedRead.kind === 'record_get'
                  ? `${liftedRead.scope === 'customer' ? 'cust' : 'shop'}:${liftedRead.name}`
                  : `attr:${liftedRead.attr}`
              ctx.forwardedExprs.set(vName, { expr: liftedRead, invalidateKey: invKey })
              i++
              continue
            }
          }
        }
      }

      // Array literal declaration -> list_decl
      if (
        decl.id?.type === 'Identifier' &&
        decl.init?.type === 'ArrayExpression' &&
        Array.isArray(decl.init.elements) &&
        decl.init.elements.every((el: any) => el && el.type !== 'SpreadElement')
      ) {
        out.push({
          id: nextBlockId(),
          kind: 'list_decl',
          declKind: s.kind === 'const' ? 'const' : 'let',
          name: decl.id.name,
          items: decl.init.elements.map((el: any) => liftExpr(el, ctx)),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }

      // General single var_decl
      if (decl.id?.type === 'Identifier' && decl.init) {
        out.push({
          id: nextBlockId(),
          kind: 'var_decl',
          declKind: s.kind === 'const' ? 'const' : 'let',
          name: decl.id.name,
          init: liftExpr(decl.init, ctx),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }
    }

    // 2. ExpressionStatement
    if (s.type === 'ExpressionStatement') {
      const expr = s.expression

      if (expr.type === 'AssignmentExpression' && expr.operator === '=' && expr.left?.type === 'Identifier') {
        out.push({
          id: nextBlockId(),
          kind: 'var_assign',
          name: expr.left.name,
          value: liftExpr(expr.right, ctx),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }

      if (
        expr.type === 'AssignmentExpression' &&
        (expr.operator === '+=' || expr.operator === '-=' || expr.operator === '*=') &&
        expr.left?.type === 'Identifier'
      ) {
        out.push({
          id: nextBlockId(),
          kind: 'var_change',
          name: expr.left.name,
          op: expr.operator,
          delta: liftExpr(expr.right, ctx),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }
      if (
        expr.type === 'UpdateExpression' &&
        (expr.operator === '++' || expr.operator === '--') &&
        expr.argument?.type === 'Identifier'
      ) {
        out.push({
          id: nextBlockId(),
          kind: 'var_change',
          name: expr.argument.name,
          op: expr.operator === '++' ? '+=' : '-=',
          delta: numLit(1),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }

      // List & property mutations
      if (expr.type === 'AssignmentExpression' && expr.operator === '=' && expr.left?.type === 'MemberExpression') {
        const mProp = propName(expr.left)
        if (isUserVarIdent(expr.left.object, ctx)) {
          if (!expr.left.computed && mProp === 'length' && expr.right?.type === 'Literal' && expr.right.value === 0) {
            out.push({
              id: nextBlockId(),
              kind: 'list_clear',
              name: expr.left.object.name,
              ...(comment ? { comment } : {}),
            })
            i++
            continue
          }
          if (
            expr.left.computed &&
            !(expr.left.property?.type === 'Literal' && typeof expr.left.property.value === 'string')
          ) {
            out.push({
              id: nextBlockId(),
              kind: 'list_replace_at',
              name: expr.left.object.name,
              index: liftOneBasedIndex(expr.left.property, ctx),
              item: liftExpr(expr.right, ctx),
              ...(comment ? { comment } : {}),
            })
            i++
            continue
          }
        }
        if (mProp !== null) {
          out.push({
            id: nextBlockId(),
            kind: 'prop_set',
            target: liftExpr(expr.left.object, ctx),
            prop: mProp,
            value: liftExpr(expr.right, ctx),
            ...(comment ? { comment } : {}),
          })
          i++
          continue
        }
      }
      if (isUserMethodCall(expr, 'push', 1, ctx)) {
        out.push({
          id: nextBlockId(),
          kind: 'list_push',
          name: expr.callee.object.name,
          item: liftExpr(expr.arguments[0], ctx),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }
      if (
        isUserMethodCall(expr, 'splice', 2, ctx) &&
        expr.arguments[1]?.type === 'Literal' &&
        expr.arguments[1].value === 1
      ) {
        out.push({
          id: nextBlockId(),
          kind: 'list_delete_at',
          name: expr.callee.object.name,
          index: liftOneBasedIndex(expr.arguments[0], ctx),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }
      if (
        isUserMethodCall(expr, 'splice', 3, ctx) &&
        expr.arguments[1]?.type === 'Literal' &&
        expr.arguments[1].value === 0
      ) {
        out.push({
          id: nextBlockId(),
          kind: 'list_insert_at',
          name: expr.callee.object.name,
          index: liftOneBasedIndex(expr.arguments[0], ctx),
          item: liftExpr(expr.arguments[2], ctx),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }

      if (
        expr.type === 'CallExpression' &&
        expr.callee?.type === 'MemberExpression' &&
        expr.callee.object?.type === 'Identifier' &&
        expr.callee.object.name === 'console' &&
        propName(expr.callee) === 'log'
      ) {
        out.push({
          id: nextBlockId(),
          kind: 'log_stmt',
          args: expr.arguments.map((a: any) => liftExpr(a, ctx)),
          ...(comment ? { comment } : {}),
        })
        i++
        continue
      }

      const nz = matchNozkCall(expr)
      if (nz) {
        if (nz.svc === 'chest' && nz.method === 'set' && nz.args.length >= 2) {
          const kc = classifyChestKeyNode(nz.args[0], ctx)
          if (kc) {
            invalidateForwardedByKey(ctx, `${kc.scope === 'customer' ? 'cust' : 'shop'}:${kc.name}`)
            out.push({
              id: nextBlockId(),
              kind: 'record_set',
              scope: kc.scope,
              name: kc.name,
              value: liftExpr(nz.args[1], ctx),
              ...(comment ? { comment } : {}),
            })
          } else {
            invalidateForwardedByKey(ctx, 'chest:*')
            out.push({
              id: nextBlockId(),
              kind: 'chest_raw_set',
              key: liftExpr(nz.args[0], ctx),
              value: liftExpr(nz.args[1], ctx),
              ...(comment ? { comment } : {}),
            })
          }
          i++
          continue
        }
        if (nz.svc === 'chest' && nz.method === 'incr' && nz.args.length >= 1) {
          const kc = classifyChestKeyNode(nz.args[0], ctx)
          const delta = nz.args[1] ? liftExpr(nz.args[1], ctx) : numLit(1)
          if (kc) {
            invalidateForwardedByKey(ctx, `${kc.scope === 'customer' ? 'cust' : 'shop'}:${kc.name}`)
            out.push({
              id: nextBlockId(),
              kind: 'record_incr',
              scope: kc.scope,
              name: kc.name,
              delta,
              ...(comment ? { comment } : {}),
            })
          } else {
            invalidateForwardedByKey(ctx, 'chest:*')
            out.push({
              id: nextBlockId(),
              kind: 'chest_raw_incr',
              key: liftExpr(nz.args[0], ctx),
              delta,
              ...(comment ? { comment } : {}),
            })
          }
          i++
          continue
        }
        if (nz.svc === 'chest' && nz.method === 'delete' && nz.args.length >= 1) {
          const kc = classifyChestKeyNode(nz.args[0], ctx)
          if (kc) {
            invalidateForwardedByKey(ctx, `${kc.scope === 'customer' ? 'cust' : 'shop'}:${kc.name}`)
            out.push({
              id: nextBlockId(),
              kind: 'record_delete',
              scope: kc.scope,
              name: kc.name,
              ...(comment ? { comment } : {}),
            })
          } else {
            invalidateForwardedByKey(ctx, 'chest:*')
            out.push({
              id: nextBlockId(),
              kind: 'chest_raw_delete',
              key: liftExpr(nz.args[0], ctx),
              ...(comment ? { comment } : {}),
            })
          }
          i++
          continue
        }
        if (nz.svc === 'payouts' && nz.method === 'create' && nz.args.length >= 1) {
          const pProps = extractPayoutProps(nz.args[0], ctx)
          if (pProps) {
            out.push({
              id: nextBlockId(),
              kind: 'payout',
              amount: liftExpr(pProps.amountNode, ctx),
              ...(pProps.customTo ? { customTo: pProps.customTo } : {}),
              ...(pProps.memo ? { memo: pProps.memo } : {}),
              ...(pProps.keySuffix ? { keySuffix: pProps.keySuffix } : {}),
              ...(comment ? { comment } : {}),
            })
            i++
            continue
          }
        }
        if (nz.svc === 'offers' && nz.method === 'create') {
          const offerStmt = matchOfferCreateNode(nz, undefined, ctx, comment)
          if (offerStmt) {
            out.push(offerStmt)
            i++
            continue
          }
        }
        if (nz.svc === 'bell' && nz.method === 'send' && nz.args.length >= 1 && nz.args[0]?.type === 'ObjectExpression') {
          let toNode: any = null
          let textNode: any = null
          let ok = true
          for (const p of nz.args[0].properties) {
            const k = objKeyName(p)
            if (k === 'to') toNode = p.value
            else if (k === 'text') textNode = p.value
            else ok = false
          }
          if (ok && toNode && textNode) {
            const toDef = isCustomerIdNode(toNode, ctx)
            out.push({
              id: nextBlockId(),
              kind: 'bell_send',
              parts: flattenPlusParts(textNode, ctx),
              ...(toDef ? {} : { customTo: liftExpr(toNode, ctx) }),
              ...(comment ? { comment } : {}),
            })
            i++
            continue
          }
        }
        if (nz.svc === 'menus' && nz.method === 'open') {
          const menuStmt = matchMenuOpenNode(nz, false, undefined, ctx, comment)
          if (menuStmt) {
            out.push(menuStmt)
            i++
            continue
          }
        }
        if (nz.svc === 'allay' && nz.method === 'call') {
          const allayStmt = matchAllayCallNode(nz, false, undefined, ctx, comment)
          if (allayStmt) {
            out.push(allayStmt)
            i++
            continue
          }
        }
        if (nz.svc === 'attrs' && nz.method === 'set' && nz.args.length >= 3 && nz.args[1]?.type === 'Literal') {
          const attrKey = String(nz.args[1].value)
          const isDef = isCustomerIdNode(nz.args[0], ctx)
          invalidateForwardedByKey(ctx, `attr:${attrKey}`)
          out.push({
            id: nextBlockId(),
            kind: 'attr_set',
            attr: attrKey,
            value: liftExpr(nz.args[2], ctx),
            ...(isDef ? {} : { customCustomer: liftExpr(nz.args[0], ctx) }),
            ...(comment ? { comment } : {}),
          })
          i++
          continue
        }
        if (nz.svc === 'attrs' && nz.method === 'incr' && nz.args.length >= 2 && nz.args[1]?.type === 'Literal') {
          const attrKey = String(nz.args[1].value)
          const isDef = isCustomerIdNode(nz.args[0], ctx)
          const delta = nz.args[2] ? liftExpr(nz.args[2], ctx) : numLit(1)
          invalidateForwardedByKey(ctx, `attr:${attrKey}`)
          out.push({
            id: nextBlockId(),
            kind: 'attr_incr',
            attr: attrKey,
            delta,
            ...(isDef ? {} : { customCustomer: liftExpr(nz.args[0], ctx) }),
            ...(comment ? { comment } : {}),
          })
          i++
          continue
        }
        const hornStmt = matchHornSendNode(nz, false, ctx, comment)
        if (hornStmt) {
          out.push(hornStmt)
          i++
          continue
        }
      }
    }

    // 3. Return / Throw / Continue / Break
    if (s.type === 'ReturnStatement') {
      if (!s.argument) {
        out.push({ id: nextBlockId(), kind: 'return_stmt', ...(comment ? { comment } : {}) })
        i++
        continue
      }
      const nzRet = matchNozkCall(s.argument)
      if (nzRet?.svc === 'chest' && nzRet.method === 'incr' && nzRet.args.length >= 1) {
        const kc = classifyChestKeyNode(nzRet.args[0], ctx)
        const deltaExpr = nzRet.args[1] ? liftExpr(nzRet.args[1], ctx) : numLit(1)
        if (kc) {
          invalidateForwardedByKey(ctx, `${kc.scope === 'customer' ? 'cust' : 'shop'}:${kc.name}`)
          out.push({
            id: nextBlockId(),
            kind: 'record_incr',
            scope: kc.scope,
            name: kc.name,
            delta: deltaExpr,
            ...(comment ? { comment } : {}),
          })
          out.push({
            id: nextBlockId(),
            kind: 'return_stmt',
            value: { kind: 'record_get', scope: kc.scope, name: kc.name },
          })
        } else {
          invalidateForwardedByKey(ctx, 'chest:*')
          out.push({
            id: nextBlockId(),
            kind: 'chest_raw_incr',
            key: liftExpr(nzRet.args[0], ctx),
            delta: deltaExpr,
            bindVar: 'result',
            ...(comment ? { comment } : {}),
          })
          out.push({
            id: nextBlockId(),
            kind: 'return_stmt',
            value: { kind: 'var_ref', name: 'result' },
          })
        }
        i++
        continue
      }
      out.push({
        id: nextBlockId(),
        kind: 'return_stmt',
        value: liftExpr(s.argument, ctx),
        ...(comment ? { comment } : {}),
      })
      i++
      continue
    }
    if (
      s.type === 'ThrowStatement' &&
      (s.argument?.type === 'NewExpression' || s.argument?.type === 'CallExpression') &&
      s.argument.callee?.type === 'Identifier' &&
      s.argument.callee.name === 'Error' &&
      s.argument.arguments.length <= 1 &&
      (!s.argument.arguments[0] || s.argument.arguments[0].type !== 'SpreadElement')
    ) {
      out.push({
        id: nextBlockId(),
        kind: 'throw_error',
        message: s.argument.arguments[0] ? liftExpr(s.argument.arguments[0], ctx) : strLit(''),
        ...(comment ? { comment } : {}),
      })
      i++
      continue
    }
    if (s.type === 'ContinueStatement' && !s.label) {
      out.push({ id: nextBlockId(), kind: 'loop_ctrl', action: 'continue', ...(comment ? { comment } : {}) })
      i++
      continue
    }
    if (s.type === 'BreakStatement' && !s.label) {
      out.push({ id: nextBlockId(), kind: 'loop_ctrl', action: 'break', ...(comment ? { comment } : {}) })
      i++
      continue
    }

    // 4. IfStatement
    if (s.type === 'IfStatement') {
      const cond = liftExpr(s.test, ctx)
      const thenBody = liftBlockOrSingle(s.consequent, { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) })
      const elseIfs: ElseIfBranch[] = []
      let curAlt = s.alternate
      while (curAlt && curAlt.type === 'IfStatement') {
        elseIfs.push({
          id: nextBlockId('elif'),
          cond: liftExpr(curAlt.test, ctx),
          body: liftBlockOrSingle(curAlt.consequent, { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) }),
        })
        curAlt = curAlt.alternate
      }
      const elseBody = curAlt
        ? liftBlockOrSingle(curAlt, { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) })
        : []
      const ifNode: StmtNode = {
        id: nextBlockId(),
        kind: 'if_stmt',
        cond,
        thenBody,
        elseIfs,
        elseBody,
        ...(comment ? { comment } : {}),
      }
      out.push(ifNode)
      invalidateForwardedFromLiftedStmts(ctx, [ifNode])
      i++
      continue
    }

    // 5. TryStatement (horn skipOnLimit, menu skipOnNotNow, safe_try, or general try_catch_raw)
    if (s.type === 'TryStatement' && s.handler && !s.finalizer) {
      const tryStmts = s.block.body
      const catchParam = s.handler.param?.type === 'Identifier' ? s.handler.param.name : 'e'
      const catchStmts = s.handler.body.body

      if (tryStmts.length === 1 && tryStmts[0].type === 'ExpressionStatement') {
        const nz = matchNozkCall(tryStmts[0].expression)
        if (nz?.svc === 'horn' && nz.method === 'send' && isHornLimitGuardCatch(catchStmts, catchParam)) {
          const hornStmt = matchHornSendNode(nz, true, ctx, comment)
          if (hornStmt) {
            out.push(hornStmt)
            i++
            continue
          }
        }
        if (nz?.svc === 'menus' && nz.method === 'open' && isMenuNotNowGuardCatch(catchStmts, catchParam)) {
          const menuStmt = matchMenuOpenNode(nz, true, undefined, ctx, comment)
          if (menuStmt) {
            out.push(menuStmt)
            i++
            continue
          }
        }
        if (nz?.svc === 'allay' && nz.method === 'call' && isAllaySafeCatch(catchStmts, catchParam)) {
          const allayStmt = matchAllayCallNode(nz, true, undefined, ctx, comment)
          if (allayStmt) {
            out.push(allayStmt)
            i++
            continue
          }
        }
      }

      if (isSafeTryCatch(catchStmts, catchParam)) {
        const body = liftStmtList(tryStmts, { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) })
        out.push({
          id: nextBlockId(),
          kind: 'safe_try',
          body,
          logSkipped: true,
          ...(comment ? { comment } : {}),
        })
        invalidateForwardedByKey(ctx, '*')
        i++
        continue
      }

      const tryBody = liftStmtList(tryStmts, { ...ctx, forwardedExprs: new Map(ctx.forwardedExprs) })
      const catchBody = liftStmtList(catchStmts, { ...ctx, forwardedExprs: new Map() })
      out.push({
        id: nextBlockId(),
        kind: 'try_catch_raw',
        tryBody,
        errVar: catchParam,
        catchBody,
        ...(comment ? { comment } : {}),
      })
      invalidateForwardedByKey(ctx, '*')
      i++
      continue
    }

    // 6. Simple count loop: for (let i = 0; i < N; i++)
    if (
      s.type === 'ForStatement' &&
      s.init?.type === 'VariableDeclaration' &&
      s.init.declarations.length === 1 &&
      s.init.declarations[0].id?.type === 'Identifier' &&
      s.init.declarations[0].init?.value === 0 &&
      s.test?.type === 'BinaryExpression' &&
      s.test.operator === '<' &&
      s.test.left?.type === 'Identifier' &&
      s.test.left.name === s.init.declarations[0].id.name &&
      s.update?.type === 'UpdateExpression' &&
      s.update.operator === '++' &&
      countIdentUsesInNodes([s.body], s.init.declarations[0].id.name) === 0
    ) {
      const countExpr = liftExpr(s.test.right, ctx)
      const body = liftBlockOrSingle(s.body, { ...ctx, forwardedExprs: new Map() })
      out.push({
        id: nextBlockId(),
        kind: 'repeat_n',
        count: countExpr,
        body,
        ...(comment ? { comment } : {}),
      })
      invalidateForwardedByKey(ctx, '*')
      i++
      continue
    }

    // 6b. ForOfStatement: for (const x of list)
    if (s.type === 'ForOfStatement' && !s.await) {
      let itemVar: string | null = null
      if (s.left?.type === 'VariableDeclaration' && s.left.declarations.length === 1 && s.left.declarations[0].id?.type === 'Identifier') {
        itemVar = s.left.declarations[0].id.name
      } else if (s.left?.type === 'Identifier') {
        itemVar = s.left.name
      }
      if (itemVar) {
        const listExpr = liftExpr(s.right, ctx)
        const subCtx = shadowVarInCtx({ ...ctx, forwardedExprs: new Map() }, itemVar)
        const body = liftBlockOrSingle(s.body, subCtx)
        out.push({
          id: nextBlockId(),
          kind: 'for_of',
          itemVar,
          list: listExpr,
          body,
          ...(comment ? { comment } : {}),
        })
        invalidateForwardedByKey(ctx, '*')
        i++
        continue
      }
    }

    // 7. Escape-hatch fallback
    out.push({
      id: nextBlockId(),
      kind: 'raw_js_stmt',
      code: ctx.source.slice(s.start, s.end),
      ...(comment ? { comment } : {}),
    })
    invalidateForwardedByKey(ctx, '*')
    i++
  }

  return out
}

function liftBlockOrSingle(node: any, ctx: DecompCtx): StmtNode[] {
  if (!node) return []
  if (node.type === 'BlockStatement') return liftStmtList(node.body, ctx)
  return liftStmtList([node], ctx)
}

function matchHornSendNode(
  nz: { svc: string; method: string; args: any[] },
  skipOnLimit: boolean,
  ctx: DecompCtx,
  comment?: string,
): StmtNode | null {
  if (nz.svc !== 'horn' || nz.method !== 'send' || nz.args.length < 1) return null
  if (nz.args[0]?.type !== 'Literal' || typeof nz.args[0].value !== 'string') return null
  const template = nz.args[0].value
  const values: Record<string, ExprNode> = {}
  if (nz.args[1]) {
    if (nz.args[1].type !== 'ObjectExpression') return null
    for (const p of nz.args[1].properties) {
      const k = objKeyName(p)
      if (!k) return null
      values[k] = liftExpr(p.value, ctx)
    }
  }
  return {
    id: nextBlockId(),
    kind: 'horn_send',
    template,
    values,
    skipOnLimit,
    ...(comment ? { comment } : {}),
  }
}

function isHornLimitGuardCatch(catchStmts: any[], errVar: string): boolean {
  if (catchStmts.length < 1 || catchStmts.length > 2) return false
  const first = catchStmts[0]
  if (first?.type !== 'IfStatement') return false
  const codes = extractNotEqualErrorCodes(first.test, errVar)
  if (!codes || !codes.has('horn_limit') || !codes.has('horn_interval') || codes.size !== 2) return false
  const cons = first.consequent?.type === 'BlockStatement' ? first.consequent.body[0] : first.consequent
  return cons?.type === 'ThrowStatement' && cons.argument?.type === 'Identifier' && cons.argument.name === errVar
}

function isMenuNotNowGuardCatch(catchStmts: any[], errVar: string): boolean {
  if (catchStmts.length < 1 || catchStmts.length > 2) return false
  const first = catchStmts[0]
  if (first?.type !== 'IfStatement') return false
  const codes = extractNotEqualErrorCodes(first.test, errVar)
  if (!codes || !codes.has('not_now') || !codes.has('offline') || codes.size !== 2) return false
  const cons = first.consequent?.type === 'BlockStatement' ? first.consequent.body[0] : first.consequent
  return cons?.type === 'ThrowStatement' && cons.argument?.type === 'Identifier' && cons.argument.name === errVar
}

function isSafeTryCatch(catchStmts: any[], errVar: string): boolean {
  if (catchStmts.length < 1 || catchStmts.length > 2) return false
  const first = catchStmts[0]
  if (first?.type !== 'IfStatement') return false
  const neqCodes = extractNotEqualErrorCodes(first.test, errVar)
  if (neqCodes && neqCodes.has('payout_customer_cap') && neqCodes.has('insufficient_funds')) {
    const cons = first.consequent?.type === 'BlockStatement' ? first.consequent.body[0] : first.consequent
    if (cons?.type === 'ThrowStatement') return true
  }
  const eqCodes = extractEqualErrorCodes(first.test, errVar)
  if (eqCodes && (eqCodes.has('payout_customer_cap') || eqCodes.has('insufficient_funds'))) {
    const second = catchStmts[1]
    if (second?.type === 'ThrowStatement') return true
  }
  return false
}

function extractNotEqualErrorCodes(node: any, errVar: string): Set<string> | null {
  const out = new Set<string>()
  const walk = (n: any): boolean => {
    if (n?.type === 'LogicalExpression' && n.operator === '&&') {
      return walk(n.left) && walk(n.right)
    }
    if (
      n?.type === 'BinaryExpression' &&
      n.operator === '!==' &&
      n.left?.type === 'MemberExpression' &&
      n.left.object?.type === 'Identifier' &&
      n.left.object.name === errVar &&
      propName(n.left) === 'code' &&
      n.right?.type === 'Literal' &&
      typeof n.right.value === 'string'
    ) {
      out.add(n.right.value)
      return true
    }
    return false
  }
  return walk(node) ? out : null
}

function extractEqualErrorCodes(node: any, errVar: string): Set<string> | null {
  const out = new Set<string>()
  const walk = (n: any): boolean => {
    if (n?.type === 'LogicalExpression' && n.operator === '||') {
      return walk(n.left) && walk(n.right)
    }
    if (
      n?.type === 'BinaryExpression' &&
      n.operator === '===' &&
      n.left?.type === 'MemberExpression' &&
      n.left.object?.type === 'Identifier' &&
      n.left.object.name === errVar &&
      propName(n.left) === 'code' &&
      n.right?.type === 'Literal' &&
      typeof n.right.value === 'string'
    ) {
      out.add(n.right.value)
      return true
    }
    return false
  }
  return walk(node) ? out : null
}

const JSDOC_TO_TRIGGER: Record<string, TriggerType> = {
  TerminalPaidEvent: 'terminal.paid',
  ShopPurchasedEvent: 'shop.purchased',
  FormSubmittedEvent: 'form.submitted',
  MenuClickedEvent: 'menu.clicked',
  AuctionListedEvent: 'auction.listed',
  DecreeIssuedEvent: 'decree.issued',
  CorpCalledEvent: 'corp.called',
}

function inferTriggerFromSource(
  rawComments: Array<{ type: string; value: string }>,
  fnBodyNode: any,
  evName: string | null,
): TriggerType | undefined {
  for (const c of rawComments) {
    if (c.type !== 'Block') continue
    for (const [tName, trig] of Object.entries(JSDOC_TO_TRIGGER)) {
      if (c.value.includes(tName)) return trig
    }
  }
  if (!evName) return undefined
  const seenProps = new Set<string>()
  const stack: any[] = [fnBodyNode]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (!cur || typeof cur !== 'object') continue
    if (cur.type === 'MemberExpression' && cur.object?.type === 'Identifier' && cur.object.name === evName) {
      const p = propName(cur)
      if (p) seenProps.add(p)
    }
    for (const k of Object.keys(cur)) {
      if (k === 'loc') continue
      const v = cur[k]
      if (Array.isArray(v)) for (const x of v) stack.push(x)
      else if (v && typeof v === 'object' && typeof v.type === 'string') stack.push(v)
    }
  }
  if (seenProps.has('caller') || seenProps.has('args') || seenProps.has('origin') || seenProps.has('fn')) {
    return 'corp.called'
  }
  if (seenProps.has('decree')) return 'decree.issued'
  if (seenProps.has('lot')) return 'auction.listed'
  if (seenProps.has('shop') || seenProps.has('quantity') || seenProps.has('unit_price') || seenProps.has('stock')) {
    return 'shop.purchased'
  }
  if (seenProps.has('form') || seenProps.has('fields')) return 'form.submitted'
  if (seenProps.has('menu') || seenProps.has('button')) return 'menu.clicked'
  return undefined
}

function matchHopperTypeTest(testNode: any, ctx: DecompCtx): { op: '===' | '!=='; eventType: HopperEventType } | null {
  if (
    testNode?.type === 'BinaryExpression' &&
    (testNode.operator === '===' || testNode.operator === '!==') &&
    isEventMember(testNode.left, ctx, 'type') &&
    testNode.right?.type === 'Literal' &&
    typeof testNode.right.value === 'string' &&
    Object.hasOwn(HOPPER_EVENTS, testNode.right.value)
  ) {
    return { op: testNode.operator, eventType: testNode.right.value as HopperEventType }
  }
  return null
}

function matchTriggerTypeGuard(testNode: any, ctx: DecompCtx): TriggerType | null {
  if (
    testNode?.type === 'BinaryExpression' &&
    testNode.operator === '!==' &&
    isEventMember(testNode.left, ctx, 'type') &&
    testNode.right?.type === 'Literal' &&
    typeof testNode.right.value === 'string' &&
    Object.hasOwn(TRIGGERS, testNode.right.value)
  ) {
    return testNode.right.value as TriggerType
  }
  return null
}

function isSingleReturnStmt(node: any): boolean {
  if (!node) return false
  if (node.type === 'ReturnStatement' && !node.argument) return true
  return node.type === 'BlockStatement' && node.body.length === 1 && node.body[0]?.type === 'ReturnStatement' && !node.body[0].argument
}

export function decompileJsToProgram(source: string): DecompileResult {
  const rawComments: Array<{ type: 'Block' | 'Line'; value: string; start: number; end: number; loc?: any }> = []
  let ast: any
  try {
    ast = acorn.parse(source, {
      ecmaVersion: 2023,
      sourceType: 'module',
      locations: true,
      onComment: rawComments,
    })
  } catch (err: any) {
    return {
      ok: false,
      error: String(err?.message ?? '構文エラーにより解析できません'),
      line: err?.loc?.line ?? 1,
    }
  }

  let exportStmt: any = null
  let fnNode: any = null
  let helperDeclStmt: any = null

  for (const stmt of ast.body) {
    if (stmt.type === 'ExportDefaultDeclaration') {
      exportStmt = stmt
      if (FN_TYPES.has(stmt.declaration.type)) {
        fnNode = stmt.declaration
      } else if (stmt.declaration.type === 'Identifier') {
        const target = stmt.declaration.name
        for (const s2 of ast.body) {
          if (s2.type === 'FunctionDeclaration' && s2.id?.name === target) {
            fnNode = s2
            helperDeclStmt = s2
          } else if (s2.type === 'VariableDeclaration') {
            for (const d of s2.declarations) {
              if (d.id?.type === 'Identifier' && d.id.name === target && d.init && FN_TYPES.has(d.init.type)) {
                fnNode = d.init
                helperDeclStmt = s2
              }
            }
          }
        }
      }
    } else if (stmt.type === 'ExportNamedDeclaration' && !stmt.source && Array.isArray(stmt.specifiers)) {
      const defSpec = stmt.specifiers.find((sp: any) => (sp.exported?.name ?? sp.exported?.value) === 'default')
      if (defSpec && defSpec.local?.type === 'Identifier') {
        exportStmt = stmt
        const target = defSpec.local.name
        for (const s2 of ast.body) {
          if (s2.type === 'FunctionDeclaration' && s2.id?.name === target) {
            fnNode = s2
            helperDeclStmt = s2
          }
        }
      }
    }
  }

  if (!fnNode) {
    return {
      ok: false,
      error: 'export default された関数が見つかりません。',
      line: 1,
    }
  }

  const preambleRawJs: string[] = []
  for (const stmt of ast.body) {
    if (stmt === exportStmt || stmt === helperDeclStmt) continue
    preambleRawJs.push(source.slice(stmt.start, stmt.end))
  }

  const mutatedVars = new Set<string>()
  const mStack: any[] = [fnNode.body]
  while (mStack.length > 0) {
    const cur = mStack.pop()
    if (!cur || typeof cur !== 'object') continue
    if (cur.type === 'AssignmentExpression' && cur.left?.type === 'Identifier') {
      mutatedVars.add(cur.left.name)
    } else if (
      cur.type === 'AssignmentExpression' &&
      cur.left?.type === 'MemberExpression' &&
      cur.left.object?.type === 'Identifier'
    ) {
      mutatedVars.add(cur.left.object.name)
    } else if (cur.type === 'UpdateExpression' && cur.argument?.type === 'Identifier') {
      mutatedVars.add(cur.argument.name)
    } else if (
      cur.type === 'CallExpression' &&
      cur.callee?.type === 'MemberExpression' &&
      cur.callee.object?.type === 'Identifier' &&
      ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill'].includes(propName(cur.callee) ?? '')
    ) {
      mutatedVars.add(cur.callee.object.name)
    }
    for (const k of Object.keys(cur)) {
      if (k === 'loc') continue
      const v = cur[k]
      if (Array.isArray(v)) for (const x of v) mStack.push(x)
      else if (v && typeof v === 'object' && typeof v.type === 'string') mStack.push(v)
    }
  }

  const bodyStmts: any[] =
    fnNode.body.type === 'BlockStatement'
      ? fnNode.body.body
      : [{ type: 'ExpressionStatement', expression: fnNode.body, start: fnNode.body.start, end: fnNode.body.end, loc: fnNode.body.loc }]

  const allStmtLines: number[] = []
  const harvestLines = (nodes: any[]) => {
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue
      if (n.loc?.start?.line && (String(n.type).endsWith('Statement') || n.type === 'VariableDeclaration')) {
        allStmtLines.push(n.loc.start.line)
      }
      for (const k of Object.keys(n)) {
        if (k === 'loc') continue
        const v = n[k]
        if (Array.isArray(v)) harvestLines(v)
        else if (v && typeof v === 'object' && typeof v.type === 'string') harvestLines([v])
      }
    }
  }
  harvestLines(bodyStmts)
  allStmtLines.sort((a, b) => a - b)

  const commentsByLine = new Map<number, string[]>()
  for (const c of rawComments) {
    if (c.type !== 'Line') continue
    const text = c.value.trim()
    if (!text || text === 'ブロックを左から並べて機能を作ろう') continue
    const cLine = c.loc?.start?.line ?? 0
    if (cLine < (fnNode.loc?.start?.line ?? 0)) continue
    const targetLine = allStmtLines.find((sl) => sl >= cLine)
    if (targetLine !== undefined) {
      if (!commentsByLine.has(targetLine)) commentsByLine.set(targetLine, [])
      commentsByLine.get(targetLine)!.push(text)
    }
  }

  let evName: string | null = 'event'
  const cidAliases = new Set<string>()
  const eventFieldAliases = new Map<string, ExprNode>()
  const eventSubObjAliases = new Map<string, string>()

  const p0 = fnNode.params[0]
  if (p0) {
    const paramTarget = p0.type === 'AssignmentPattern' ? p0.left : p0
    if (paramTarget.type === 'Identifier') {
      evName = paramTarget.name
    } else if (paramTarget.type === 'ObjectPattern') {
      evName = null
      for (const p of paramTarget.properties) {
        const k = objKeyName(p)
        const local = p.value?.type === 'Identifier' ? p.value.name : null
        if (!k || !local) continue
        if (DIRECT_EVENT_FIELDS[k]) eventFieldAliases.set(local, evField(DIRECT_EVENT_FIELDS[k]))
        else if (EVENT_SUB_OBJS.has(k)) eventSubObjAliases.set(local, k)
      }
    }
  }

  const inferredTrigger = inferTriggerFromSource(rawComments, fnNode.body, evName)

  const ctx: DecompCtx = {
    source,
    evName,
    cidAliases,
    eventFieldAliases,
    eventSubObjAliases,
    keyAliases: new Map(),
    forwardedExprs: new Map(),
    mutatedVars,
    commentsByLine,
  }

  // Lift top-level Hopper callback hats if present
  const handlers: EventHandlerHat[] = []
  let idx = 0
  // Consume leading `const customerId = event.customer.id` before checking Hopper hats
  if (
    idx < bodyStmts.length &&
    bodyStmts[idx].type === 'VariableDeclaration' &&
    bodyStmts[idx].declarations.length === 1 &&
    bodyStmts[idx].declarations[0].id?.type === 'Identifier' &&
    !mutatedVars.has(bodyStmts[idx].declarations[0].id.name) &&
    isCustomerIdNode(bodyStmts[idx].declarations[0].init, ctx)
  ) {
    ctx.cidAliases.add(bodyStmts[idx].declarations[0].id.name)
    idx++
  }

  // Case A: Standalone Hopper callback guard `if (event.type !== "mandate.ended") return`
  if (idx < bodyStmts.length && bodyStmts[idx].type === 'IfStatement' && !bodyStmts[idx].alternate) {
    const hop = matchHopperTypeTest(bodyStmts[idx].test, ctx)
    if (hop && hop.op === '!==' && isSingleReturnStmt(bodyStmts[idx].consequent)) {
      const rest = bodyStmts.slice(idx + 1)
      handlers.push({
        id: nextBlockId('hat'),
        eventType: hop.eventType,
        body: liftStmtList(rest, ctx),
      })
      return {
        ok: true,
        program: {
          ...(inferredTrigger && inferredTrigger !== 'terminal.paid' ? { trigger: inferredTrigger } : {}),
          handlers,
          eventParamName: evName ?? 'event',
          ...(preambleRawJs.length > 0 ? { preambleRawJs } : {}),
          body: [],
        },
      }
    }
  }

  // Case B: Multi-hat dispatch blocks `if (event.type === "mandate.ended") { ... return }`
  while (idx < bodyStmts.length && bodyStmts[idx].type === 'IfStatement' && !bodyStmts[idx].alternate) {
    const hop = matchHopperTypeTest(bodyStmts[idx].test, ctx)
    const cons = bodyStmts[idx].consequent
    if (
      hop &&
      hop.op === '===' &&
      cons?.type === 'BlockStatement' &&
      cons.body.length >= 1 &&
      cons.body[cons.body.length - 1]?.type === 'ReturnStatement' &&
      !cons.body[cons.body.length - 1].argument
    ) {
      const innerStmts = cons.body.slice(0, -1)
      handlers.push({
        id: nextBlockId('hat'),
        eventType: hop.eventType,
        body: liftStmtList(innerStmts, { ...ctx, forwardedExprs: new Map() }),
      })
      idx++
      continue
    }
    break
  }

  let guardedTrigger: TriggerType | undefined
  if (idx < bodyStmts.length && bodyStmts[idx].type === 'IfStatement' && !bodyStmts[idx].alternate) {
    const trig = matchTriggerTypeGuard(bodyStmts[idx].test, ctx)
    if (trig && isSingleReturnStmt(bodyStmts[idx].consequent)) {
      guardedTrigger = trig
      idx++
    }
  }

  const resolvedTrigger = guardedTrigger ?? inferredTrigger
  const body = liftStmtList(bodyStmts.slice(idx), ctx)
  return {
    ok: true,
    program: {
      ...(resolvedTrigger && resolvedTrigger !== 'terminal.paid' ? { trigger: resolvedTrigger } : {}),
      ...(handlers.length > 0 ? { handlers } : {}),
      eventParamName: evName ?? 'event',
      ...(preambleRawJs.length > 0 ? { preambleRawJs } : {}),
      body,
    },
  }
}
