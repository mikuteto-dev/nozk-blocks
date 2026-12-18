import type { ExprNode, StmtNode } from './ir'
import { resolveMcItemJa, type HornVarType } from './nozkSpec'

export interface PreviewContext {
  amount: number
  fee: number
  tax: number
  net: number
  currency: string
  customerId: string
  customerName: string
  terminalId: string
  terminalName: string
  created: string
  eventId: string
  eventType?: string
  rawEvent?: Record<string, any>
  memo: (scope: 'customer' | 'shop', name: string) => unknown
  chest?: (key: string) => unknown
  attr: (key: string) => unknown
  stamp?: { total: number; goal: number; complete: boolean }
  vars?: Record<string, unknown>
}

export function evalExpr(e: ExprNode, c: PreviewContext): unknown {
  const ev = c.rawEvent
  switch (e.kind) {
    case 'num_lit':
    case 'str_lit':
    case 'bool_lit':
      return e.value
    case 'null_lit':
      return null
    case 'event_field':
      switch (e.field) {
        case 'amount': return ev?.amount ?? c.amount
        case 'net': return ev?.net ?? c.net
        case 'fee': return ev?.fee ?? c.fee
        case 'tax': return ev?.tax ?? c.tax
        case 'currency': return ev?.currency ?? c.currency
        case 'customer_name': return ev?.customer?.name ?? c.customerName
        case 'customer_id': return ev?.customer?.id ?? c.customerId
        case 'terminal_name': return ev?.terminal?.name ?? c.terminalName
        case 'terminal_id': return ev?.terminal?.id ?? c.terminalId
        case 'today_date': return c.created.slice(0, 10)
        case 'jst_hour': return Number(c.created.slice(11, 13))
        case 'event_id': return c.eventId
        case 'event_type': return ev?.type ?? c.eventType ?? 'terminal.paid'
        case 'created': return c.created
        case 'shop_id': return ev?.shop?.id
        case 'shop_world': return ev?.shop?.world
        case 'shop_x': return ev?.shop?.x
        case 'shop_y': return ev?.shop?.y
        case 'shop_z': return ev?.shop?.z
        case 'shop_country': return ev?.shop?.country
        case 'quantity': return ev?.quantity
        case 'unit_price': return ev?.unit_price
        case 'stock_remaining': return ev?.stock?.remaining
        case 'stock_capacity': return ev?.stock?.capacity
        case 'item_id': return ev?.item?.id
        case 'item_name': return ev?.item?.name
        case 'item_count': return ev?.item?.count
        case 'item_renamed': return ev?.item?.renamed
        case 'item_enchants': return ev?.item?.enchants
        case 'form_id': return ev?.form?.id
        case 'form_name': return ev?.form?.name
        case 'menu_id': return ev?.menu?.id
        case 'menu_name': return ev?.menu?.name
        case 'button_key': return ev?.button?.key
        case 'button_slot': return ev?.button?.slot
        case 'lot_id': return ev?.lot?.id
        case 'lot_buyout': return ev?.lot?.buyout
        case 'lot_start': return ev?.lot?.start
        case 'lot_ends_at': return ev?.lot?.ends_at
        case 'lot_country': return ev?.lot?.country
        case 'decree_id': return ev?.decree?.id
        case 'decree_title': return ev?.decree?.title
        case 'decree_item': return ev?.decree?.item
        case 'decree_quantity': return ev?.decree?.quantity
        case 'decree_reward': return ev?.decree?.reward
        case 'decree_deadline': return ev?.decree?.deadline
        case 'decree_cap': return ev?.decree?.cap
        case 'decree_source': return ev?.decree?.source
        case 'offer_id': return ev?.offer?.id
        case 'offer_name': return ev?.offer?.name
        case 'offer_payout': return ev?.payout
        case 'mandate_id': return ev?.mandate?.id
        case 'mandate_name': return ev?.mandate?.name
        case 'mandate_amount': return ev?.mandate?.amount
        case 'mandate_every': return ev?.mandate?.every
        case 'mandate_total': return ev?.mandate?.total
        case 'mandate_next': return ev?.mandate?.next
        case 'charge_amount': return ev?.charge?.amount
        case 'charge_shortfall': return ev?.charge?.shortfall
        case 'charge_skipped': return ev?.charge?.skipped
        case 'charged_total': return ev?.charged_total
        case 'mandate_remaining': return ev?.remaining
        case 'mandate_reason': return ev?.reason
        case 'called_fn': return ev?.fn
        case 'caller_id': return ev?.caller?.id
        case 'caller_name': return ev?.caller?.name
        case 'origin_type': return ev?.origin?.type
        case 'origin_by_customer': return ev?.origin?.by_customer
        case 'called_args': return ev?.args
      }
      return undefined
    case 'form_field': {
      const fVal = ev?.fields?.[e.key]
      if (fVal === undefined) return undefined
      if (e.subfield && fVal && typeof fVal === 'object') return (fVal as any)[e.subfield]
      return fVal
    }
    case 'arg_field':
      return ev?.args?.[e.key]
    case 'is_integer': {
      const v = evalExpr(e.value, c)
      if (v === undefined) return undefined
      return Number.isInteger(v)
    }
    case 'stamp_metric': {
      if (!c.stamp) return undefined
      const { total, goal, complete } = c.stamp
      if (complete) return e.metric === 'current' ? goal : 0
      return e.metric === 'current' ? total % goal : goal - (total % goal)
    }
    case 'record_get': {
      const v = c.memo(e.scope, e.name)
      return v ?? (e.fallback ? evalExpr(e.fallback, c) : null)
    }
    case 'chest_raw_get': {
      const k = evalExpr(e.key, c)
      if (typeof k !== 'string' || !c.chest) return undefined
      const v = c.chest(k)
      return v ?? (e.fallback ? evalExpr(e.fallback, c) : null)
    }
    case 'attr_get': {
      if (e.customCustomer) return undefined
      const v = c.attr(e.attr)
      return v ?? (e.fallback ? evalExpr(e.fallback, c) : null)
    }
    case 'is_multiple': {
      const v = Number(evalExpr(e.value, c) ?? 0)
      const d = Number(evalExpr(e.divisor, c) ?? 0)
      return d !== 0 && v % d === 0
    }
    case 'in_range': {
      const v = Number(evalExpr(e.value, c) ?? 0)
      return v >= Number(evalExpr(e.min, c) ?? 0) && v <= Number(evalExpr(e.max, c) ?? 0)
    }
    case 'is_null': {
      const v = evalExpr(e.value, c)
      if (v === undefined) return undefined
      return e.negated ? v != null : v == null
    }
    case 'binary': {
      const l = evalExpr(e.left, c)
      if (e.op === '&&' && l !== undefined && !l) return false
      if (e.op === '||' && l !== undefined && Boolean(l)) return true
      if (e.op === '??' && l !== undefined && l !== null) return l
      const r = evalExpr(e.right, c)
      if (l === undefined || r === undefined) return undefined
      const n = (x: unknown) => Number(x ?? 0)
      switch (e.op) {
        case '+': return typeof l === 'string' || typeof r === 'string' ? `${l ?? ''}${r ?? ''}` : n(l) + n(r)
        case '-': return n(l) - n(r)
        case '*': return n(l) * n(r)
        case '/': return n(r) === 0 ? undefined : n(l) / n(r)
        case '%': return n(r) === 0 ? undefined : n(l) % n(r)
        case '===': return l === r
        case '!==': return l !== r
        case '>=': return n(l) >= n(r)
        case '<=': return n(l) <= n(r)
        case '>': return n(l) > n(r)
        case '<': return n(l) < n(r)
        case '&&': return Boolean(l) && Boolean(r)
        case '||': return Boolean(l) || Boolean(r)
        case '??': return l ?? r
      }
      return undefined
    }
    case 'unary': {
      const v = evalExpr(e.arg, c)
      if (v === undefined) return undefined
      return e.op === '!' ? !v : -Number(v ?? 0)
    }
    case 'math_fn': {
      const xs = e.args.map((a) => evalExpr(a, c))
      if (xs.some((x) => x === undefined)) return undefined
      const ns = xs.map((x) => Number(x ?? 0))
      switch (e.fn) {
        case 'floor': return Math.floor(ns[0])
        case 'ceil': return Math.ceil(ns[0])
        case 'round': return Math.round(ns[0])
        case 'abs': return Math.abs(ns[0])
        case 'min': return Math.min(...ns)
        case 'max': return Math.max(...ns)
      }
      return undefined
    }
    case 'text_join': {
      const xs = e.parts.map((p) => evalExpr(p, c))
      if (xs.some((x) => x === undefined)) return undefined
      return xs.map((x) => show(x)).join('')
    }
    case 'var_ref':
      return c.vars && Object.prototype.hasOwnProperty.call(c.vars, e.name) ? c.vars[e.name] : undefined
    case 'list_lit': {
      const xs = e.items.map((it) => evalExpr(it, c))
      return xs.some((x) => x === undefined) ? undefined : xs
    }
    case 'obj_lit': {
      const out: Record<string, unknown> = {}
      for (const en of e.entries) {
        const v = evalExpr(en.value, c)
        if (v === undefined) return undefined
        out[en.key] = v
      }
      return out
    }
    case 'prop_get': {
      const t = evalExpr(e.target, c)
      if (t === null || t === undefined) return undefined
      if (Array.isArray(t) || typeof t === 'string') {
        return e.prop === 'length' ? t.length : undefined
      }
      if (typeof t === 'object') return (t as Record<string, unknown>)[e.prop]
      return undefined
    }
    case 'seq_includes': {
      const t = evalExpr(e.target, c)
      const it = evalExpr(e.item, c)
      if (it === undefined) return undefined
      if (Array.isArray(t)) return t.includes(it)
      if (typeof t === 'string') return t.includes(String(it))
      return undefined
    }
    case 'parse_int': {
      const t = evalExpr(e.text, c)
      if (t === undefined) return undefined
      const parsed = parseInt(String(t ?? ''), e.radix)
      return Number.isNaN(parsed) ? 0 : parsed
    }
    case 'str_slice': {
      const t = evalExpr(e.target, c)
      const st = evalExpr(e.start, c)
      const en = e.end ? evalExpr(e.end, c) : undefined
      if (t === undefined || st === undefined || (e.end && en === undefined)) return undefined
      if (typeof t === 'string' || Array.isArray(t)) {
        return e.end ? t.slice(Number(st), Number(en)) : t.slice(Number(st))
      }
      return undefined
    }
    case 'str_split': {
      const t = evalExpr(e.target, c)
      const sep = evalExpr(e.sep, c)
      if (typeof t !== 'string' || sep === undefined) return undefined
      return t.split(String(sep))
    }
    case 'list_filter': {
      const arr = evalExpr(e.list, c)
      if (!Array.isArray(arr)) return undefined
      return arr.filter((item) => Boolean(evalExpr(e.cond, { ...c, vars: { ...(c.vars ?? {}), [e.itemVar]: item } })))
    }
    case 'list_map': {
      const arr = evalExpr(e.list, c)
      if (!Array.isArray(arr)) return undefined
      return arr.map((item) => evalExpr(e.expr, { ...c, vars: { ...(c.vars ?? {}), [e.itemVar]: item } }))
    }
    case 'list_sort': {
      const arr = evalExpr(e.list, c)
      if (!Array.isArray(arr)) return undefined
      const copy = [...arr]
      if (e.order === 'lex') return copy.sort()
      return copy.sort((a, b) => (e.order === 'desc' ? Number(b) - Number(a) : Number(a) - Number(b)))
    }
    case 'list_get': {
      const arr = c.vars?.[e.name]
      const idx = Number(evalExpr(e.index, c))
      if (!Array.isArray(arr) || !Number.isInteger(idx)) return undefined
      return idx >= 1 && idx <= arr.length ? arr[idx - 1] : null
    }
    case 'list_length': {
      const arr = c.vars?.[e.name]
      return Array.isArray(arr) ? arr.length : undefined
    }
    case 'list_contains': {
      const arr = c.vars?.[e.name]
      const v = evalExpr(e.item, c)
      return Array.isArray(arr) && v !== undefined ? arr.includes(v) : undefined
    }
    case 'list_index_of': {
      const arr = c.vars?.[e.name]
      const v = evalExpr(e.item, c)
      return Array.isArray(arr) && v !== undefined ? arr.indexOf(v) + 1 : undefined
    }
    default:
      return undefined
  }
}

export function show(v: unknown): string {
  if (v === undefined) return '？'
  if (v === null) return 'null'
  if (Array.isArray(v)) return `[${v.map(show).join(', ')}]`
  if (typeof v === 'object') return JSON.stringify(v)
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('en-US') : String(Number(v.toFixed(2)))
  if (typeof v === 'boolean') return v ? 'はい' : 'いいえ'
  return String(v)
}

export function simulatePreviewVars(
  stmts: StmtNode[],
  base: PreviewContext,
  stopAfterId?: string,
): Record<string, unknown> {
  const vars: Record<string, unknown> = {}
  const ctx: PreviewContext = { ...base, vars }
  let stopped = false
  let loopSignal: 'continue' | 'break' | null = null

  const walk = (list: StmtNode[]) => {
    for (const s of list) {
      if (stopped || loopSignal) return
      switch (s.kind) {
        case 'var_decl':
          vars[s.name] = evalExpr(s.init, ctx)
          break
        case 'var_assign':
          vars[s.name] = evalExpr(s.value, ctx)
          break
        case 'var_change': {
          const cur = Number(vars[s.name] ?? 0)
          const d = evalExpr(s.delta, ctx)
          if (d === undefined) {
            vars[s.name] = undefined
          } else {
            const dn = Number(d ?? 0)
            const op = s.op ?? '+='
            vars[s.name] = op === '-=' ? cur - dn : op === '*=' ? cur * dn : cur + dn
          }
          break
        }
        case 'prop_set': {
          const tgt = evalExpr(s.target, ctx)
          if (tgt && typeof tgt === 'object' && !Array.isArray(tgt)) {
            ;(tgt as Record<string, unknown>)[s.prop] = evalExpr(s.value, ctx)
          }
          break
        }
        case 'list_decl':
          vars[s.name] = s.items.map((it) => evalExpr(it, ctx))
          break
        case 'list_push': {
          const arr = vars[s.name]
          if (Array.isArray(arr)) arr.push(evalExpr(s.item, ctx))
          break
        }
        case 'list_insert_at': {
          const arr = vars[s.name]
          const idx = Number(evalExpr(s.index, ctx))
          if (Array.isArray(arr) && Number.isInteger(idx) && idx >= 1) arr.splice(idx - 1, 0, evalExpr(s.item, ctx))
          break
        }
        case 'list_delete_at': {
          const arr = vars[s.name]
          const idx = Number(evalExpr(s.index, ctx))
          if (Array.isArray(arr) && Number.isInteger(idx) && idx >= 1) arr.splice(idx - 1, 1)
          break
        }
        case 'list_clear': {
          const arr = vars[s.name]
          if (Array.isArray(arr)) arr.length = 0
          break
        }
        case 'list_replace_at': {
          const arr = vars[s.name]
          const idx = Number(evalExpr(s.index, ctx))
          if (Array.isArray(arr) && Number.isInteger(idx) && idx >= 1) arr[idx - 1] = evalExpr(s.item, ctx)
          break
        }
        case 'if_stmt': {
          const cVal = evalExpr(s.cond, ctx)
          if (cVal === undefined) break
          if (cVal) {
            walk(s.thenBody)
          } else {
            let hit = false
            for (const br of s.elseIfs) {
              const bc = evalExpr(br.cond, ctx)
              if (bc === undefined) { hit = true; break }
              if (bc) { walk(br.body); hit = true; break }
            }
            if (!hit) walk(s.elseBody)
          }
          break
        }
        case 'time_window': {
          const h = Number(ctx.created.slice(11, 13))
          const inWin = s.startHour <= s.endHour ? h >= s.startHour && h <= s.endHour : h >= s.startHour || h <= s.endHour
          walk(inWin ? s.thenBody : s.elseBody)
          break
        }
        case 'first_visit': {
          const visits = Number(ctx.memo('customer', s.recordName) ?? 0) + 1
          walk(visits === 1 ? s.thenBody : s.elseBody)
          break
        }
        case 'repeat_n': {
          const n = Math.min(20, Math.max(0, Math.floor(Number(evalExpr(s.count, ctx) ?? 0))))
          for (let k = 0; k < n && !stopped; k++) {
            walk(s.body)
            if (loopSignal === 'break') { loopSignal = null; break }
            if (loopSignal === 'continue') loopSignal = null
          }
          break
        }
        case 'for_of': {
          const arr = evalExpr(s.list, ctx)
          if (Array.isArray(arr)) {
            for (const item of arr.slice(0, 20)) {
              if (stopped) break
              vars[s.itemVar] = item
              walk(s.body)
              if (loopSignal === 'break') { loopSignal = null; break }
              if (loopSignal === 'continue') loopSignal = null
            }
          }
          break
        }
        case 'loop_ctrl':
          loopSignal = s.action
          return
        case 'return_stmt':
        case 'throw_error':
          stopped = true
          return
        case 'safe_try':
          walk(s.body)
          break
      }
      if (stopAfterId && s.id === stopAfterId) {
        stopped = true
        return
      }
    }
  }
  walk(stmts)
  return vars
}

export function previewMessage(
  stmt: StmtNode,
  c: PreviewContext,
  hornText?: string,
  hornVars?: Record<string, HornVarType>,
): { text: string; hasNull: boolean } | null {
  if (stmt.kind === 'bell_send') {
    const vals = stmt.parts.map((p) => evalExpr(p, c))
    return { text: vals.map(show).join(''), hasNull: vals.some((v) => v === null) }
  }
  if (stmt.kind === 'log_stmt') {
    const vals = stmt.args.map((p) => evalExpr(p, c))
    return { text: vals.map(show).join(' '), hasNull: false }
  }
  if (stmt.kind === 'horn_send') {
    if (!hornText) return null
    let hasNull = false
    const text = hornText.replace(/\{([a-z0-9_]{1,24})\}/g, (m, k) => {
      const e = stmt.values[k]
      if (!e) return m
      const v = evalExpr(e, c)
      if (v === null) hasNull = true
      if (hornVars?.[k] === 'item' && typeof v === 'string') return resolveMcItemJa(v)
      return show(v)
    })
    return { text, hasNull }
  }
  if (
    stmt.kind === 'var_decl' ||
    stmt.kind === 'var_assign' ||
    stmt.kind === 'var_change' ||
    stmt.kind === 'list_decl' ||
    stmt.kind === 'list_push' ||
    stmt.kind === 'list_insert_at' ||
    stmt.kind === 'list_delete_at' ||
    stmt.kind === 'list_clear' ||
    stmt.kind === 'list_replace_at'
  ) {
    if (!c.vars || !Object.prototype.hasOwnProperty.call(c.vars, stmt.name)) return null
    const v = c.vars[stmt.name]
    const suffix = Array.isArray(v) ? `（${v.length}個）` : ''
    return { text: `${stmt.name} = ${show(v)}${suffix}`, hasNull: v === null }
  }
  return null
}
