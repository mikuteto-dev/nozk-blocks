import {
  boolLit,
  EVENT_FIELD_META,
  evField,
  getActiveStmtRoots,
  getChildStmtLists,
  nextBlockId,
  numLit,
  strLit,
  type BlockProgram,
  type EventFieldKind,
  type ExprNode,
  type StmtNode,
} from './ir'
import type { AllEventType } from './nozkSpec'

export type BlockCategory =
  | 'payout'
  | 'memo'
  | 'member'
  | 'notice'
  | 'control'
  | 'variable'
  | 'payment'
  | 'operator'
  | 'advanced'

export interface CategoryMeta {
  id: BlockCategory
  label: string
  /** Scratch と同じ 3 段階（地・プルダウン等・縁と空き穴） */
  color: string
  color2: string
  color3: string
  /** かんたんモードでも表示するか */
  easyVisible: boolean
}

// 色は Scratch 3 のカテゴリ色をそのまま使う
export const CATEGORIES: CategoryMeta[] = [
  { id: 'payout', label: '還元', color: '#0FBD8C', color2: '#0DA57A', color3: '#0B8E69', easyVisible: true },
  { id: 'memo', label: 'メモ', color: '#FF661A', color2: '#FF5500', color3: '#E64D00', easyVisible: true },
  { id: 'member', label: '会員名簿', color: '#9966FF', color2: '#855CD6', color3: '#774DCB', easyVisible: true },
  { id: 'notice', label: '通知', color: '#CF63CF', color2: '#C94FC9', color3: '#BD42BD', easyVisible: true },
  { id: 'control', label: '制御', color: '#FFAB19', color2: '#EC9C13', color3: '#CF8B17', easyVisible: true },
  { id: 'payment', label: '調べる', color: '#5CB1D6', color2: '#47A8D1', color3: '#2E8EB8', easyVisible: true },
  { id: 'operator', label: '演算', color: '#59C059', color2: '#46B946', color3: '#389438', easyVisible: true },
  { id: 'variable', label: '変数', color: '#FF8C1A', color2: '#FF8000', color3: '#DB6E00', easyVisible: true },
  { id: 'advanced', label: 'JS', color: '#FF6680', color2: '#FF4D6A', color3: '#FF3355', easyVisible: false },
]

export const EVENT_COLORS = { color: '#FFBF00', color2: '#E6AC00', color3: '#CC9900' }

export interface PaletteTemplate {
  id: string
  category: BlockCategory
  tier: 'easy' | 'all'
  title: string
  hint?: string
  needsCustomer?: boolean
  needsAmount?: boolean
  forbiddenOnCalled?: boolean
  easyOnCalled?: boolean
  create: () => StmtNode
}

export function plainTitle(title: string): string {
  return title.replace(/\{\}/g, '□')
}

export function titleSegments(title: string): string[] {
  return title.split('{}')
}

export function categoryForStmt(stmt: StmtNode): BlockCategory {
  switch (stmt.kind) {
    case 'cashback_pct':
    case 'payout':
    case 'offer_create':
      return 'payout'
    case 'stamp_card':
    case 'record_incr':
    case 'record_set':
    case 'record_delete':
    case 'first_visit':
      return 'memo'
    case 'attr_incr':
    case 'attr_set':
    case 'rank_up_check':
      return 'member'
    case 'bell_send':
    case 'menu_open':
    case 'horn_send':
    case 'allay_call':
    case 'log_stmt':
      return 'notice'
    case 'time_window':
    case 'if_stmt':
    case 'safe_try':
    case 'return_stmt':
    case 'throw_error':
    case 'loop_ctrl':
    case 'repeat_n':
    case 'for_of':
      return 'control'
    case 'var_decl':
    case 'var_assign':
    case 'var_change':
    case 'prop_set':
    case 'list_decl':
    case 'list_push':
    case 'list_insert_at':
    case 'list_delete_at':
    case 'list_clear':
    case 'list_replace_at':
      return 'variable'
    default:
      return 'advanced'
  }
}

export function colorForCategory(id: BlockCategory): string {
  return categoryMeta(id).color
}

export function categoryMeta(id: BlockCategory): CategoryMeta {
  return CATEGORIES.find((c) => c.id === id) ?? CATEGORIES[CATEGORIES.length - 1]
}

/** 値ブロック（レポーター）のカテゴリ */
export function categoryForExpr(expr: ExprNode): BlockCategory {
  switch (expr.kind) {
    case 'event_field':
    case 'form_field':
    case 'arg_field':
    case 'market_call':
      return 'payment'
    case 'record_get':
    case 'stamp_metric':
      return 'memo'
    case 'attr_get':
      return 'member'
    case 'var_ref':
    case 'list_lit':
    case 'list_get':
    case 'list_length':
    case 'list_contains':
    case 'list_index_of':
    case 'list_filter':
    case 'list_map':
    case 'list_sort':
    case 'obj_lit':
    case 'prop_get':
      return 'variable'
    case 'chest_raw_get':
    case 'raw_js_expr':
    case 'null_lit':
      return 'advanced'
    default:
      return 'operator'
  }
}

export type ValueType = 'num' | 'text' | 'value' | 'bool' | 'any'

const CMP_OPS = new Set(['===', '!==', '>=', '<=', '>', '<', '&&', '||'])

export function exprOutputType(expr: ExprNode): ValueType {
  switch (expr.kind) {
    case 'num_lit':
    case 'stamp_metric':
    case 'math_fn':
    case 'parse_int':
    case 'list_length':
    case 'list_index_of':
      return 'num'
    case 'str_lit':
    case 'text_join':
    case 'str_slice':
      return 'text'
    case 'bool_lit':
    case 'is_multiple':
    case 'in_range':
    case 'is_null':
    case 'is_integer':
    case 'list_contains':
    case 'seq_includes':
      return 'bool'
    case 'event_field': {
      const m = EVENT_FIELD_META[expr.field]
      if (m?.isBool) return 'bool'
      return m?.isNumeric ? 'num' : 'text'
    }
    case 'form_field':
    case 'arg_field':
      return 'value'
    case 'prop_get':
      return expr.prop === 'length' ? 'num' : 'value'
    case 'binary':
      if (CMP_OPS.has(expr.op)) return 'bool'
      return expr.op === '??' ? 'value' : 'num'
    case 'unary':
      return expr.op === '!' ? 'bool' : 'num'
    case 'record_get':
    case 'attr_get':
    case 'var_ref':
    case 'list_lit':
    case 'list_get':
    case 'list_filter':
    case 'list_map':
    case 'list_sort':
    case 'obj_lit':
    case 'str_split':
    case 'market_call':
    case 'chest_raw_get':
      return 'value'
    default:
      return 'any'
  }
}

/** この穴（accept）にこの値をはめられるか */
export function slotAccepts(accept: ValueType, value: ValueType): boolean {
  if (accept === 'any' || value === 'any') return true
  if (accept === 'bool') return value === 'bool' || value === 'value'
  if (value === 'bool') return false
  if (accept === 'num') return value !== 'text'
  return true
}

export interface ReporterTemplate {
  id: string
  category: BlockCategory
  tier: 'easy' | 'all'
  label: string
  stampOnly?: boolean
  events?: AllEventType[]
  marketEasyOnSpyglass?: boolean
  easyOnCasino?: boolean
  easyOnCalled?: boolean
  create: () => ExprNode
}

const field = (f: EventFieldKind): ReporterTemplate => ({
  id: `rp_${f}`,
  category: 'payment',
  tier: EVENT_FIELD_META[f].easy ? 'easy' : 'all',
  label: EVENT_FIELD_META[f].shortLabel,
  events: EVENT_FIELD_META[f].events,
  create: () => evField(f),
})

const ALL_EVENT_FIELDS: EventFieldKind[] = [
  'amount',
  'net',
  'quantity',
  'unit_price',
  'item_name',
  'item_id',
  'item_count',
  'stock_remaining',
  'form_name',
  'menu_name',
  'button_key',
  'lot_id',
  'lot_buyout',
  'lot_start',
  'decree_title',
  'decree_item',
  'decree_quantity',
  'decree_reward',
  'offer_name',
  'offer_payout',
  'mandate_name',
  'mandate_amount',
  'mandate_total',
  'charge_amount',
  'charge_shortfall',
  'charged_total',
  'mandate_remaining',
  'mandate_reason',
  'caller_name',
  'caller_id',
  'called_fn',
  'called_args',
  'origin_by_customer',
  'origin_type',
  'customer_name',
  'terminal_name',
  'today_date',
  'jst_hour',
  'fee',
  'tax',
  'currency',
  'customer_id',
  'terminal_id',
  'shop_id',
  'shop_world',
  'shop_x',
  'shop_y',
  'shop_z',
  'shop_country',
  'stock_capacity',
  'item_renamed',
  'item_enchants',
  'form_id',
  'menu_id',
  'button_slot',
  'lot_ends_at',
  'lot_country',
  'decree_deadline',
  'decree_cap',
  'decree_source',
  'decree_id',
  'offer_id',
  'mandate_id',
  'mandate_every',
  'mandate_next',
  'charge_skipped',
  'event_id',
  'event_type',
  'created',
]

export const REPORTER_TEMPLATES: ReporterTemplate[] = [
  ...ALL_EVENT_FIELDS.map(field),
  {
    id: 'rp_arg_field',
    category: 'payment',
    tier: 'easy',
    events: ['corp.called'],
    label: '呼び出し引数',
    create: () => ({ kind: 'arg_field', key: 'n' }),
  },
  {
    id: 'rp_form_field',
    category: 'payment',
    tier: 'easy',
    label: 'フォーム項目',
    events: ['form.submitted'],
    create: () => ({ kind: 'form_field', key: 'item' }),
  },
  {
    id: 'rp_market_get',
    category: 'payment',
    tier: 'all',
    marketEasyOnSpyglass: true,
    label: '市場価格',
    create: () => ({ kind: 'market_call', method: 'get', item: strLit('diamond') }),
  },
  {
    id: 'rp_market_auction',
    category: 'payment',
    tier: 'all',
    marketEasyOnSpyglass: true,
    label: '出品詳細',
    create: () => ({ kind: 'market_call', method: 'auction', lotId: evField('lot_id') }),
  },
  {
    id: 'rp_market_history',
    category: 'payment',
    tier: 'all',
    marketEasyOnSpyglass: true,
    label: '過去の落札',
    create: () => ({ kind: 'market_call', method: 'auctionHistory', item: evField('item_id'), days: numLit(14) }),
  },
  {
    id: 'rp_market_auctions',
    category: 'payment',
    tier: 'all',
    label: '出品一覧',
    create: () => ({ kind: 'market_call', method: 'auctions', item: strLit('diamond') }),
  },
  {
    id: 'rp_market_decrees',
    category: 'payment',
    tier: 'all',
    label: '布告一覧',
    create: () => ({ kind: 'market_call', method: 'decrees' }),
  },

  { id: 'rp_memo_cust', category: 'memo', tier: 'easy', label: '客メモ', create: () => ({ kind: 'record_get', scope: 'customer', name: '回数' }) },
  {
    id: 'rp_memo_shop',
    category: 'memo',
    tier: 'easy',
    label: '店メモ',
    create: () => ({ kind: 'record_get', scope: 'shop', name: '設定', fallback: numLit(0) }),
  },
  { id: 'rp_stamp_cur', category: 'memo', tier: 'easy', label: 'いまのスタンプ数', stampOnly: true, create: () => ({ kind: 'stamp_metric', metric: 'current' }) },
  { id: 'rp_stamp_rem', category: 'memo', tier: 'easy', label: '満タンまでの残り', stampOnly: true, create: () => ({ kind: 'stamp_metric', metric: 'remaining' }) },

  { id: 'rp_attr', category: 'member', tier: 'easy', label: '名簿', create: () => ({ kind: 'attr_get', attr: 'spent' }) },
  { id: 'rp_var', category: 'variable', tier: 'easy', label: '変数', create: () => ({ kind: 'var_ref', name: 'ボーナス' }) },
  { id: 'rp_list_get', category: 'variable', tier: 'easy', label: '番目', create: () => ({ kind: 'list_get', name: 'リスト', index: numLit(1) }) },
  { id: 'rp_list_index_of', category: 'variable', tier: 'easy', label: '場所', create: () => ({ kind: 'list_index_of', name: 'リスト', item: strLit('りんご') }) },
  { id: 'rp_list_length', category: 'variable', tier: 'easy', label: '長さ', create: () => ({ kind: 'list_length', name: 'リスト' }) },
  { id: 'rp_list_contains', category: 'variable', tier: 'easy', label: '含まれる', create: () => ({ kind: 'list_contains', name: 'リスト', item: evField('customer_name') }) },
  { id: 'rp_list_lit', category: 'variable', tier: 'all', label: '空リスト []', create: () => ({ kind: 'list_lit', items: [] }) },
  {
    id: 'rp_list_filter',
    category: 'variable',
    tier: 'all',
    label: '絞り込み',
    create: () => ({
      kind: 'list_filter',
      list: { kind: 'var_ref', name: 'リスト' },
      itemVar: 'x',
      cond: { kind: 'binary', op: '<=', left: { kind: 'prop_get', target: { kind: 'var_ref', name: 'x' }, prop: 'max' }, right: numLit(1000) },
    }),
  },
  {
    id: 'rp_list_map',
    category: 'variable',
    tier: 'all',
    label: '各要素を変換',
    create: () => ({
      kind: 'list_map',
      list: { kind: 'var_ref', name: 'リスト' },
      itemVar: 'x',
      expr: { kind: 'prop_get', target: { kind: 'var_ref', name: 'x' }, prop: 'final_price' },
    }),
  },
  {
    id: 'rp_list_sort',
    category: 'variable',
    tier: 'all',
    label: '並べ替え',
    create: () => ({ kind: 'list_sort', list: { kind: 'var_ref', name: 'リスト' }, order: 'asc' }),
  },
  {
    id: 'rp_obj_lit',
    category: 'variable',
    tier: 'all',
    label: '辞書 {}',
    create: () => ({ kind: 'obj_lit', entries: [{ key: 'key', value: numLit(0) }] }),
  },
  {
    id: 'rp_prop_get',
    category: 'variable',
    tier: 'all',
    label: 'の項目',
    create: () => ({ kind: 'prop_get', target: { kind: 'var_ref', name: '辞書' }, prop: 'price' }),
  },

  { id: 'rp_add', category: 'operator', tier: 'easy', label: '＋', create: () => ({ kind: 'binary', op: '+', left: numLit(0), right: numLit(0) }) },
  { id: 'rp_sub', category: 'operator', tier: 'easy', label: '−', create: () => ({ kind: 'binary', op: '-', left: numLit(0), right: numLit(0) }) },
  { id: 'rp_mul', category: 'operator', tier: 'easy', label: '×', create: () => ({ kind: 'binary', op: '*', left: numLit(0), right: numLit(0) }) },
  { id: 'rp_div', category: 'operator', tier: 'easy', label: '÷', create: () => ({ kind: 'binary', op: '/', left: numLit(0), right: numLit(1) }) },
  { id: 'rp_mod', category: 'operator', tier: 'easy', label: '余り', create: () => ({ kind: 'binary', op: '%', left: numLit(0), right: numLit(10) }) },
  { id: 'rp_round', category: 'operator', tier: 'easy', label: '端数', create: () => ({ kind: 'math_fn', fn: 'floor', args: [numLit(0)] }) },
  { id: 'rp_minmax', category: 'operator', tier: 'easy', label: '小さい方', create: () => ({ kind: 'math_fn', fn: 'min', args: [numLit(0), numLit(1000)] }) },
  { id: 'rp_ge', category: 'operator', tier: 'easy', label: '≥', create: () => ({ kind: 'binary', op: '>=', left: strLit(''), right: numLit(50) }) },
  { id: 'rp_eq', category: 'operator', tier: 'easy', label: '＝', create: () => ({ kind: 'binary', op: '===', left: strLit(''), right: strLit('') }) },
  {
    id: 'rp_and',
    category: 'operator',
    tier: 'easy',
    label: 'かつ',
    create: () => ({ kind: 'binary', op: '&&', left: boolLit(false), right: boolLit(false) }),
  },
  {
    id: 'rp_or',
    category: 'operator',
    tier: 'easy',
    label: 'または',
    create: () => ({ kind: 'binary', op: '||', left: boolLit(false), right: boolLit(false) }),
  },
  { id: 'rp_not', category: 'operator', tier: 'easy', label: 'ではない', create: () => ({ kind: 'unary', op: '!', arg: boolLit(false) }) },
  { id: 'rp_multiple', category: 'operator', tier: 'easy', label: '倍数', create: () => ({ kind: 'is_multiple', value: numLit(0), divisor: numLit(10) }) },
  { id: 'rp_range', category: 'operator', tier: 'easy', label: '間', create: () => ({ kind: 'in_range', value: numLit(0), min: numLit(1000), max: numLit(5000) }) },
  { id: 'rp_isnull', category: 'operator', tier: 'easy', label: '未設定', create: () => ({ kind: 'is_null', value: { kind: 'attr_get', attr: 'rank' } }) },
  { id: 'rp_is_integer', category: 'operator', tier: 'all', easyOnCalled: true, label: '整数である', create: () => ({ kind: 'is_integer', value: numLit(0) }) },
  { id: 'rp_join', category: 'operator', tier: 'easy', label: 'つなげる', create: () => ({ kind: 'text_join', parts: [strLit('こんにちは'), strLit('さん')] }) },
  {
    id: 'rp_seq_includes',
    category: 'operator',
    tier: 'all',
    label: '文字・配列に含まれる',
    create: () => ({ kind: 'seq_includes', target: strLit(''), item: strLit('VIP') }),
  },
  {
    id: 'rp_str_slice',
    category: 'operator',
    tier: 'all',
    label: '一部を切り出す',
    create: () => ({ kind: 'str_slice', target: strLit(''), start: numLit(0), end: numLit(4) }),
  },
  {
    id: 'rp_str_split',
    category: 'operator',
    tier: 'all',
    label: '区切って配列に',
    create: () => ({ kind: 'str_split', target: strLit('a,b,c'), sep: strLit(',') }),
  },
  {
    id: 'rp_casino_draw',
    category: 'operator',
    tier: 'all',
    easyOnCasino: true,
    label: '0〜99のくじ',
    create: () => ({
      kind: 'binary',
      op: '%',
      left: {
        kind: 'parse_int',
        text: { kind: 'str_slice', target: evField('event_id'), start: numLit(4) },
        radix: 16,
      },
      right: numLit(100),
    }),
  },
  {
    id: 'rp_parse_int',
    category: 'operator',
    tier: 'all',
    label: '整数にする',
    create: () => ({ kind: 'parse_int', text: strLit('100'), radix: 10 }),
  },
  {
    id: 'rp_nullish',
    category: 'operator',
    tier: 'all',
    label: 'が無ければ',
    create: () => ({ kind: 'binary', op: '??', left: { kind: 'null_lit' }, right: numLit(0) }),
  },

  { id: 'rp_chest', category: 'advanced', tier: 'all', label: 'Chest', create: () => ({ kind: 'chest_raw_get', key: strLit('key') }) },
  { id: 'rp_js', category: 'advanced', tier: 'all', label: 'JS', create: () => ({ kind: 'raw_js_expr', code: 'event.id' }) },
  { id: 'rp_null', category: 'advanced', tier: 'all', label: '空 (null)', create: () => ({ kind: 'null_lit' }) },
]

/** プログラム内で作られている変数名（出現順・重複なし。仮置きは含めない） */
export function declaredVarNames(program: BlockProgram): string[] {
  const seen = new Set<string>()
  const walk = (list: StmtNode[]) => {
    for (const s of list) {
      if (s.kind === 'var_decl') {
        const n = s.name.trim()
        if (n) seen.add(n)
      } else if (s.kind === 'for_of') {
        const n = s.itemVar.trim()
        if (n) seen.add(n)
      } else if (
        (s.kind === 'allay_call' || s.kind === 'offer_create' || s.kind === 'menu_open' || s.kind === 'chest_raw_incr') &&
        s.bindVar
      ) {
        const n = s.bindVar.trim()
        if (n) seen.add(n)
      }
      for (const ch of getChildStmtLists(s)) walk(ch.list)
    }
  }
  for (const root of getActiveStmtRoots(program)) walk(root)
  return [...seen]
}

/** プログラム内で作られているリスト名（出現順・重複なし。仮置きは含めない） */
export function declaredListNames(program: BlockProgram): string[] {
  const seen = new Set<string>()
  const walk = (list: StmtNode[]) => {
    for (const s of list) {
      if (s.kind === 'list_decl') {
        const n = s.name.trim()
        if (n) seen.add(n)
      }
      for (const ch of getChildStmtLists(s)) walk(ch.list)
    }
  }
  for (const root of getActiveStmtRoots(program)) walk(root)
  return [...seen]
}

export function nextUnusedName(existing: string[], base = 'ボーナス'): string {
  if (!existing.includes(base)) return base
  let i = 2
  while (existing.includes(`${base}${i}`)) i++
  return `${base}${i}`
}

const LIST_REPORTER_IDS = new Set(['rp_list_get', 'rp_list_index_of', 'rp_list_length', 'rp_list_contains'])
const VAR_MUT_IDS = new Set(['tpl_var_assign', 'tpl_var_change'])
const LIST_MUT_IDS = new Set([
  'tpl_list_push',
  'tpl_list_delete_at',
  'tpl_list_clear',
  'tpl_list_insert_at',
  'tpl_list_replace_at',
])

export function isListTemplateId(id: string): boolean {
  return id === 'tpl_list_decl' || id.startsWith('tpl_list_') || id.startsWith('rp_list')
}

export function programActiveEvents(program: BlockProgram): AllEventType[] {
  return [program.trigger ?? 'terminal.paid', ...(program.handlers ?? []).map((h) => h.eventType)]
}

export function visibleReporters(
  mode: 'easy' | 'all',
  category?: BlockCategory,
  declaredVars?: string[],
  declaredLists?: string[],
  activeEvents: AllEventType[] = ['terminal.paid'],
  casinoLicensed = false,
): ReporterTemplate[] {
  const lists = declaredLists ?? (declaredVars !== undefined ? [] : undefined)
  const isSpyglassActive = activeEvents.includes('auction.listed') || activeEvents.includes('decree.issued')
  const isCalledActive = activeEvents.includes('corp.called')
  const out: ReporterTemplate[] = []
  for (const t of REPORTER_TEMPLATES) {
    const easyOk =
      t.tier === 'easy' ||
      (t.marketEasyOnSpyglass && isSpyglassActive) ||
      (t.easyOnCasino && casinoLicensed) ||
      (t.easyOnCalled && isCalledActive)
    if (mode !== 'all' && !easyOk) continue
    if (category && t.category !== category) continue
    if (t.events && !t.events.some((ev) => activeEvents.includes(ev))) continue

    if (t.id === 'rp_var' && declaredVars !== undefined) {
      for (const name of declaredVars) {
        out.push({
          id: `rp_var:${name}`,
          category: 'variable',
          tier: 'easy',
          label: name,
          create: () => ({ kind: 'var_ref', name }),
        })
      }
      if (declaredVars.length === 0 && mode === 'all') out.push(t)
      if (lists) {
        for (const name of lists) {
          out.push({
            id: `rp_list_var:${name}`,
            category: 'variable',
            tier: 'easy',
            label: name,
            create: () => ({ kind: 'var_ref', name }),
          })
        }
      }
      continue
    }
    if (LIST_REPORTER_IDS.has(t.id) && lists !== undefined) {
      if (lists.length === 0 && mode !== 'all') continue
      if (lists.length > 0) {
        const first = lists[0]
        out.push({
          ...t,
          id: `${t.id}:${first}`,
          create: () => ({ ...(t.create() as any), name: first }),
        })
        continue
      }
    }
    out.push(t)
  }
  return out
}

const CUSTOMER_EVENTS = new Set<AllEventType>([
  'terminal.paid',
  'shop.purchased',
  'form.submitted',
  'menu.clicked',
  'corp.called',
  'offer.accepted',
  'mandate.charged',
  'mandate.ended',
])
const AMOUNT_EVENTS = new Set<AllEventType>(['terminal.paid', 'shop.purchased'])

export function visibleTemplates(
  mode: 'easy' | 'all',
  category?: BlockCategory,
  declaredVars?: string[],
  declaredLists?: string[],
  activeEvents: AllEventType[] = ['terminal.paid'],
): PaletteTemplate[] {
  const lists = declaredLists ?? (declaredVars !== undefined ? [] : undefined)
  const allTaken = [...(declaredVars ?? []), ...(lists ?? [])]
  const hasCustomer = activeEvents.some((ev) => CUSTOMER_EVENTS.has(ev))
  const hasAmount = activeEvents.some((ev) => AMOUNT_EVENTS.has(ev))
  const isCalledActive = activeEvents.includes('corp.called')
  const isCalledOnly = activeEvents.length > 0 && activeEvents.every((ev) => ev === 'corp.called')
  const out: PaletteTemplate[] = []
  for (const t of PALETTE_TEMPLATES) {
    const easyOk = t.tier === 'easy' || (t.easyOnCalled && isCalledActive)
    if (mode !== 'all' && !easyOk) continue
    if (category && t.category !== category) continue
    if (mode !== 'all' && t.forbiddenOnCalled && isCalledOnly) continue
    if (mode !== 'all' && t.needsCustomer && !hasCustomer) continue
    if (mode !== 'all' && t.needsAmount && !hasAmount) continue
    if (declaredVars !== undefined) {
      if (t.id === 'tpl_var_decl') {
        out.push({
          ...t,
          create: () => ({
            id: nextBlockId(),
            kind: 'var_decl',
            declKind: 'let',
            name: nextUnusedName(allTaken, 'ボーナス'),
            init: numLit(0),
          }),
        })
        continue
      }
      if (VAR_MUT_IDS.has(t.id)) {
        if (declaredVars.length > 0) {
          const first = declaredVars[0]
          out.push({
            ...t,
            id: `${t.id}:${first}`,
            create: () => ({ ...(t.create() as any), name: first }),
          })
          continue
        }
      }
    }
    if (lists !== undefined) {
      if (t.id === 'tpl_list_decl') {
        out.push({
          ...t,
          create: () => ({
            id: nextBlockId(),
            kind: 'list_decl',
            declKind: 'let',
            name: nextUnusedName(allTaken, 'リスト'),
            items: [],
          }),
        })
        continue
      }
      if (LIST_MUT_IDS.has(t.id)) {
        if (lists.length === 0 && mode !== 'all') continue
        if (lists.length > 0) {
          const first = lists[0]
          out.push({
            ...t,
            id: `${t.id}:${first}`,
            create: () => ({ ...(t.create() as any), name: first }),
          })
          continue
        }
      }
    }
    out.push(t)
  }
  return out
}

export function visibleCategories(
  mode: 'easy' | 'all',
  activeEvents: AllEventType[] = ['terminal.paid'],
): CategoryMeta[] {
  return CATEGORIES.filter(
    (c) =>
      (mode === 'all' || c.easyVisible) &&
      (visibleTemplates(mode, c.id, undefined, undefined, activeEvents).length > 0 ||
        visibleReporters(mode, c.id, undefined, undefined, activeEvents).length > 0),
  )
}

export const PALETTE_TEMPLATES: PaletteTemplate[] = [
  // === 還元・契約 ===
  {
    id: 'tpl_cashback_pct',
    category: 'payout',
    tier: 'easy',
    needsCustomer: true,
    needsAmount: true,
    forbiddenOnCalled: true,
    title: '支払額の {} % を還元',
    hint: '手数料 1G / 回',
    create: () => ({ id: nextBlockId(), kind: 'cashback_pct', percent: 3, maxG: 1000, base: 'amount' }),
  },
  {
    id: 'tpl_payout_fixed',
    category: 'payout',
    tier: 'easy',
    forbiddenOnCalled: true,
    title: '{} G を還元',
    hint: '手数料 1G / 回',
    create: () => ({ id: nextBlockId(), kind: 'payout', amount: numLit(100) }),
  },
  {
    id: 'tpl_offer_create',
    category: 'payout',
    tier: 'easy',
    needsCustomer: true,
    forbiddenOnCalled: true,
    title: '定期引き落としの申し出 {}',
    hint: 'Hopper（無料）',
    create: () => ({
      id: nextBlockId(),
      kind: 'offer_create',
      name: strLit('月会費'),
      cancelable: true,
      amount: numLit(150),
      every: 'month',
      total: numLit(1800),
    }),
  },

  // === メモ ===
  {
    id: 'tpl_stamp_card',
    category: 'memo',
    tier: 'easy',
    needsCustomer: true,
    title: 'スタンプを押して {} 個ごとに',
    hint: 'レッドストーン 0.125 / 回',
    create: () => ({
      id: nextBlockId(),
      kind: 'stamp_card',
      recordName: 'スタンプ',
      goal: 10,
      onComplete: [],
      onProgress: [],
    }),
  },
  {
    id: 'tpl_first_visit',
    category: 'memo',
    tier: 'easy',
    needsCustomer: true,
    title: '初めてのお客さんなら',
    hint: 'レッドストーン 0.125 / 回',
    create: () => ({ id: nextBlockId(), kind: 'first_visit', recordName: '来店', thenBody: [], elseBody: [] }),
  },
  {
    id: 'tpl_record_incr',
    category: 'memo',
    tier: 'easy',
    title: 'メモ {} を {} 増やす',
    hint: 'レッドストーン 0.125 / 回',
    create: () => ({ id: nextBlockId(), kind: 'record_incr', scope: 'customer', name: '回数', delta: numLit(1) }),
  },
  {
    id: 'tpl_record_set',
    category: 'memo',
    tier: 'easy',
    title: 'メモ {} を {} にする',
    hint: 'レッドストーン 0.125 / 回',
    create: () => ({ id: nextBlockId(), kind: 'record_set', scope: 'customer', name: 'メモ', value: strLit('') }),
  },
  {
    id: 'tpl_record_delete',
    category: 'memo',
    tier: 'easy',
    title: 'メモ {} を消す',
    hint: '無料',
    create: () => ({ id: nextBlockId(), kind: 'record_delete', scope: 'customer', name: 'メモ' }),
  },

  // === 会員名簿 ===
  {
    id: 'tpl_attr_incr',
    category: 'member',
    tier: 'easy',
    title: '名簿 {} を {} 増やす',
    hint: 'レッドストーン 0.0005 / 回',
    create: () => ({ id: nextBlockId(), kind: 'attr_incr', attr: 'spent', delta: evField('amount') }),
  },
  {
    id: 'tpl_attr_set',
    category: 'member',
    tier: 'easy',
    title: '名簿 {} を {} にする',
    hint: 'レッドストーン 0.0005 / 回',
    create: () => ({ id: nextBlockId(), kind: 'attr_set', attr: 'visits', value: numLit(0) }),
  },
  {
    id: 'tpl_rank_up',
    category: 'member',
    tier: 'easy',
    needsCustomer: true,
    title: '名簿 {} を増やし {} 以上で',
    hint: 'レッドストーン 0.0005 / 回',
    create: () => ({
      id: nextBlockId(),
      kind: 'rank_up_check',
      attr: 'spent',
      delta: evField('amount'),
      threshold: numLit(50000),
      thenBody: [],
    }),
  },

  // === 通知・画面 ===
  {
    id: 'tpl_bell_send',
    category: 'notice',
    tier: 'easy',
    title: 'お客さんに通知 {}',
    hint: '鉄インゴット 0.2 / 回',
    create: () => ({ id: nextBlockId(), kind: 'bell_send', parts: [strLit('ありがとうございます')] }),
  },
  {
    id: 'tpl_menu_open',
    category: 'notice',
    tier: 'easy',
    needsCustomer: true,
    forbiddenOnCalled: true,
    title: 'メニュー {} を開く',
    hint: 'Shulker（鉄インゴット 0.2 / 回。レジ・フォーム・メニュー操作から10秒以内）',
    create: () => ({
      id: nextBlockId(),
      kind: 'menu_open',
      menu: 'mn_3f2a9c1b7d40',
      values: [],
      buttons: [],
      skipOnNotNow: true,
    }),
  },
  {
    id: 'tpl_allay_call',
    category: 'notice',
    tier: 'easy',
    forbiddenOnCalled: true,
    title: '他の法人の関数 {} を呼ぶ',
    hint: 'Allay（石炭 1個 / 回、1実行5回まで）',
    create: () => ({
      id: nextBlockId(),
      kind: 'allay_call',
      fn: strLit('sample-mall/add-points'),
      argsEntries: [],
      passCustomer: true,
      skipOnFail: true,
    }),
  },
  {
    id: 'tpl_horn_send',
    category: 'notice',
    tier: 'easy',
    forbiddenOnCalled: true,
    title: '全体放送 {}',
    hint: '鉄インゴット 25 / 回',
    create: () => ({
      id: nextBlockId(),
      kind: 'horn_send',
      template: '',
      values: {},
      skipOnLimit: true,
    }),
  },
  {
    id: 'tpl_log',
    category: 'notice',
    tier: 'easy',
    title: 'ログに出す {}',
    hint: '管理画面の実行ログに残る',
    create: () => ({ id: nextBlockId(), kind: 'log_stmt', args: [evField('event_id')] }),
  },

  // === 制御 ===
  {
    id: 'tpl_if',
    category: 'control',
    tier: 'easy',
    title: 'もし {} なら',
    create: () => ({
      id: nextBlockId(),
      kind: 'if_stmt',
      cond: boolLit(false),
      thenBody: [],
      elseIfs: [],
      elseBody: [],
    }),
  },
  {
    id: 'tpl_time_window',
    category: 'control',
    tier: 'easy',
    title: '{} 時〜{} 時なら',
    create: () => ({ id: nextBlockId(), kind: 'time_window', startHour: 20, endHour: 22, thenBody: [], elseBody: [] }),
  },
  {
    id: 'tpl_repeat_n',
    category: 'control',
    tier: 'easy',
    title: '{} 回くり返す',
    create: () => ({ id: nextBlockId(), kind: 'repeat_n', count: numLit(3), body: [] }),
  },
  {
    id: 'tpl_for_of',
    category: 'control',
    tier: 'easy',
    title: '{} の各 {} について',
    create: () => ({ id: nextBlockId(), kind: 'for_of', itemVar: 'item', list: { kind: 'list_lit', items: [] }, body: [] }),
  },
  {
    id: 'tpl_loop_ctrl',
    category: 'control',
    tier: 'all',
    title: 'ループをスキップ / 抜ける',
    create: () => ({ id: nextBlockId(), kind: 'loop_ctrl', action: 'continue' }),
  },
  {
    id: 'tpl_safe_try',
    category: 'control',
    tier: 'easy',
    title: '上限・残高不足なら飛ばす',
    hint: '業務上限エラーだけ握りつぶし、燃料切れなどは再スロー',
    create: () => ({ id: nextBlockId(), kind: 'safe_try', logSkipped: true, body: [] }),
  },
  {
    id: 'tpl_return',
    category: 'control',
    tier: 'easy',
    title: 'ここで終わる',
    create: () => ({ id: nextBlockId(), kind: 'return_stmt' }),
  },
  {
    id: 'tpl_throw_error',
    category: 'control',
    tier: 'all',
    easyOnCalled: true,
    title: 'エラーで止める {}',
    hint: '呼び出し元に call_failed とメッセージを返す',
    create: () => ({ id: nextBlockId(), kind: 'throw_error', message: strLit('引数が正しくありません') }),
  },

  // === 変数・リスト・辞書 ===
  {
    id: 'tpl_var_decl',
    category: 'variable',
    tier: 'easy',
    title: '変数 {} を作って {} を入れる',
    create: () => ({ id: nextBlockId(), kind: 'var_decl', declKind: 'let', name: 'ボーナス', init: numLit(0) }),
  },
  {
    id: 'tpl_var_assign',
    category: 'variable',
    tier: 'easy',
    title: '変数 {} を {} にする',
    create: () => ({ id: nextBlockId(), kind: 'var_assign', name: 'ボーナス', value: numLit(0) }),
  },
  {
    id: 'tpl_var_change',
    category: 'variable',
    tier: 'easy',
    title: '変数 {} を {} 増やす / 減らす',
    create: () => ({ id: nextBlockId(), kind: 'var_change', name: 'ボーナス', op: '+=', delta: numLit(1) }),
  },
  {
    id: 'tpl_prop_set',
    category: 'variable',
    tier: 'all',
    title: '{} の項目 {} を {} にする',
    create: () => ({ id: nextBlockId(), kind: 'prop_set', target: { kind: 'var_ref', name: '辞書' }, prop: 'key', value: numLit(0) }),
  },
  {
    id: 'tpl_list_decl',
    category: 'variable',
    tier: 'easy',
    title: 'リスト {} を作る',
    create: () => ({ id: nextBlockId(), kind: 'list_decl', declKind: 'let', name: 'リスト', items: [] }),
  },
  {
    id: 'tpl_list_push',
    category: 'variable',
    tier: 'easy',
    title: '{} を リスト {} に追加',
    create: () => ({ id: nextBlockId(), kind: 'list_push', name: 'リスト', item: strLit('りんご') }),
  },
  {
    id: 'tpl_list_delete_at',
    category: 'variable',
    tier: 'easy',
    title: 'リスト {} の {} 番目を削除',
    create: () => ({ id: nextBlockId(), kind: 'list_delete_at', name: 'リスト', index: numLit(1) }),
  },
  {
    id: 'tpl_list_clear',
    category: 'variable',
    tier: 'easy',
    title: 'リスト {} のすべてを削除',
    create: () => ({ id: nextBlockId(), kind: 'list_clear', name: 'リスト' }),
  },
  {
    id: 'tpl_list_insert_at',
    category: 'variable',
    tier: 'easy',
    title: '{} を リスト {} の {} 番目に挿入',
    create: () => ({ id: nextBlockId(), kind: 'list_insert_at', name: 'リスト', index: numLit(1), item: strLit('りんご') }),
  },
  {
    id: 'tpl_list_replace_at',
    category: 'variable',
    tier: 'easy',
    title: 'リスト {} の {} 番目を {} で置き換える',
    create: () => ({ id: nextBlockId(), kind: 'list_replace_at', name: 'リスト', index: numLit(1), item: strLit('みかん') }),
  },

  // === JS（すべてモードのみ） ===
  {
    id: 'tpl_chest_raw_set',
    category: 'advanced',
    tier: 'all',
    title: 'Chest キー {} に {} を保存',
    hint: 'レッドストーン 0.125 / 回',
    create: () => ({
      id: nextBlockId(),
      kind: 'chest_raw_set',
      key: { kind: 'text_join', parts: [strLit('daily:'), evField('today_date')] },
      value: evField('event_id'),
    }),
  },
  {
    id: 'tpl_chest_raw_incr',
    category: 'advanced',
    tier: 'all',
    title: 'Chest キー {} を {} 増やす',
    hint: 'レッドストーン 0.125 / 回',
    create: () => ({
      id: nextBlockId(),
      kind: 'chest_raw_incr',
      key: { kind: 'text_join', parts: [strLit('count:'), evField('today_date')] },
      delta: numLit(1),
      bindVar: 'dailyCount',
    }),
  },
  {
    id: 'tpl_chest_raw_delete',
    category: 'advanced',
    tier: 'all',
    title: 'Chest キー {} を消す',
    hint: '無料',
    create: () => ({
      id: nextBlockId(),
      kind: 'chest_raw_delete',
      key: strLit('temp_key'),
    }),
  },
  {
    id: 'tpl_try_catch_raw',
    category: 'advanced',
    tier: 'all',
    title: 'try / catch',
    create: () => ({
      id: nextBlockId(),
      kind: 'try_catch_raw',
      tryBody: [],
      errVar: 'e',
      catchBody: [{ id: nextBlockId(), kind: 'raw_js_stmt', code: 'if (e.code !== "payout_max") throw e' }],
    }),
  },
  {
    id: 'tpl_raw_js',
    category: 'advanced',
    tier: 'all',
    title: 'JS {}',
    create: () => ({ id: nextBlockId(), kind: 'raw_js_stmt', code: 'console.log(event.id)' }),
  },
]
