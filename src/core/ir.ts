import type { AllEventType, HopperEventType, TriggerType } from './nozkSpec'

export type RecordScope = 'customer' | 'shop'

export type EventFieldKind =
  // 共通
  | 'event_id'
  | 'event_type'
  | 'created'
  | 'today_date'
  | 'jst_hour'
  // 顧客
  | 'customer_name'
  | 'customer_id'
  // 金額（terminal.paid / shop.purchased）
  | 'amount'
  | 'net'
  | 'fee'
  | 'tax'
  | 'currency'
  // 決済端末（terminal.paid）
  | 'terminal_name'
  | 'terminal_id'
  // チェストショップ（shop.purchased）
  | 'shop_id'
  | 'shop_world'
  | 'shop_x'
  | 'shop_y'
  | 'shop_z'
  | 'shop_country'
  | 'quantity'
  | 'unit_price'
  | 'stock_remaining'
  | 'stock_capacity'
  // 品物（shop.purchased / auction.listed）
  | 'item_id'
  | 'item_name'
  | 'item_count'
  | 'item_renamed'
  | 'item_enchants'
  // フォーム（form.submitted）
  | 'form_id'
  | 'form_name'
  // メニュー（menu.clicked）
  | 'menu_id'
  | 'menu_name'
  | 'button_key'
  | 'button_slot'
  // オークション出品（auction.listed）
  | 'lot_id'
  | 'lot_buyout'
  | 'lot_start'
  | 'lot_ends_at'
  | 'lot_country'
  // 王室の布告（decree.issued）
  | 'decree_id'
  | 'decree_title'
  | 'decree_item'
  | 'decree_quantity'
  | 'decree_reward'
  | 'decree_deadline'
  | 'decree_cap'
  | 'decree_source'
  // Hopper（offer.accepted / mandate.charged / mandate.ended）
  | 'offer_id'
  | 'offer_name'
  | 'offer_payout'
  | 'mandate_id'
  | 'mandate_name'
  | 'mandate_amount'
  | 'mandate_every'
  | 'mandate_total'
  | 'mandate_next'
  | 'charge_amount'
  | 'charge_shortfall'
  | 'charge_skipped'
  | 'charged_total'
  | 'mandate_remaining'
  | 'mandate_reason'
  // Allay（corp.called）
  | 'called_fn'
  | 'caller_id'
  | 'caller_name'
  | 'origin_type'
  | 'origin_by_customer'
  | 'called_args'

export type BinaryOperator =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '==='
  | '!=='
  | '>='
  | '<='
  | '>'
  | '<'
  | '&&'
  | '||'
  | '??'

export type MathFnKind = 'floor' | 'ceil' | 'round' | 'min' | 'max' | 'abs'
export type MarketMethodKind = 'get' | 'auction' | 'auctions' | 'auctionHistory' | 'decrees'

export type ExprNode =
  | { kind: 'num_lit'; value: number }
  | { kind: 'str_lit'; value: string }
  | { kind: 'bool_lit'; value: boolean }
  | { kind: 'null_lit' }
  | { kind: 'event_field'; field: EventFieldKind }
  | { kind: 'form_field'; key: string; subfield?: 'id' | 'name' }
  | { kind: 'arg_field'; key: string }
  | { kind: 'stamp_metric'; metric: 'current' | 'remaining' }
  | { kind: 'record_get'; scope: RecordScope; name: string; fallback?: ExprNode }
  | { kind: 'attr_get'; attr: string; fallback?: ExprNode; customCustomer?: ExprNode }
  | { kind: 'chest_raw_get'; key: ExprNode; fallback?: ExprNode }
  | {
      kind: 'market_call'
      method: MarketMethodKind
      item?: ExprNode
      lotId?: ExprNode
      days?: ExprNode
      limit?: ExprNode
    }
  | { kind: 'is_multiple'; value: ExprNode; divisor: ExprNode }
  | { kind: 'in_range'; value: ExprNode; min: ExprNode; max: ExprNode }
  | { kind: 'is_null'; value: ExprNode; negated?: boolean }
  | { kind: 'binary'; op: BinaryOperator; left: ExprNode; right: ExprNode }
  | { kind: 'unary'; op: '!' | '-'; arg: ExprNode }
  | { kind: 'math_fn'; fn: MathFnKind; args: ExprNode[] }
  | { kind: 'text_join'; parts: ExprNode[] }
  | { kind: 'var_ref'; name: string }
  | { kind: 'list_lit'; items: ExprNode[] }
  | { kind: 'list_get'; name: string; index: ExprNode }
  | { kind: 'list_length'; name: string }
  | { kind: 'list_contains'; name: string; item: ExprNode }
  | { kind: 'list_index_of'; name: string; item: ExprNode }
  | { kind: 'list_filter'; list: ExprNode; itemVar: string; cond: ExprNode }
  | { kind: 'list_map'; list: ExprNode; itemVar: string; expr: ExprNode }
  | { kind: 'list_sort'; list: ExprNode; order: 'asc' | 'desc' | 'lex' }
  | { kind: 'obj_lit'; entries: Array<{ key: string; value: ExprNode }> }
  | { kind: 'prop_get'; target: ExprNode; prop: string }
  | { kind: 'seq_includes'; target: ExprNode; item: ExprNode }
  | { kind: 'str_slice'; target: ExprNode; start: ExprNode; end?: ExprNode }
  | { kind: 'str_split'; target: ExprNode; sep: ExprNode }
  | { kind: 'parse_int'; text: ExprNode; radix?: number }
  | { kind: 'is_integer'; value: ExprNode }
  | { kind: 'raw_js_expr'; code: string }

export interface ElseIfBranch {
  id: string
  cond: ExprNode
  body: StmtNode[]
}

export interface MenuButtonOverride {
  key: string
  hidden?: ExprNode
  amount?: ExprNode
  icon?: string
}

export type StmtNode =
  | {
      id: string
      kind: 'cashback_pct'
      percent: number
      maxG: number
      base: 'amount' | 'net'
      memo?: string
      comment?: string
    }
  | {
      id: string
      kind: 'payout'
      amount: ExprNode
      maxG?: number | null
      memo?: string
      keySuffix?: string
      customTo?: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'offer_create'
      name: ExprNode
      cancelable: boolean
      payout?: ExprNode
      amount: ExprNode
      every: 'day' | 'week' | 'month'
      total: ExprNode
      start?: ExprNode
      expiresInHours?: ExprNode
      customTo?: ExprNode
      keySuffix?: string
      bindVar?: string
      comment?: string
    }
  | {
      id: string
      kind: 'stamp_card'
      recordName: string
      goal: number
      onComplete: StmtNode[]
      onProgress: StmtNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'first_visit'
      recordName: string
      thenBody: StmtNode[]
      elseBody: StmtNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'time_window'
      startHour: number
      endHour: number
      thenBody: StmtNode[]
      elseBody: StmtNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'record_incr'
      scope: RecordScope
      name: string
      delta: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'record_set'
      scope: RecordScope
      name: string
      value: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'record_delete'
      scope: RecordScope
      name: string
      comment?: string
    }
  | {
      id: string
      kind: 'bell_send'
      parts: ExprNode[]
      customTo?: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'menu_open'
      menu: string
      customTo?: ExprNode
      values: Array<{ key: string; value: ExprNode }>
      buttons: MenuButtonOverride[]
      skipOnNotNow: boolean
      bindVar?: string
      comment?: string
    }
  | {
      id: string
      kind: 'allay_call'
      fn: ExprNode
      argsEntries: Array<{ key: string; value: ExprNode }>
      passCustomer: boolean
      customCustomer?: ExprNode
      keySuffix?: string
      skipOnFail: boolean
      bindVar?: string
      comment?: string
    }
  | {
      id: string
      kind: 'attr_incr'
      attr: string
      delta: ExprNode
      customCustomer?: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'attr_set'
      attr: string
      value: ExprNode
      customCustomer?: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'rank_up_check'
      attr: string
      delta: ExprNode
      threshold: ExprNode
      thenBody: StmtNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'horn_send'
      template: string
      values: Record<string, ExprNode>
      skipOnLimit: boolean
      comment?: string
    }
  | {
      id: string
      kind: 'if_stmt'
      cond: ExprNode
      thenBody: StmtNode[]
      elseIfs: ElseIfBranch[]
      elseBody: StmtNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'safe_try'
      body: StmtNode[]
      logSkipped: boolean
      comment?: string
    }
  | {
      id: string
      kind: 'log_stmt'
      args: ExprNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'return_stmt'
      value?: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'throw_error'
      message: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'loop_ctrl'
      action: 'continue' | 'break'
      comment?: string
    }
  | {
      id: string
      kind: 'var_decl'
      declKind: 'const' | 'let'
      name: string
      init: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'var_assign'
      name: string
      value: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'var_change'
      name: string
      op?: '+=' | '-=' | '*='
      delta: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'prop_set'
      target: ExprNode
      prop: string
      value: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'list_decl'
      declKind: 'const' | 'let'
      name: string
      items: ExprNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'list_push'
      name: string
      item: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'list_insert_at'
      name: string
      index: ExprNode
      item: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'list_delete_at'
      name: string
      index: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'list_clear'
      name: string
      comment?: string
    }
  | {
      id: string
      kind: 'list_replace_at'
      name: string
      index: ExprNode
      item: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'chest_raw_set'
      key: ExprNode
      value: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'chest_raw_incr'
      key: ExprNode
      delta: ExprNode
      bindVar?: string
      comment?: string
    }
  | {
      id: string
      kind: 'chest_raw_delete'
      key: ExprNode
      comment?: string
    }
  | {
      id: string
      kind: 'repeat_n'
      count: ExprNode
      body: StmtNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'for_of'
      itemVar: string
      list: ExprNode
      body: StmtNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'try_catch_raw'
      tryBody: StmtNode[]
      errVar: string
      catchBody: StmtNode[]
      comment?: string
    }
  | {
      id: string
      kind: 'raw_js_stmt'
      code: string
      comment?: string
    }

export interface ScratchpadGroup {
  id: string
  title: string
  blocks: StmtNode[]
}

export interface EventHandlerHat {
  id: string
  eventType: HopperEventType
  body: StmtNode[]
}

export interface BlockProgram {
  trigger?: TriggerType
  handlers?: EventHandlerHat[]
  eventParamName?: string
  preambleRawJs?: string[]
  body: StmtNode[]
  scratchpad?: ScratchpadGroup[]
}

let uidCounter = 0
export function nextBlockId(prefix = 'blk'): string {
  uidCounter = (uidCounter + 1) % 1000000
  return `${prefix}_${uidCounter.toString(36)}`
}

export function numLit(value: number): ExprNode {
  return { kind: 'num_lit', value }
}
export function strLit(value: string): ExprNode {
  return { kind: 'str_lit', value }
}
export function boolLit(value: boolean): ExprNode {
  return { kind: 'bool_lit', value }
}
export function evField(field: EventFieldKind): ExprNode {
  return { kind: 'event_field', field }
}

export interface EventFieldMeta {
  label: string
  shortLabel: string
  easy: boolean
  isNumeric: boolean
  isBool?: boolean
  events?: AllEventType[]
}

const ALL_WITH_CUSTOMER: AllEventType[] = [
  'terminal.paid',
  'shop.purchased',
  'form.submitted',
  'menu.clicked',
  'corp.called',
  'offer.accepted',
  'mandate.charged',
  'mandate.ended',
]

export const EVENT_FIELD_META: Record<EventFieldKind, EventFieldMeta> = {
  // 共通
  today_date: { label: '日付 (YYYY-MM-DD)', shortLabel: '今日の日付', easy: true, isNumeric: false },
  jst_hour: { label: '時刻 (0〜23時)', shortLabel: 'いま何時', easy: true, isNumeric: true },
  event_id: { label: 'イベントID (evt_…)', shortLabel: 'イベントID', easy: false, isNumeric: false },
  event_type: { label: 'イベント種別 (event.type)', shortLabel: 'イベント種別', easy: false, isNumeric: false },
  created: { label: '発生日時 (ISO)', shortLabel: '日時ISO', easy: false, isNumeric: false },

  // 顧客
  customer_name: { label: 'お客さんの名前', shortLabel: 'お客さんの名前', easy: true, isNumeric: false, events: ALL_WITH_CUSTOMER },
  customer_id: { label: '顧客ID (cus_…)', shortLabel: '顧客ID', easy: false, isNumeric: false, events: ALL_WITH_CUSTOMER },

  // 金額
  amount: { label: '支払額 (G)', shortLabel: '支払額', easy: true, isNumeric: true, events: ['terminal.paid', 'shop.purchased'] },
  net: { label: '手取り額 (G)', shortLabel: '手取り額', easy: true, isNumeric: true, events: ['terminal.paid', 'shop.purchased'] },
  fee: { label: '決済手数料 (G)', shortLabel: '決済手数料', easy: true, isNumeric: true, events: ['terminal.paid', 'shop.purchased'] },
  tax: { label: '売上税 (G)', shortLabel: '売上税', easy: true, isNumeric: true, events: ['terminal.paid', 'shop.purchased'] },
  currency: { label: '通貨 (G/銘柄)', shortLabel: '通貨', easy: true, isNumeric: false, events: ['terminal.paid', 'shop.purchased'] },

  // 決済端末
  terminal_name: { label: 'レジの名前', shortLabel: 'レジの名前', easy: true, isNumeric: false, events: ['terminal.paid'] },
  terminal_id: { label: 'レジID', shortLabel: 'レジID', easy: false, isNumeric: false, events: ['terminal.paid'] },

  // チェストショップ
  quantity: { label: '購入個数', shortLabel: '購入個数', easy: true, isNumeric: true, events: ['shop.purchased'] },
  unit_price: { label: '単価 (G)', shortLabel: '単価', easy: true, isNumeric: true, events: ['shop.purchased'] },
  stock_remaining: { label: '残り在庫', shortLabel: '残り在庫', easy: true, isNumeric: true, events: ['shop.purchased'] },
  stock_capacity: { label: '在庫容量', shortLabel: '在庫容量', easy: false, isNumeric: true, events: ['shop.purchased'] },
  shop_id: { label: 'ショップID', shortLabel: 'ショップID', easy: false, isNumeric: false, events: ['shop.purchased'] },
  shop_world: { label: 'ワールド名', shortLabel: 'ワールド', easy: false, isNumeric: false, events: ['shop.purchased'] },
  shop_x: { label: 'ショップX座標', shortLabel: '座標X', easy: false, isNumeric: true, events: ['shop.purchased'] },
  shop_y: { label: 'ショップY座標', shortLabel: '座標Y', easy: false, isNumeric: true, events: ['shop.purchased'] },
  shop_z: { label: 'ショップZ座標', shortLabel: '座標Z', easy: false, isNumeric: true, events: ['shop.purchased'] },
  shop_country: { label: 'ショップ所属国', shortLabel: 'ショップの国', easy: false, isNumeric: false, events: ['shop.purchased'] },

  // 品物
  item_id: { label: '品目ID (minecraft:…)', shortLabel: '品目ID', easy: true, isNumeric: false, events: ['shop.purchased', 'auction.listed'] },
  item_name: { label: '商品名', shortLabel: '商品名', easy: true, isNumeric: false, events: ['shop.purchased'] },
  item_count: { label: '1枠の個数', shortLabel: '品物の個数', easy: true, isNumeric: true, events: ['shop.purchased', 'auction.listed'] },
  item_renamed: { label: '金床で改名済みか', shortLabel: '改名済み', easy: false, isNumeric: false, isBool: true, events: ['shop.purchased'] },
  item_enchants: { label: 'エンチャント一覧', shortLabel: 'エンチャント一覧', easy: false, isNumeric: false, events: ['shop.purchased'] },

  // フォーム
  form_name: { label: 'フォーム名', shortLabel: 'フォーム名', easy: true, isNumeric: false, events: ['form.submitted'] },
  form_id: { label: 'フォームID', shortLabel: 'フォームID', easy: false, isNumeric: false, events: ['form.submitted'] },

  // メニュー
  menu_name: { label: 'メニュー名', shortLabel: 'メニュー名', easy: true, isNumeric: false, events: ['menu.clicked'] },
  menu_id: { label: 'メニューID', shortLabel: 'メニューID', easy: false, isNumeric: false, events: ['menu.clicked'] },
  button_key: { label: '押されたボタンのキー', shortLabel: '押されたボタン', easy: true, isNumeric: false, events: ['menu.clicked'] },
  button_slot: { label: '押されたスロット番号', shortLabel: 'スロット番号', easy: false, isNumeric: true, events: ['menu.clicked'] },

  // オークション出品
  lot_id: { label: '出品ロットID', shortLabel: '出品ID', easy: true, isNumeric: false, events: ['auction.listed'] },
  lot_buyout: { label: '即決価格 (G)', shortLabel: '即決価格', easy: true, isNumeric: true, events: ['auction.listed'] },
  lot_start: { label: '開始価格 (G)', shortLabel: '開始価格', easy: true, isNumeric: true, events: ['auction.listed'] },
  lot_ends_at: { label: '終了日時 (ISO)', shortLabel: '終了日時', easy: false, isNumeric: false, events: ['auction.listed'] },
  lot_country: { label: '出品国', shortLabel: '出品国', easy: false, isNumeric: false, events: ['auction.listed'] },

  // 布告
  decree_title: { label: '布告の題名', shortLabel: '布告の題名', easy: true, isNumeric: false, events: ['decree.issued'] },
  decree_item: { label: '布告の納品アイテム', shortLabel: '布告の品目', easy: true, isNumeric: false, events: ['decree.issued'] },
  decree_quantity: { label: '布告の必要数', shortLabel: '布告の必要数', easy: true, isNumeric: true, events: ['decree.issued'] },
  decree_reward: { label: '布告の総報酬 (G)', shortLabel: '布告の報酬', easy: true, isNumeric: true, events: ['decree.issued'] },
  decree_deadline: { label: '布告の期限 (ISO)', shortLabel: '布告の期限', easy: false, isNumeric: false, events: ['decree.issued'] },
  decree_cap: { label: '1人あたり上限', shortLabel: '布告の上限', easy: false, isNumeric: true, events: ['decree.issued'] },
  decree_source: { label: '布告の種類 (daily/letter)', shortLabel: '布告の種類', easy: false, isNumeric: false, events: ['decree.issued'] },
  decree_id: { label: '布告ID', shortLabel: '布告ID', easy: false, isNumeric: false, events: ['decree.issued'] },

  // Hopper
  offer_name: { label: '申し出の名前', shortLabel: '申し出名', easy: true, isNumeric: false, events: ['offer.accepted'] },
  offer_id: { label: '申し出ID', shortLabel: '申し出ID', easy: false, isNumeric: false, events: ['offer.accepted'] },
  offer_payout: { label: '前払い額 (G)', shortLabel: '前払い額', easy: true, isNumeric: true, events: ['offer.accepted'] },
  mandate_id: { label: '契約ID', shortLabel: '契約ID', easy: false, isNumeric: false, events: ['offer.accepted', 'mandate.charged', 'mandate.ended'] },
  mandate_name: { label: '契約名', shortLabel: '契約名', easy: true, isNumeric: false, events: ['mandate.charged', 'mandate.ended'] },
  mandate_amount: { label: '1回の引き落とし額 (G)', shortLabel: '引き落とし額', easy: true, isNumeric: true, events: ['offer.accepted'] },
  mandate_every: { label: '周期 (day/week/month)', shortLabel: '引き落とし周期', easy: false, isNumeric: false, events: ['offer.accepted'] },
  mandate_total: { label: '契約総額 (G)', shortLabel: '契約総額', easy: true, isNumeric: true, events: ['offer.accepted'] },
  mandate_next: { label: '次回引き落とし日', shortLabel: '次回引き落とし日', easy: false, isNumeric: false, events: ['offer.accepted'] },
  charge_amount: { label: '今回引き落とした額 (G)', shortLabel: '今回回収額', easy: true, isNumeric: true, events: ['mandate.charged'] },
  charge_shortfall: { label: '不足額 (G)', shortLabel: '不足額', easy: true, isNumeric: true, events: ['mandate.charged'] },
  charge_skipped: { label: '見送り理由', shortLabel: '見送り理由', easy: false, isNumeric: false, events: ['mandate.charged'] },
  charged_total: { label: '累計回収額 (G)', shortLabel: '累計回収額', easy: true, isNumeric: true, events: ['mandate.charged', 'mandate.ended'] },
  mandate_remaining: { label: '残り回収額 (G)', shortLabel: '残り回収額', easy: true, isNumeric: true, events: ['mandate.charged'] },
  mandate_reason: { label: '終了理由 (completed/defaulted等)', shortLabel: '終了理由', easy: true, isNumeric: false, events: ['mandate.ended'] },

  // Allay（他法人からの呼び出し）
  caller_name: { label: '呼び出し元法人の名前', shortLabel: '呼び出し元の法人名', easy: true, isNumeric: false, events: ['corp.called'] },
  caller_id: { label: '呼び出し元法人の識別名', shortLabel: '呼び出し元の識別名', easy: true, isNumeric: false, events: ['corp.called'] },
  called_fn: { label: '呼ばれた公開関数名', shortLabel: '公開関数名', easy: true, isNumeric: false, events: ['corp.called'] },
  called_args: { label: '渡された引数オブジェクト (event.args)', shortLabel: '引数オブジェクト', easy: false, isNumeric: false, events: ['corp.called'] },
  origin_by_customer: { label: 'お客さんの操作で始まった呼び出しか', shortLabel: 'お客さん起点か', easy: false, isNumeric: false, isBool: true, events: ['corp.called'] },
  origin_type: { label: '呼び出し元のきっかけ種別', shortLabel: '呼び出し元トリガー', easy: false, isNumeric: false, events: ['corp.called'] },
}

export function deepClone<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== 'object') return val
  return JSON.parse(JSON.stringify(val)) as T
}

export function cloneExpr(e: ExprNode): ExprNode {
  return deepClone(e)
}

export function cloneStmt(s: StmtNode, freshIds = true): StmtNode {
  const copy: StmtNode = deepClone(s)
  if (!freshIds) return copy
  const reId = (node: StmtNode): void => {
    node.id = nextBlockId()
    for (const childList of getChildStmtLists(node)) {
      for (const ch of childList.list) reId(ch)
    }
    if (node.kind === 'if_stmt') {
      for (const br of node.elseIfs) br.id = nextBlockId('elif')
    }
  }
  reId(copy)
  return copy
}

export interface ChildListRef {
  slotKey: string
  label: string
  list: StmtNode[]
}

export function getChildStmtLists(stmt: StmtNode): ChildListRef[] {
  switch (stmt.kind) {
    case 'stamp_card':
      return [
        { slotKey: 'onComplete', label: 'たまったとき', list: stmt.onComplete },
        { slotKey: 'onProgress', label: 'たまる途中は', list: stmt.onProgress },
      ]
    case 'first_visit':
      return [
        { slotKey: 'thenBody', label: '初めてのとき', list: stmt.thenBody },
        { slotKey: 'elseBody', label: '2回目以降は', list: stmt.elseBody },
      ]
    case 'time_window':
      return [
        { slotKey: 'thenBody', label: '時間帯の中なら', list: stmt.thenBody },
        { slotKey: 'elseBody', label: '時間外なら', list: stmt.elseBody },
      ]
    case 'rank_up_check':
      return [{ slotKey: 'thenBody', label: '初めて到達したとき', list: stmt.thenBody }]
    case 'if_stmt':
      return [
        { slotKey: 'thenBody', label: 'なら', list: stmt.thenBody },
        ...stmt.elseIfs.map((b, idx) => ({
          slotKey: `elseIf_${b.id}`,
          label: `でなければもし #${idx + 1}`,
          list: b.body,
        })),
        { slotKey: 'elseBody', label: 'でなければ', list: stmt.elseBody },
      ]
    case 'safe_try':
      return [{ slotKey: 'body', label: '安全に試す処理', list: stmt.body }]
    case 'repeat_n':
      return [{ slotKey: 'body', label: 'くり返す処理', list: stmt.body }]
    case 'for_of':
      return [{ slotKey: 'body', label: '各要素の処理', list: stmt.body }]
    case 'try_catch_raw':
      return [
        { slotKey: 'tryBody', label: 'try', list: stmt.tryBody },
        { slotKey: 'catchBody', label: 'catch', list: stmt.catchBody },
      ]
    default:
      return []
  }
}

/** プログラム内の実行されるルートリスト一覧（メイン帽子＋Hopper追加帽子） */
export function getActiveStmtRoots(program: BlockProgram): StmtNode[][] {
  return [program.body, ...(program.handlers ?? []).map((h) => h.body)]
}

export function resolveListByContainerId(program: BlockProgram, containerId: string): StmtNode[] | null {
  if (containerId === 'root') return program.body
  if (containerId.startsWith('handler:')) {
    const hid = containerId.slice('handler:'.length)
    return program.handlers?.find((h) => h.id === hid)?.body ?? null
  }
  if (containerId.startsWith('scratch:')) {
    const gid = containerId.slice('scratch:'.length)
    return program.scratchpad?.find((g) => g.id === gid)?.blocks ?? null
  }
  const sep = containerId.indexOf(':')
  if (sep < 0) return null
  const blockId = containerId.slice(0, sep)
  const slotKey = containerId.slice(sep + 1)

  const search = (list: StmtNode[]): StmtNode[] | null => {
    for (const s of list) {
      if (s.id === blockId) {
        const hit = getChildStmtLists(s).find((c) => c.slotKey === slotKey)
        return hit ? hit.list : null
      }
      for (const ch of getChildStmtLists(s)) {
        const res = search(ch.list)
        if (res) return res
      }
    }
    return null
  }
  for (const root of getActiveStmtRoots(program)) {
    const hit = search(root)
    if (hit) return hit
  }
  for (const g of program.scratchpad ?? []) {
    const inPad = search(g.blocks)
    if (inPad) return inPad
  }
  return null
}

export function extractFromProgram(
  program: BlockProgram,
  stmtId: string,
  mode: 'single' | 'stack' = 'single',
): StmtNode[] {
  const pullFromList = (list: StmtNode[]): StmtNode[] | null => {
    const idx = list.findIndex((s) => s.id === stmtId)
    if (idx >= 0) {
      return mode === 'stack' ? list.splice(idx, list.length - idx) : list.splice(idx, 1)
    }
    for (const s of list) {
      for (const ch of getChildStmtLists(s)) {
        const res = pullFromList(ch.list)
        if (res) return res
      }
    }
    return null
  }
  for (const root of getActiveStmtRoots(program)) {
    const res = pullFromList(root)
    if (res) return res
  }
  for (const g of program.scratchpad ?? []) {
    const resPad = pullFromList(g.blocks)
    if (resPad) {
      program.scratchpad = program.scratchpad?.filter((x) => x.blocks.length > 0)
      return resPad
    }
  }
  return []
}

export function isAncestorOfContainer(stmt: StmtNode, containerId: string): boolean {
  if (containerId === 'root' || containerId.startsWith('handler:') || containerId.startsWith('scratch:')) return false
  const targetBlockId = containerId.split(':')[0]
  const walk = (node: StmtNode): boolean => {
    if (node.id === targetBlockId) return true
    for (const ch of getChildStmtLists(node)) {
      for (const child of ch.list) if (walk(child)) return true
    }
    return false
  }
  return walk(stmt)
}

// ============================================================================
// Tier B: 1-Click Explicit IR Optimizations (Coalescing & Dead-Write Pruning)
// ============================================================================

export interface IrOptimizationSuggestion {
  id: string
  description: string
  savedCalls: number
  savedFuelLabel: string
}

function isPureExpr(e: ExprNode): boolean {
  switch (e.kind) {
    case 'num_lit':
    case 'str_lit':
    case 'bool_lit':
    case 'null_lit':
    case 'event_field':
    case 'form_field':
    case 'arg_field':
    case 'stamp_metric':
    case 'var_ref':
    case 'list_length':
      return true
    case 'list_lit':
      return e.items.every(isPureExpr)
    case 'obj_lit':
      return e.entries.every((en) => isPureExpr(en.value))
    case 'prop_get':
      return isPureExpr(e.target)
    case 'list_get':
      return isPureExpr(e.index)
    case 'list_contains':
    case 'list_index_of':
      return isPureExpr(e.item)
    case 'seq_includes':
      return isPureExpr(e.target) && isPureExpr(e.item)
    case 'str_slice':
      return isPureExpr(e.target) && isPureExpr(e.start) && (!e.end || isPureExpr(e.end))
    case 'str_split':
      return isPureExpr(e.target) && isPureExpr(e.sep)
    case 'parse_int':
      return isPureExpr(e.text)
    case 'is_integer':
      return isPureExpr(e.value)
    case 'list_filter':
      return isPureExpr(e.list) && isPureExpr(e.cond)
    case 'list_map':
      return isPureExpr(e.list) && isPureExpr(e.expr)
    case 'list_sort':
      return isPureExpr(e.list)
    case 'record_get':
    case 'attr_get':
    case 'chest_raw_get':
    case 'market_call':
    case 'raw_js_expr':
      return false
    case 'is_multiple':
      return isPureExpr(e.value) && isPureExpr(e.divisor)
    case 'in_range':
      return isPureExpr(e.value) && isPureExpr(e.min) && isPureExpr(e.max)
    case 'is_null':
      return isPureExpr(e.value)
    case 'binary':
      return isPureExpr(e.left) && isPureExpr(e.right)
    case 'unary':
      return isPureExpr(e.arg)
    case 'math_fn':
      return e.args.every(isPureExpr)
    case 'text_join':
      return e.parts.every(isPureExpr)
  }
}

function exprReadsRecord(e: ExprNode, scope: RecordScope, name: string): boolean {
  switch (e.kind) {
    case 'record_get':
      return (e.scope === scope && e.name === name) || (e.fallback ? exprReadsRecord(e.fallback, scope, name) : false)
    case 'raw_js_expr':
    case 'chest_raw_get':
      return true
    case 'is_multiple':
      return exprReadsRecord(e.value, scope, name) || exprReadsRecord(e.divisor, scope, name)
    case 'in_range':
      return exprReadsRecord(e.value, scope, name) || exprReadsRecord(e.min, scope, name) || exprReadsRecord(e.max, scope, name)
    case 'is_null':
      return exprReadsRecord(e.value, scope, name)
    case 'binary':
      return exprReadsRecord(e.left, scope, name) || exprReadsRecord(e.right, scope, name)
    case 'unary':
      return exprReadsRecord(e.arg, scope, name)
    case 'math_fn':
      return e.args.some((a) => exprReadsRecord(a, scope, name))
    case 'text_join':
      return e.parts.some((p) => exprReadsRecord(p, scope, name))
    case 'list_lit':
      return e.items.some((p) => exprReadsRecord(p, scope, name))
    case 'obj_lit':
      return e.entries.some((en) => exprReadsRecord(en.value, scope, name))
    case 'prop_get':
      return exprReadsRecord(e.target, scope, name)
    case 'seq_includes':
      return exprReadsRecord(e.target, scope, name) || exprReadsRecord(e.item, scope, name)
    case 'str_slice':
      return exprReadsRecord(e.target, scope, name) || exprReadsRecord(e.start, scope, name) || (e.end ? exprReadsRecord(e.end, scope, name) : false)
    case 'str_split':
      return exprReadsRecord(e.target, scope, name) || exprReadsRecord(e.sep, scope, name)
    case 'parse_int':
      return exprReadsRecord(e.text, scope, name)
    case 'is_integer':
      return exprReadsRecord(e.value, scope, name)
    case 'list_filter':
      return exprReadsRecord(e.list, scope, name) || exprReadsRecord(e.cond, scope, name)
    case 'list_map':
      return exprReadsRecord(e.list, scope, name) || exprReadsRecord(e.expr, scope, name)
    case 'list_sort':
      return exprReadsRecord(e.list, scope, name)
    case 'list_get':
      return exprReadsRecord(e.index, scope, name)
    case 'list_contains':
    case 'list_index_of':
      return exprReadsRecord(e.item, scope, name)
    default:
      return false
  }
}

function addExprs(a: ExprNode, b: ExprNode): ExprNode {
  if (a.kind === 'num_lit' && b.kind === 'num_lit') {
    return numLit(a.value + b.value)
  }
  return { kind: 'binary', op: '+', left: cloneExpr(a), right: cloneExpr(b) }
}

export function inspectAndOptimizeIR(program: BlockProgram, apply = false): {
  program: BlockProgram
  suggestions: IrOptimizationSuggestion[]
} {
  const out: BlockProgram = apply ? deepClone(program) : program
  const suggestions: IrOptimizationSuggestion[] = []

  const processList = (list: StmtNode[]) => {
    for (const s of list) {
      for (const ch of getChildStmtLists(s)) processList(ch.list)
    }
    let i = 0
    while (i < list.length - 1) {
      const a = list[i]
      const b = list[i + 1]
      if (
        a.kind === 'record_incr' &&
        b.kind === 'record_incr' &&
        a.scope === b.scope &&
        a.name === b.name &&
        !exprReadsRecord(b.delta, a.scope, a.name)
      ) {
        suggestions.push({
          id: `coalesce_rec_${a.id}_${b.id}`,
          description: `連続したメモ「${a.name}」の加算を1回に統合`,
          savedCalls: 1,
          savedFuelLabel: 'レッドストーン 0.125個',
        })
        if (apply) {
          a.delta = addExprs(a.delta, b.delta)
          list.splice(i + 1, 1)
          continue
        }
      }
      if (
        a.kind === 'attr_incr' &&
        b.kind === 'attr_incr' &&
        a.attr === b.attr &&
        !a.customCustomer &&
        !b.customCustomer &&
        isPureExpr(b.delta)
      ) {
        suggestions.push({
          id: `coalesce_attr_${a.id}_${b.id}`,
          description: `連続した会員名簿「${a.attr}」の加算を1回に統合`,
          savedCalls: 1,
          savedFuelLabel: 'レッドストーン 0.0005個',
        })
        if (apply) {
          a.delta = addExprs(a.delta, b.delta)
          list.splice(i + 1, 1)
          continue
        }
      }
      if (
        a.kind === 'record_set' &&
        b.kind === 'record_set' &&
        a.scope === b.scope &&
        a.name === b.name &&
        isPureExpr(a.value) &&
        !exprReadsRecord(b.value, a.scope, a.name)
      ) {
        suggestions.push({
          id: `dead_set_${a.id}`,
          description: `直後に上書きされるメモ「${a.name}」の不要な保存を削除`,
          savedCalls: 1,
          savedFuelLabel: 'レッドストーン 0.125個',
        })
        if (apply) {
          list.splice(i, 1)
          continue
        }
      }
      i++
    }
  }

  for (const root of getActiveStmtRoots(out)) processList(root)
  return { program: out, suggestions }
}
