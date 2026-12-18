import * as acorn from 'acorn'
import {
  CALLED_FORBIDDEN_SERVICES,
  CRAFTER_FUEL,
  DEFAULT_LIMITS,
  MARKET_METHOD_FUEL,
  SERVICES,
  SERVICE_ORDER,
  TRIGGERS,
  hasForbiddenBellUrl,
  sanitizeBellText,
  type ServiceId,
  type TriggerType,
} from './nozkSpec'

export type LintSeverity = 'error' | 'risk' | 'info'

export interface LintFinding {
  rule:
    | 'syntax'
    | 'noexport'
    | 'undeclared'
    | 'unused'
    | 'loop'
    | 'horn_loop'
    | 'horn_template'
    | 'menus_open'
    | 'stale_read'
    | 'random'
    | 'pseudo_random'
    | 'key'
    | 'amount'
    | 'rmw'
    | 'accumulate'
    | 'swallow'
    | 'bell_quota'
    | 'bell_text'
    | 'retry_swallow'
    | 'dry_run'
    | 'allay_try'
    | 'called_services'
  severity: LintSeverity
  line: number
  col: number
  message: string
}

export interface CostBreakdownItem {
  service: 'crafter' | ServiceId
  label: string
  itemJa: string
  calls: number
  inLoop: boolean
  itemUnits: number
  feeG: number
  approxG: number
}

export interface AnalysisResult {
  findings: LintFinding[]
  usedServices: ServiceId[]
  totalApiCallsStatic: number
  hasLoopCalls: boolean
  costs: CostBreakdownItem[]
  totalApproxG: number
  totalFeeG: number
}

export interface LintContext {
  trigger?: TriggerType
  casinoLicensed?: boolean
}

const FN_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])
const EXPORT_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'Identifier'])
const LOOP_FIELDS: Record<string, Set<string>> = {
  ForStatement: new Set(['test', 'update', 'body']),
  ForInStatement: new Set(['left', 'body']),
  ForOfStatement: new Set(['left', 'body']),
  WhileStatement: new Set(['test', 'body']),
  DoWhileStatement: new Set(['test', 'body']),
}
const ARRAY_LOOP_METHODS = new Set(['forEach', 'map', 'filter', 'reduce', 'some', 'every', 'flatMap', 'find'])

const PRNG_CONSTANTS = new Set([
  2166136261, 16777619, 2246822507, 3266489909, 3864292196, 3432918353, 461845907, 1831565813, 2654435769,
  2654435761, 1597334677, 1103515245, 1664525, 1013904223, 214013, 2531011, 69069, 16807, 48271, 4294967296,
  23283064365386963e-26,
])
const SHIFT_OPS = new Set(['<<', '>>', '>>>'])
const DATE_MS_METHODS = new Set(['getTime', 'valueOf'])
const DATE_SEC_METHODS = new Set(['getSeconds', 'getUTCSeconds'])
const DATE_SUBMS_METHODS = new Set(['getMilliseconds', 'getUTCMilliseconds'])
const CHAR_CODE_METHODS = new Set(['charCodeAt', 'codePointAt'])
const STR_PASSTHROUGH_METHODS = new Set([
  'slice', 'substring', 'substr', 'split', 'replace', 'replaceAll', 'toString', 'concat', 'toUpperCase',
  'toLowerCase', 'trim', 'trimStart', 'trimEnd', 'padStart', 'padEnd', 'at', 'charAt', 'normalize',
  'repeat', 'join', 'reverse',
])
const HOUR_MS = 3600000

function isNode(v: unknown): v is acorn.AnyNode {
  return v !== null && typeof v === 'object' && typeof (v as { type?: unknown }).type === 'string'
}

function propName(member: any): string | null {
  const p = member.property
  if (member.computed) {
    return p?.type === 'Literal' && typeof p.value === 'string' ? p.value : null
  }
  return p?.type === 'Identifier' ? p.name : null
}

function objKeyName(prop: any): string | null {
  if (prop?.type !== 'Property') return null
  const k = prop.key
  if (!prop.computed && k?.type === 'Identifier') return k.name
  if (k?.type === 'Literal' && (typeof k.value === 'string' || typeof k.value === 'number')) {
    return String(k.value)
  }
  return null
}

function patternIdent(node: any): string | null {
  const target = node?.type === 'AssignmentPattern' ? node.left : node
  return target?.type === 'Identifier' ? target.name : null
}

function findExportedFn(body: any[], name: string): any | null {
  for (const stmt of body) {
    const inner = stmt.type === 'ExportNamedDeclaration' && stmt.declaration ? stmt.declaration : stmt
    if (inner.type === 'FunctionDeclaration' && inner.id?.name === name) return inner
    if (inner.type === 'VariableDeclaration') {
      for (const d of inner.declarations) {
        if (d.id?.type === 'Identifier' && d.id.name === name && d.init && FN_TYPES.has(d.init.type)) {
          return d.init
        }
      }
    }
  }
  return null
}

function findDefaultExport(ast: any): { stmt: any; fn: any | null } | null {
  for (const stmt of ast.body) {
    if (stmt.type === 'ExportDefaultDeclaration') {
      const decl = stmt.declaration
      return {
        stmt,
        fn: FN_TYPES.has(decl.type) ? decl : decl.type === 'Identifier' ? findExportedFn(ast.body, decl.name) : null,
      }
    }
    if (stmt.type === 'ExportNamedDeclaration' && stmt.source === null && Array.isArray(stmt.specifiers)) {
      for (const sp of stmt.specifiers) {
        const expName = sp.exported?.name ?? sp.exported?.value
        if (expName === 'default' && sp.local?.type === 'Identifier') {
          return { stmt, fn: findExportedFn(ast.body, sp.local.name) }
        }
      }
    }
  }
  return null
}

function evalConstProduct(node: any): number | null {
  if (!node) return null
  if (node.type === 'Literal') return typeof node.value === 'number' ? node.value : null
  if (node.type === 'BinaryExpression' && node.operator === '*') {
    const l = evalConstProduct(node.left)
    const r = evalConstProduct(node.right)
    return l !== null && r !== null ? l * r : null
  }
  return null
}

function classifyDateTimeExpr(node: any): 'ms' | 's' | null {
  const inner = node?.type === 'UnaryExpression' && node.operator === '+' ? node.argument : node
  if (!inner) return null
  if (inner.type === 'NewExpression') {
    return inner.callee?.type === 'Identifier' && inner.callee.name === 'Date' && inner.arguments.length === 0
      ? 'ms'
      : null
  }
  if (inner.type !== 'CallExpression' || inner.callee?.type !== 'MemberExpression') return null
  const m = propName(inner.callee)
  if (!m) return null
  if (m === 'now') {
    return inner.callee.object?.type === 'Identifier' && inner.callee.object.name === 'Date' ? 'ms' : null
  }
  if (DATE_MS_METHODS.has(m)) return 'ms'
  if (DATE_SEC_METHODS.has(m)) return 's'
  return null
}

function isDateModPrng(binNode: any): boolean {
  const kind = classifyDateTimeExpr(binNode.left)
  if (kind === null) return false
  if (kind === 's') return true
  const mod = evalConstProduct(binNode.right)
  return !(mod !== null && Number.isFinite(mod) && mod > 0 && mod % HOUR_MS === 0)
}

function isNonLiteralShift(node: any): boolean {
  return (
    node?.type === 'BinaryExpression' &&
    SHIFT_OPS.has(node.operator) &&
    !(node.left?.type === 'Literal' && typeof node.left.value === 'number')
  )
}

function isParseNumCallee(callee: any): boolean {
  if (callee?.type === 'Identifier') return callee.name === 'parseInt' || callee.name === 'Number'
  return (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'Number' &&
    propName(callee) === 'parseInt'
  )
}

function isArrayFromCallee(callee: any): boolean {
  return (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'Array' &&
    propName(callee) === 'from'
  )
}

export function analyzeNozkCode(
  source: string,
  declaredServices?: ServiceId[],
  lintCtx?: LintContext,
): AnalysisResult {
  let ast: any
  try {
    ast = acorn.parse(source, { ecmaVersion: 2023, sourceType: 'module', locations: true })
  } catch (err: any) {
    const loc = err?.loc
    const msg =
      err instanceof RangeError || String(err?.message ?? '').startsWith('Not enough stack space')
        ? 'ネストが深すぎるため解析できません。'
        : `構文エラー: ${String(err?.message ?? '構文を解析できません').replace(/ \(\d+:\d+\)$/, '')}`
    return {
      findings: [{ rule: 'syntax', severity: 'error', line: loc?.line ?? 1, col: loc?.column ?? 0, message: msg }],
      usedServices: [],
      totalApiCallsStatic: 0,
      hasLoopCalls: false,
      costs: [],
      totalApproxG: 0,
      totalFeeG: 0,
    }
  }

  let topAwait: any = null
  let hasDefaultExport = false
  const topStack: Array<[any, boolean]> = [[ast, false]]
  while (topStack.length > 0) {
    const [node, inFn] = topStack.pop()!
    if (!inFn && (node.type === 'AwaitExpression' || (node.type === 'ForOfStatement' && node.await))) {
      if (!topAwait || node.start < topAwait.start) topAwait = node
    }
    if (node.type === 'ExportDefaultDeclaration' && EXPORT_TYPES.has(node.declaration.type)) {
      hasDefaultExport = true
    } else if (
      node.type === 'ExportNamedDeclaration' &&
      node.source === null &&
      Array.isArray(node.specifiers) &&
      node.specifiers.some((s: any) => (s.exported?.name ?? s.exported?.value) === 'default')
    ) {
      hasDefaultExport = true
    }
    const nextInFn = inFn || FN_TYPES.has(node.type)
    for (const k of Object.keys(node)) {
      if (k === 'loc') continue
      const child = node[k]
      if (Array.isArray(child)) {
        for (let i = child.length - 1; i >= 0; i--) {
          if (isNode(child[i])) topStack.push([child[i], nextInFn])
        }
      } else if (isNode(child)) {
        topStack.push([child, nextInFn])
      }
    }
  }

  if (topAwait) {
    return {
      findings: [
        {
          rule: 'syntax',
          severity: 'error',
          line: topAwait.loc?.start?.line ?? 1,
          col: topAwait.loc?.start?.column ?? 0,
          message: 'トップレベルでの await は使用できません。関数の中で使用してください。',
        },
      ],
      usedServices: [],
      totalApiCallsStatic: 0,
      hasLoopCalls: false,
      costs: [],
      totalApproxG: 0,
      totalFeeG: 0,
    }
  }

  const findings: LintFinding[] = []
  if (!hasDefaultExport) {
    findings.push({
      rule: 'noexport',
      severity: 'error',
      line: 1,
      col: 0,
      message: 'export default で関数をエクスポートしてください。',
    })
  }

  const calls: Array<{ node: any; parent: any; fn: any; loop: boolean }> = []
  const members: any[] = []
  const declarators: any[] = []
  const assigns: any[] = []
  const catchClauses: any[] = []
  const tryBlocks: any[] = []
  const prngDirectHits: any[] = []
  const forOfNodes: any[] = []

  const stack: Array<[any, any, string | null, any, boolean]> = [[ast, null, null, null, false]]
  while (stack.length > 0) {
    const [node, parent, _key, fn, loop] = stack.pop()!
    if (node.type === 'CallExpression') {
      calls.push({ node, parent, fn, loop })
      const callee = node.callee
      if (
        callee?.type === 'MemberExpression' &&
        callee.object?.type === 'Identifier' &&
        callee.object.name === 'Math' &&
        propName(callee) === 'pow' &&
        node.arguments.length === 2 &&
        node.arguments[0]?.type === 'Literal' &&
        node.arguments[0].value === 2 &&
        node.arguments[1]?.type === 'Literal' &&
        node.arguments[1].value === 32
      ) {
        prngDirectHits.push(node)
      } else if (callee?.type === 'MemberExpression' && DATE_SUBMS_METHODS.has(propName(callee) ?? '')) {
        prngDirectHits.push(node)
      }
    } else if (node.type === 'MemberExpression') {
      members.push(node)
      if (node.object?.type === 'Identifier' && node.object.name === 'Math' && propName(node) === 'imul') {
        prngDirectHits.push(node)
      }
    } else if (node.type === 'VariableDeclarator') {
      if (node.init) declarators.push(node)
      if (node.id?.type === 'ObjectPattern' && node.init?.type === 'Identifier' && node.init.name === 'Math') {
        for (const p of node.id.properties) {
          if (objKeyName(p) === 'imul') prngDirectHits.push(p.key ?? p)
        }
      }
    } else if (node.type === 'AssignmentExpression') {
      if (node.operator === '=' && node.left?.type === 'Identifier') assigns.push(node)
      if (node.operator === '^=' && isNonLiteralShift(node.right)) prngDirectHits.push(node)
    } else if (node.type === 'BinaryExpression') {
      if (
        (node.operator === '**' &&
          node.left?.type === 'Literal' &&
          node.left.value === 2 &&
          node.right?.type === 'Literal' &&
          node.right.value === 32) ||
        (node.operator === '^' && (isNonLiteralShift(node.left) || isNonLiteralShift(node.right))) ||
        (node.operator === '%' && isDateModPrng(node))
      ) {
        prngDirectHits.push(node)
      }
    } else if (node.type === 'Literal' && typeof node.value === 'number' && PRNG_CONSTANTS.has(node.value)) {
      prngDirectHits.push(node)
    } else if (node.type === 'ForOfStatement') {
      forOfNodes.push(node)
    } else if (node.type === 'CatchClause') {
      catchClauses.push(node)
    } else if (node.type === 'TryStatement' && node.block) {
      tryBlocks.push(node.block)
    }

    const curFn = FN_TYPES.has(node.type) ? node : fn
    const loopSet = LOOP_FIELDS[node.type]
    const isArrayLoopCall =
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      ARRAY_LOOP_METHODS.has(propName(node.callee) ?? '')

    const keys = Object.keys(node)
    for (let i = keys.length - 1; i >= 0; i--) {
      const k = keys[i]
      if (k === 'loc') continue
      const val = node[k]
      const childLoop = loop || (loopSet !== undefined && loopSet.has(k))
      if (Array.isArray(val)) {
        for (let j = val.length - 1; j >= 0; j--) {
          if (!isNode(val[j])) continue
          const cbLoop = childLoop || (isArrayLoopCall && k === 'arguments' && FN_TYPES.has(val[j].type))
          stack.push([val[j], node, k, curFn, cbLoop])
        }
      } else if (isNode(val)) {
        stack.push([val, node, k, curFn, childLoop])
      }
    }
  }

  const nozkAliases = new Set<string>(['nozk'])
  const svcAliases = new Map<string, string>()
  const methodAliases = new Map<string, { svc: string; method: string }>()
  const destructuredSvcs = new Set<string>()

  const isNozkObj = (n: any) => n?.type === 'Identifier' && nozkAliases.has(n.name)
  const resolveSvc = (n: any): string | null => {
    if (n?.type === 'MemberExpression' && isNozkObj(n.object)) return propName(n)
    if (n?.type === 'Identifier' && svcAliases.has(n.name)) return svcAliases.get(n.name)!
    return null
  }

  for (let pass = 0; pass < 3; pass++) {
    for (const d of declarators) {
      if (d.id.type === 'Identifier') {
        if (isNozkObj(d.init)) nozkAliases.add(d.id.name)
        else {
          const s = resolveSvc(d.init)
          if (s) svcAliases.set(d.id.name, s)
        }
      } else if (d.id.type === 'ObjectPattern') {
        const fromNozk = isNozkObj(d.init)
        const svc = fromNozk ? null : resolveSvc(d.init)
        if (!fromNozk && !svc) continue
        for (const p of d.id.properties) {
          const k = objKeyName(p)
          if (!k) continue
          if (fromNozk) destructuredSvcs.add(k)
          const local = patternIdent(p.value)
          if (local) {
            if (fromNozk) svcAliases.set(local, k)
            else if (svc) methodAliases.set(local, { svc, method: k })
          }
        }
      }
    }
  }

  const nozkCalls: Array<{ node: any; parent: any; fn: any; loop: boolean; svc: string; method: string }> = []
  for (const c of calls) {
    const callee = c.node.callee
    if (callee.type === 'MemberExpression') {
      const m = propName(callee)
      const s = m ? resolveSvc(callee.object) : null
      if (s && m) nozkCalls.push({ ...c, svc: s, method: m })
    } else if (callee.type === 'Identifier' && methodAliases.has(callee.name)) {
      const hit = methodAliases.get(callee.name)!
      nozkCalls.push({ ...c, svc: hit.svc, method: hit.method })
    }
  }
  nozkCalls.sort((a, b) => a.node.start - b.node.start)

  const usedServicesSet = new Set<ServiceId>()
  for (const s of destructuredSvcs) if (s in SERVICES) usedServicesSet.add(s as ServiceId)
  for (const m of members) {
    if (isNozkObj(m.object)) {
      const s = propName(m)
      if (s && s in SERVICES) usedServicesSet.add(s as ServiceId)
    }
  }
  for (const c of nozkCalls) if (c.svc in SERVICES) usedServicesSet.add(c.svc as ServiceId)
  const usedServices = SERVICE_ORDER.filter((s) => usedServicesSet.has(s))

  const effectiveDeclared = declaredServices ?? usedServices
  const declaredSet = new Set(effectiveDeclared)
  for (const s of usedServices) {
    if (!declaredSet.has(s)) {
      findings.push({
        rule: 'undeclared',
        severity: 'error',
        line: 1,
        col: 0,
        message: `nozk.${s} を呼び出していますが、設定の「使用するサービス」に ${SERVICES[s].label} がありません。`,
      })
    }
  }
  if (
    lintCtx?.trigger === 'corp.called' &&
    effectiveDeclared.some((s) => CALLED_FORBIDDEN_SERVICES.includes(s))
  ) {
    findings.push({
      rule: 'called_services',
      severity: 'error',
      line: 1,
      col: 0,
      message: '他の法人から呼ばれる関数では、払い出し・放送・申し出・Allay を使えません',
    })
  }
  if (declaredServices) {
    for (const s of declaredServices) {
      if (!usedServicesSet.has(s)) {
        findings.push({
          rule: 'unused',
          severity: 'info',
          line: 1,
          col: 0,
          message: `設定の「使用するサービス」にある ${SERVICES[s].label} はコード内で使われていません。`,
        })
      }
    }
  }

  const bindings = new Map<string, any[]>()
  const addBind = (name: string, expr: any) => {
    if (!expr) return
    if (!bindings.has(name)) bindings.set(name, [])
    bindings.get(name)!.push(expr)
  }
  for (const d of declarators) if (d.id.type === 'Identifier') addBind(d.id.name, d.init)
  for (const a of assigns) addBind(a.left.name, a.right)

  const defaultExport = findDefaultExport(ast)
  const eventInfo = (() => {
    if (!defaultExport?.fn) return null
    const info = { name: null as string | null, members: new Set<string>(), ids: new Set<string>(), customers: new Set<string>() }
    const harvestPattern = (pat: any) => {
      for (const p of pat.properties) {
        if (p.type === 'RestElement') {
          if (p.argument?.type === 'Identifier') info.members.add(p.argument.name)
          continue
        }
        const local = patternIdent(p.value)
        if (local) {
          info.members.add(local)
          const k = objKeyName(p)
          if (k === 'id') info.ids.add(local)
          if (k === 'customer') info.customers.add(local)
        }
      }
    }
    const p0 = defaultExport.fn.params[0]
    if (p0) {
      const target = p0.type === 'AssignmentPattern' ? p0.left : p0
      if (target.type === 'Identifier') info.name = target.name
      else if (target.type === 'ObjectPattern') harvestPattern(target)
    }
    if (info.name) {
      for (const d of declarators) {
        if (d.id.type === 'ObjectPattern' && d.init?.type === 'Identifier' && d.init.name === info.name) {
          harvestPattern(d.id)
        }
      }
    }
    return info
  })()

  // Pseudo-random detection (direct PRNG hits + event.id numeric extraction dataflow)
  const prngHits = [...prngDirectHits]
  if (eventInfo) {
    const dfBindings = new Map<string, any[]>()
    for (const [k, v] of bindings) dfBindings.set(k, [...v])
    const addDfBind = (pat: any, val: any) => {
      const name = patternIdent(pat)
      if (!name || !val || val.type === 'SpreadElement') return
      if (!dfBindings.has(name)) dfBindings.set(name, [])
      dfBindings.get(name)!.push(val)
    }
    for (const c of calls) {
      if (c.node.callee?.type === 'MemberExpression') {
        for (const arg of c.node.arguments) {
          if (FN_TYPES.has(arg?.type)) {
            for (const p of arg.params) addDfBind(p, c.node.callee.object)
          }
        }
      } else if (isArrayFromCallee(c.node.callee) && c.node.arguments[0] && FN_TYPES.has(c.node.arguments[1]?.type)) {
        for (const p of c.node.arguments[1].params) addDfBind(p, c.node.arguments[0])
      }
    }
    for (const fo of forOfNodes) {
      const lhs = fo.left?.type === 'VariableDeclaration' ? fo.left.declarations[0]?.id : fo.left
      addDfBind(lhs, fo.right)
    }

    const reachesEventObj = (n: any, depth: number, seen: Set<string>): boolean => {
      if (n?.type !== 'Identifier') return false
      if (n.name === eventInfo.name) return true
      if (depth >= 3 || seen.has(n.name) || !dfBindings.has(n.name)) return false
      seen.add(n.name)
      return dfBindings.get(n.name)!.some((b) => reachesEventObj(b, depth + 1, seen))
    }

    const reachesEventId = (root: any): boolean => {
      const q: Array<[any, number]> = [[root, 0]]
      const seen = new Set<string>()
      let budget = 20000
      while (q.length > 0 && --budget > 0) {
        const [g, depth] = q.pop()!
        if (!g) continue
        const push = (x: any) => { if (x) q.push([x, depth]) }
        switch (g.type) {
          case 'Identifier':
            if (eventInfo.ids.has(g.name)) return true
            if (depth < 3 && dfBindings.has(g.name) && !seen.has(g.name)) {
              seen.add(g.name)
              for (const b of dfBindings.get(g.name)!) q.push([b, depth + 1])
            }
            break
          case 'MemberExpression':
            if (propName(g) === 'id' && reachesEventObj(g.object, 0, new Set())) return true
            if (g.computed) push(g.object)
            break
          case 'CallExpression': {
            const cal = g.callee
            if (cal?.type === 'MemberExpression' && !cal.computed && STR_PASSTHROUGH_METHODS.has(propName(cal) ?? '')) {
              push(cal.object)
              if (propName(cal) === 'concat') for (const a of g.arguments) push(a)
            } else if ((cal?.type === 'Identifier' && cal.name === 'String') || isArrayFromCallee(cal)) {
              push(g.arguments[0])
            }
            break
          }
          case 'BinaryExpression':
            if (g.operator === '+') {
              push(g.left)
              push(g.right)
            }
            break
          case 'LogicalExpression':
            push(g.left)
            push(g.right)
            break
          case 'ConditionalExpression':
            push(g.consequent)
            push(g.alternate)
            break
          case 'TemplateLiteral':
            for (const ex of g.expressions) push(ex)
            break
          case 'ArrayExpression':
            for (const el of g.elements) push(el)
            break
          case 'SpreadElement':
          case 'ChainExpression':
            push(g.type === 'SpreadElement' ? g.argument : g.expression)
            break
          case 'AssignmentExpression':
            if (g.operator === '=') push(g.right)
            break
          case 'SequenceExpression':
            push(g.expressions[g.expressions.length - 1])
            break
        }
      }
      return false
    }

    for (const c of calls) {
      const cal = c.node.callee
      let target: any = null
      if (cal?.type === 'MemberExpression' && CHAR_CODE_METHODS.has(propName(cal) ?? '')) target = cal.object
      else if (isParseNumCallee(cal)) target = c.node.arguments[0] ?? null
      if (!target || target.type === 'SpreadElement') continue
      if (reachesEventId(target)) prngHits.push(cal)
    }
  }

  if (prngHits.length > 0) {
    const first = prngHits.reduce((a, b) => (b.start < a.start ? b : a))
    const usesPayouts = usedServicesSet.has('payouts') || declaredSet.has('payouts')
    const sev: LintSeverity = lintCtx?.casinoLicensed ? 'risk' : usesPayouts ? 'error' : 'risk'
    const msg = lintCtx?.casinoLicensed
      ? '乱数を生成する処理があります。'
      : usesPayouts
        ? '乱数を生成する処理と払い出しを組み合わせた関数は、賭場の許可がある法人だけが公開できます。'
        : '乱数を生成する処理があります。払い出しと組み合わせた関数は、賭場の許可がある法人だけが公開できます。'
    findings.push({
      rule: 'pseudo_random',
      severity: sev,
      line: first.loc?.start?.line ?? 1,
      col: first.loc?.start?.column ?? 0,
      message: msg,
    })
  }

  const walkExprChildren = (node: any, cb: (child: any) => void) => {
    for (const k of Object.keys(node)) {
      if (k === 'loc') continue
      if (k === 'property' && node.type === 'MemberExpression' && !node.computed) continue
      if (k === 'key' && !node.computed && (node.type === 'Property' || node.type === 'PropertyDefinition' || node.type === 'MethodDefinition'))
        continue
      const v = node[k]
      if (Array.isArray(v)) {
        for (const item of v) if (isNode(item)) cb(item)
      } else if (isNode(v)) cb(v)
    }
  }

  const exprReaches = (root: any, match: (n: any) => boolean, stopAt?: (n: any) => boolean): boolean => {
    const q: Array<[any, number]> = [[root, 0]]
    const seen = new Set<string>()
    let budget = 50000
    while (q.length > 0 && --budget > 0) {
      const [cur, depth] = q.pop()!
      if (match(cur)) return true
      if (stopAt && stopAt(cur)) continue
      if (cur.type === 'Identifier' && depth < 3 && bindings.has(cur.name) && !seen.has(cur.name)) {
        seen.add(cur.name)
        for (const b of bindings.get(cur.name)!) q.push([b, depth + 1])
      }
      walkExprChildren(cur, (ch) => q.push([ch, depth]))
    }
    return false
  }

  const isConstantStringExpr = (root: any): boolean => {
    const q: Array<[any, number]> = [[root, 0]]
    const seen = new Set<string>()
    let lits = 0
    while (q.length > 0) {
      const [cur, depth] = q.pop()!
      if (cur.type === 'Literal' && !cur.regex) lits++
      else if (cur.type === 'TemplateLiteral' && cur.expressions.length === 0) lits++
      else if (cur.type === 'Identifier' && depth < 3 && bindings.has(cur.name)) {
        if (seen.has(cur.name)) continue
        seen.add(cur.name)
        for (const b of bindings.get(cur.name)!) q.push([b, depth + 1])
      } else return false
    }
    return lits > 0
  }

  const resolveObjArg = (arg: any): any | null => {
    if (!arg) return null
    if (arg.type === 'ObjectExpression') return arg
    if (arg.type === 'Identifier' && bindings.has(arg.name)) {
      const list = bindings.get(arg.name)!
      if (list.length === 1 && list[0].type === 'ObjectExpression') return list[0]
    }
    return null
  }

  const findProp = (obj: any, name: string): { found: any | null; unknown: boolean } => {
    let found: any | null = null
    let unknown = false
    for (const p of obj.properties) {
      const k = objKeyName(p)
      if (k === null) unknown = true
      else if (k === name) found = p
    }
    return { found, unknown }
  }

  const isMathCall = (node: any, method: string) =>
    node?.type === 'CallExpression' &&
    node.callee?.type === 'MemberExpression' &&
    node.callee.object?.type === 'Identifier' &&
    node.callee.object.name === 'Math' &&
    propName(node.callee) === method

  if (eventInfo) {
    const isCustomerIdExpr = (expr: any, depth = 0): boolean => {
      if (!expr || depth > 3) return false
      if (expr.type === 'MemberExpression' && propName(expr) === 'id') {
        const obj = expr.object
        if (obj.type === 'MemberExpression' && propName(obj) === 'customer' && obj.object?.type === 'Identifier' && obj.object.name === eventInfo.name)
          return true
        if (obj.type === 'Identifier' && eventInfo.customers.has(obj.name)) return true
      }
      if (expr.type === 'Identifier' && bindings.has(expr.name) && bindings.get(expr.name)!.length === 1) {
        return isCustomerIdExpr(bindings.get(expr.name)![0], depth + 1)
      }
      return false
    }
    let bellCount = 0
    for (const c of nozkCalls) {
      if (c.svc !== 'bell' || c.method !== 'send') continue
      const obj = resolveObjArg(c.node.arguments[0])
      const toProp = obj ? findProp(obj, 'to').found : null
      if (toProp && isCustomerIdExpr(toProp.value)) {
        if (c.loop || ++bellCount > DEFAULT_LIMITS.bell_receipts_per_payment) {
          findings.push({
            rule: 'bell_quota',
            severity: 'risk',
            line: c.node.loc.start.line,
            col: c.node.loc.start.column,
            message: `支払い者本人への通知は1回の支払いにつき ${DEFAULT_LIMITS.bell_receipts_per_payment} 通まで上限除外枠です。超えた分は1日 ${DEFAULT_LIMITS.bell_per_customer_daily} 通の上限に含まれます。`,
          })
          break
        }
      }
    }
  }

  const menusDisallowed = Boolean(lintCtx?.trigger && !TRIGGERS[lintCtx.trigger].canOpenMenu)

  for (const c of nozkCalls) {
    const loc = c.node.callee.loc.start
    if (c.loop) {
      findings.push({
        rule: 'loop',
        severity: 'risk',
        line: loc.line,
        col: loc.column,
        message: `ループ内で nozk.${c.svc}.${c.method} を呼び出しています。呼び出し回数上限（50回）と燃料消費に注意してください。`,
      })
      if (c.svc === 'horn' && c.method === 'send') {
        findings.push({
          rule: 'horn_loop',
          severity: 'risk',
          line: loc.line,
          col: loc.column,
          message: '放送は1日3回までです。ループ内で呼び出すと上限に達するおそれがあります。',
        })
      }
    }
    if (menusDisallowed && c.svc === 'menus' && c.method === 'open') {
      findings.push({
        rule: 'menus_open',
        severity: 'risk',
        line: loc.line,
        col: loc.column,
        message:
          'このトリガーで動く関数から nozk.menus.open を呼んでも、メニューは顧客に表示されません(not_now エラーになるか、受け付けても開きません)。メニューを開けるのは、メニューのクリック・フォームの送信・決済端末の支払いで動く関数だけです。',
      })
    }
    if (c.parent?.type === 'ExpressionStatement') {
      findings.push({
        rule: 'swallow',
        severity: 'risk',
        line: loc.line,
        col: loc.column,
        message: 'await がないため、呼び出しが失敗してもエラーを検知できません。',
      })
    }
    if (c.svc === 'horn' && c.method === 'send') {
      const t = c.node.arguments[0]
      if (!t || (t.type === 'Literal' && typeof t.value === 'string' && !t.value.trim())) {
        findings.push({
          rule: 'horn_template',
          severity: 'error',
          line: loc.line,
          col: loc.column,
          message: '放送テンプレートが選ばれていません。Nozk で審査済みのテンプレを「お店の設定」に登録して選んでください。',
        })
      }
    }
    if (c.svc === 'bell' && c.method === 'send') {
      const obj = resolveObjArg(c.node.arguments[0])
      const txtProp = obj ? findProp(obj, 'text').found : null
      if (txtProp?.value?.type === 'Literal' && typeof txtProp.value.value === 'string') {
        const clean = sanitizeBellText(txtProp.value.value)
        if (!clean) {
          findings.push({ rule: 'bell_text', severity: 'error', line: txtProp.value.loc.start.line, col: txtProp.value.loc.start.column, message: '通知の文面が空です。' })
        } else if ([...clean].length > DEFAULT_LIMITS.bell_text_max) {
          findings.push({ rule: 'bell_text', severity: 'error', line: txtProp.value.loc.start.line, col: txtProp.value.loc.start.column, message: `通知文面が80文字を超えています（${[...clean].length}文字）。` })
        } else if (hasForbiddenBellUrl(clean)) {
          findings.push({ rule: 'bell_text', severity: 'error', line: txtProp.value.loc.start.line, col: txtProp.value.loc.start.column, message: '通知文面にURLやドメイン形式の文字列は含められません。' })
        }
      }
    }
    if (c.svc === 'allay' && c.method === 'call') {
      const inTry = tryBlocks.some((b) => b.start <= c.node.start && c.node.end <= b.end)
      if (!inTry) {
        findings.push({
          rule: 'allay_try',
          severity: 'risk',
          line: loc.line,
          col: loc.column,
          message: 'nozk.allay.call は try で囲んでください。呼び出した関数が失敗すると、この実行も失敗して終わります。',
        })
      }
    }
    if (
      ((c.svc === 'payouts' || c.svc === 'offers') && c.method === 'create') ||
      (c.svc === 'allay' && c.method === 'call')
    ) {
      const keyMsgs =
        c.svc === 'offers'
          ? {
              missing: 'key が指定されていません。申し出には key が必須のため、実行時に bad_args エラーになります。',
              constant: 'key が固定値のため、2回目以降の申し出は送られず、1回目の結果が返ります。key には event.id を含めてください。',
              noId: 'key に event.id が含まれていないため、同じイベントで申し出が二重に送られるおそれがあります。',
            }
          : c.svc === 'allay'
            ? {
                missing: 'key が指定されていません。呼び出しには key が必須のため、実行時に bad_args エラーになります。',
                constant: 'key が固定値のため、2回目以降の呼び出しは実行されず、1回目の結果が返ります。key には event.id を含めてください。',
                noId: 'key に event.id が含まれていないため、別のイベントの呼び出しに1回目の結果が返るか、同じイベントで二重に実行されるおそれがあります。',
              }
            : {
                missing: 'key が指定されていません。払い出しには重複防止の key が必須です。',
                constant: 'key が固定値のため、2回目以降の払い出しがスキップされます。event.id を含めてください。',
                noId: 'key に event.id が含まれていないため、二重払い出しのおそれがあります。',
              }
      const obj = resolveObjArg(c.node.arguments[0])
      if (obj) {
        const kProp = findProp(obj, 'key')
        if (!kProp.found && !kProp.unknown) {
          findings.push({
            rule: 'key',
            severity: 'risk',
            line: loc.line,
            col: loc.column,
            message: keyMsgs.missing,
          })
        } else if (kProp.found) {
          const kv = kProp.found.value
          if (isConstantStringExpr(kv)) {
            findings.push({
              rule: 'key',
              severity: 'risk',
              line: kv.loc.start.line,
              col: kv.loc.start.column,
              message: keyMsgs.constant,
            })
          } else if (
            eventInfo &&
            !exprReaches(
              kv,
              (n) =>
                (n.type === 'MemberExpression' &&
                  eventInfo.name !== null &&
                  n.object?.type === 'Identifier' &&
                  n.object.name === eventInfo.name &&
                  propName(n) === 'id') ||
                (n.type === 'Identifier' && eventInfo.ids.has(n.name)),
            )
          ) {
            findings.push({
              rule: 'key',
              severity: 'risk',
              line: kv.loc.start.line,
              col: kv.loc.start.column,
              message: keyMsgs.noId,
            })
          }
        }
        if (c.svc === 'payouts') {
          const amtProp = findProp(obj, 'amount').found
          if (
            amtProp &&
            eventInfo &&
            exprReaches(
              amtProp.value,
              (n) => n.type === 'Identifier' && (n.name === eventInfo.name || eventInfo.members.has(n.name)),
              (n) => isMathCall(n, 'min'),
            )
          ) {
            findings.push({
              rule: 'amount',
              severity: 'risk',
              line: amtProp.value.loc.start.line,
              col: amtProp.value.loc.start.column,
              message: 'イベントの値から計算した金額を上限チェックなしで渡しています。Math.min で上限を設定してください。',
            })
          }
        }
      }
    }
  }

  const chestGets = new Map<string, any[]>()
  for (const c of nozkCalls) {
    if (c.svc === 'chest' && c.method === 'get' && c.node.arguments[0]) {
      const slice = source.slice(c.node.arguments[0].start, c.node.arguments[0].end)
      if (!chestGets.has(slice)) chestGets.set(slice, [])
      chestGets.get(slice)!.push(c)
    }
  }
  const pushedArrays = new Map<string, number>()
  for (const c of calls) {
    if (c.node.callee?.type === 'MemberExpression' && c.node.callee.object?.type === 'Identifier' && propName(c.node.callee) === 'push') {
      const arrName = c.node.callee.object.name
      if (!pushedArrays.has(arrName) || pushedArrays.get(arrName)! > c.node.start) {
        pushedArrays.set(arrName, c.node.start)
      }
    }
  }
  for (const c of nozkCalls) {
    if (c.svc === 'chest' && c.method === 'set') {
      if (c.node.arguments[0]) {
        const slice = source.slice(c.node.arguments[0].start, c.node.arguments[0].end)
        const priorGet = chestGets.get(slice)?.find((g) => g.fn === c.fn && g.node.start < c.node.start)
        if (priorGet) {
          findings.push({
            rule: 'rmw',
            severity: 'risk',
            line: c.node.callee.loc.start.line,
            col: c.node.callee.loc.start.column,
            message: `${priorGet.node.loc.start.line}行目で読み取ったキーに上書きしています。数値の加算には nozk.chest.incr を使用してください。`,
          })
        }
      }
      const valArg = c.node.arguments[1]
      if (valArg?.type === 'Identifier' && pushedArrays.has(valArg.name) && pushedArrays.get(valArg.name)! < c.node.start) {
        findings.push({
          rule: 'accumulate',
          severity: 'risk',
          line: valArg.loc.start.line,
          col: valArg.loc.start.column,
          message: '要素を追加し続ける配列を保存しています。32KB上限を超えるおそれがあります。',
        })
      }
    }
  }

  for (const m of members) {
    if (m.object?.type === 'Identifier' && m.object.name === 'Math' && propName(m) === 'random') {
      findings.push({
        rule: 'random',
        severity: 'risk',
        line: m.loc.start.line,
        col: m.loc.start.column,
        message: 'Math.random は使用できません（実行時に no_random エラーになります）。',
      })
    }
  }
  for (const d of declarators) {
    if (d.id?.type === 'ObjectPattern' && d.init?.type === 'Identifier' && d.init.name === 'Math') {
      for (const p of d.id.properties) {
        if (objKeyName(p) === 'random') {
          const loc = (p.key ?? p).loc?.start
          findings.push({
            rule: 'random',
            severity: 'risk',
            line: loc?.line ?? 1,
            col: loc?.column ?? 0,
            message: 'Math.random は使用できません（実行時に no_random エラーになります）。',
          })
        }
      }
    }
  }

  // Catch clause checks
  for (const cc of catchClauses) {
    if (cc.body?.body?.length === 0) {
      findings.push({
        rule: 'swallow',
        severity: 'risk',
        line: cc.loc.start.line,
        col: cc.loc.start.column,
        message: 'catch ブロックが空のため、エラーが実行ログに記録されず自動再試行も効きません。',
      })
    } else {
      let hasThrow = false
      const s2: any[] = [cc.body]
      while (s2.length > 0) {
        const cur = s2.pop()!
        if (cur.type === 'ThrowStatement') {
          hasThrow = true
          break
        }
        for (const k of Object.keys(cur)) {
          if (k === 'loc') continue
          const ch = cur[k]
          if (Array.isArray(ch)) for (const x of ch) { if (isNode(x)) s2.push(x) }
          else if (isNode(ch)) s2.push(ch)
        }
      }
      if (!hasThrow) {
        findings.push({
          rule: 'retry_swallow',
          severity: 'info',
          line: cc.loc.start.line,
          col: cc.loc.start.column,
          message: 'catch 内で想定外エラーを再スロー(throw)しないと、燃料切れ(fuel_empty)時の自動リトライが効かなくなります。',
        })
      }
    }
  }

  const CHARGE_METHODS: Record<string, Record<string, number>> = {
    chest: { get: 0, set: 1, incr: 1, delete: 0 },
    payouts: { create: 1 },
    bell: { send: 1 },
    attrs: { get: 0, set: 1, incr: 1 },
    offers: { create: 0 },
    horn: { send: 1 },
    menus: { open: 1 },
    allay: { call: 1 },
  }
  const counts: Record<ServiceId, { calls: number; charged: number; loop: boolean }> = {
    chest: { calls: 0, charged: 0, loop: false },
    payouts: { calls: 0, charged: 0, loop: false },
    bell: { calls: 0, charged: 0, loop: false },
    attrs: { calls: 0, charged: 0, loop: false },
    market: { calls: 0, charged: 0, loop: false },
    offers: { calls: 0, charged: 0, loop: false },
    horn: { calls: 0, charged: 0, loop: false },
    menus: { calls: 0, charged: 0, loop: false },
    allay: { calls: 0, charged: 0, loop: false },
  }

  const marketFuel = {
    REDSTONE: { calls: 0, units: 0, loop: false },
    IRON_INGOT: { calls: 0, units: 0, loop: false },
  }
  if (lintCtx?.trigger && TRIGGERS[lintCtx.trigger].eventFuelIron > 0) {
    marketFuel.IRON_INGOT.calls += 1
    marketFuel.IRON_INGOT.units += TRIGGERS[lintCtx.trigger].eventFuelIron
  }

  let totalApiCallsStatic = 0
  let hasLoopCalls = false
  for (const c of nozkCalls) {
    if (!(c.svc in counts)) continue
    const svc = c.svc as ServiceId
    totalApiCallsStatic++
    if (svc === 'market') {
      const mf = (MARKET_METHOD_FUEL as Record<string, (typeof MARKET_METHOD_FUEL)['get']>)[c.method]
      if (mf) {
        if (c.loop) {
          marketFuel[mf.itemKey].loop = true
          hasLoopCalls = true
        } else {
          marketFuel[mf.itemKey].calls += 1
          marketFuel[mf.itemKey].units += mf.units
        }
      }
      continue
    }
    const u = CHARGE_METHODS[svc]?.[c.method] ?? 0
    if (c.loop) {
      counts[svc].loop = true
      hasLoopCalls = true
    } else {
      counts[svc].calls += 1
      counts[svc].charged += u
    }
  }

  const costs: CostBreakdownItem[] = [
    {
      service: 'crafter',
      label: '関数実行 (Crafter)',
      itemJa: CRAFTER_FUEL.itemJa,
      calls: 1,
      inLoop: false,
      itemUnits: CRAFTER_FUEL.unitsPerRun,
      feeG: 0,
      approxG: CRAFTER_FUEL.unitsPerRun * CRAFTER_FUEL.approxGPerItem,
    },
  ]

  for (const svcId of SERVICE_ORDER) {
    if (svcId === 'market') {
      if (marketFuel.REDSTONE.units > 0 || marketFuel.REDSTONE.loop) {
        costs.push({
          service: 'market',
          label: '市場価格 (Spyglass)',
          itemJa: 'レッドストーン',
          calls: marketFuel.REDSTONE.calls,
          inLoop: marketFuel.REDSTONE.loop,
          itemUnits: marketFuel.REDSTONE.units,
          feeG: 0,
          approxG: marketFuel.REDSTONE.units * 16,
        })
      }
      if (marketFuel.IRON_INGOT.units > 0 || marketFuel.IRON_INGOT.loop) {
        costs.push({
          service: 'market',
          label: 'オークション・布告 (Spyglass)',
          itemJa: '鉄インゴット',
          calls: marketFuel.IRON_INGOT.calls,
          inLoop: marketFuel.IRON_INGOT.loop,
          itemUnits: marketFuel.IRON_INGOT.units,
          feeG: 0,
          approxG: marketFuel.IRON_INGOT.units * 25,
        })
      }
      continue
    }
    const entry = counts[svcId]
    if (entry.charged > 0 || (entry.loop && SERVICES[svcId].unitsPerUse + SERVICES[svcId].feeG > 0)) {
      const spec = SERVICES[svcId]
      const units = entry.charged * spec.unitsPerUse
      const feeG = entry.charged * spec.feeG
      const approxG = svcId === 'payouts' ? feeG : units * spec.approxGPerItem
      costs.push({
        service: svcId,
        label: `${spec.friendlyLabel} (${spec.label})`,
        itemJa: spec.fuelItemJa,
        calls: entry.charged,
        inLoop: entry.loop,
        itemUnits: units,
        feeG,
        approxG,
      })
    }
  }

  const totalApproxG = costs.reduce((acc, c) => acc + c.approxG, 0)
  const totalFeeG = costs.reduce((acc, c) => acc + c.feeG, 0)

  return {
    findings,
    usedServices,
    totalApiCallsStatic,
    hasLoopCalls,
    costs,
    totalApproxG,
    totalFeeG,
  }
}
