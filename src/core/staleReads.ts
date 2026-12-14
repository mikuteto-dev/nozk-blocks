import { getActiveStmtRoots, getChildStmtLists, type BlockProgram, type ExprNode, type StmtNode } from './ir'

const EXCLUSIVE_KINDS = new Set(['if_stmt', 'first_visit', 'time_window', 'stamp_card'])

interface Visit {
  stmt: StmtNode
  order: number
  path: Array<{ blockId: string; kind: StmtNode['kind']; slot: string }>
}

export interface StaleRead {
  blockId: string
  label: string
  writerId: string
}

function readKeys(expr: ExprNode | undefined, out: Set<string>): void {
  if (!expr) return
  switch (expr.kind) {
    case 'attr_get':
      if (!expr.customCustomer) out.add(`attr:${expr.attr}`)
      readKeys(expr.fallback, out)
      return
    case 'record_get':
      out.add(`rec:${expr.scope}:${expr.name}`)
      readKeys(expr.fallback, out)
      return
    default:
      for (const v of Object.values(expr)) {
        if (v && typeof v === 'object') {
          if (Array.isArray(v)) {
            v.forEach((x) => {
              if (x && typeof x === 'object') {
                if ('kind' in x) readKeys(x as ExprNode, out)
                else if ('value' in x && x.value && typeof x.value === 'object' && 'kind' in x.value) {
                  readKeys(x.value as ExprNode, out)
                }
              }
            })
          } else if ('kind' in v) readKeys(v as ExprNode, out)
        }
      }
  }
}

function writeKeys(stmt: StmtNode): string[] {
  switch (stmt.kind) {
    case 'attr_incr':
    case 'attr_set':
      return stmt.customCustomer ? [] : [`attr:${stmt.attr}`]
    case 'rank_up_check':
      return [`attr:${stmt.attr}`]
    case 'record_incr':
    case 'record_set':
    case 'record_delete':
      return [`rec:${stmt.scope}:${stmt.name}`]
    case 'stamp_card':
    case 'first_visit':
      return [`rec:customer:${stmt.recordName}`]
    default:
      return []
  }
}

function messageReads(stmt: StmtNode): Set<string> {
  const out = new Set<string>()
  if (stmt.kind === 'bell_send') stmt.parts.forEach((p) => readKeys(p, out))
  if (stmt.kind === 'horn_send') Object.values(stmt.values).forEach((v) => readKeys(v, out))
  if (stmt.kind === 'menu_open') {
    stmt.values.forEach((v) => readKeys(v.value, out))
    stmt.buttons.forEach((b) => {
      readKeys(b.amount, out)
      readKeys(b.hidden, out)
    })
  }
  return out
}

function exclusive(a: Visit, b: Visit): boolean {
  const n = Math.min(a.path.length, b.path.length)
  for (let i = 0; i < n; i++) {
    const pa = a.path[i]
    const pb = b.path[i]
    if (pa.blockId !== pb.blockId) return false
    if (pa.slot !== pb.slot) return EXCLUSIVE_KINDS.has(pa.kind)
  }
  return false
}

export function findStaleReads(
  program: BlockProgram,
  labelFor: (key: string) => string,
): StaleRead[] {
  const out: StaleRead[] = []
  for (const root of getActiveStmtRoots(program)) {
    const visits: Visit[] = []
    let order = 0
    const walk = (list: StmtNode[], path: Visit['path']) => {
      for (const s of list) {
        visits.push({ stmt: s, order: order++, path })
        for (const ch of getChildStmtLists(s)) {
          walk(ch.list, [...path, { blockId: s.id, kind: s.kind, slot: ch.slotKey }])
        }
      }
    }
    walk(root, [])

    for (const v of visits) {
      const reads = messageReads(v.stmt)
      if (reads.size === 0) continue
      for (const w of visits) {
        if (w.order <= v.order || exclusive(v, w)) continue
        const hit = writeKeys(w.stmt).find((k) => reads.has(k))
        if (hit) {
          out.push({ blockId: v.stmt.id, label: labelFor(hit), writerId: w.stmt.id })
          break
        }
      }
    }
  }
  return out
}
