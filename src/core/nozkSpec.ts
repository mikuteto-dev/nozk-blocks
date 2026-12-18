import { COMMON_MC_ITEM_KEYS, MC_ITEMS } from './mcItems'

export type ServiceId = 'chest' | 'payouts' | 'bell' | 'attrs' | 'market' | 'offers' | 'horn' | 'menus' | 'allay'

export type TriggerType =
  | 'terminal.paid'
  | 'shop.purchased'
  | 'form.submitted'
  | 'menu.clicked'
  | 'auction.listed'
  | 'decree.issued'
  | 'corp.called'

export type HopperEventType = 'offer.accepted' | 'mandate.charged' | 'mandate.ended'
export type AllEventType = TriggerType | HopperEventType

export interface TriggerSpec {
  id: TriggerType
  hatLabel: string
  shortLabel: string
  jsdocType: string
  hasCustomer: boolean
  canOpenMenu: boolean
  eventFuelIron: number
}

export const TRIGGERS: Record<TriggerType, TriggerSpec> = {
  'terminal.paid': {
    id: 'terminal.paid',
    hatLabel: 'お客さんがレジで支払ったとき',
    shortLabel: 'レジの支払い',
    jsdocType: 'TerminalPaidEvent',
    hasCustomer: true,
    canOpenMenu: true,
    eventFuelIron: 0,
  },
  'shop.purchased': {
    id: 'shop.purchased',
    hatLabel: 'チェストショップで買われたとき',
    shortLabel: 'ショップ購入',
    jsdocType: 'ShopPurchasedEvent',
    hasCustomer: true,
    canOpenMenu: false,
    eventFuelIron: 0,
  },
  'form.submitted': {
    id: 'form.submitted',
    hatLabel: 'お客さんがフォームを送ったとき',
    shortLabel: 'フォーム送信',
    jsdocType: 'FormSubmittedEvent',
    hasCustomer: true,
    canOpenMenu: true,
    eventFuelIron: 0,
  },
  'menu.clicked': {
    id: 'menu.clicked',
    hatLabel: 'メニューのボタンが押されたとき',
    shortLabel: 'メニュー操作',
    jsdocType: 'MenuClickedEvent',
    hasCustomer: true,
    canOpenMenu: true,
    eventFuelIron: 0,
  },
  'auction.listed': {
    id: 'auction.listed',
    hatLabel: 'オークションに出品されたとき',
    shortLabel: 'オークション出品',
    jsdocType: 'AuctionListedEvent',
    hasCustomer: false,
    canOpenMenu: false,
    eventFuelIron: 0.25,
  },
  'decree.issued': {
    id: 'decree.issued',
    hatLabel: '王室から布告が出たとき',
    shortLabel: '布告の発令',
    jsdocType: 'DecreeIssuedEvent',
    hasCustomer: false,
    canOpenMenu: false,
    eventFuelIron: 0.25,
  },
  'corp.called': {
    id: 'corp.called',
    hatLabel: '他の法人から公開関数が呼ばれたとき',
    shortLabel: '他法人からの呼び出し',
    jsdocType: 'CorpCalledEvent',
    hasCustomer: true,
    canOpenMenu: false,
    eventFuelIron: 0,
  },
}

export const TRIGGER_ORDER: TriggerType[] = [
  'terminal.paid',
  'shop.purchased',
  'form.submitted',
  'menu.clicked',
  'auction.listed',
  'decree.issued',
  'corp.called',
]

export const CALLED_FORBIDDEN_SERVICES: readonly ServiceId[] = ['payouts', 'horn', 'allay', 'offers']
export const ALLAY_CORP_HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/
export const ALLAY_FN_NAME_RE = /^[a-z0-9-]{1,32}$/

export interface HopperEventSpec {
  id: HopperEventType
  hatLabel: string
  shortLabel: string
  jsdocType: string
}

export const HOPPER_EVENTS: Record<HopperEventType, HopperEventSpec> = {
  'offer.accepted': {
    id: 'offer.accepted',
    hatLabel: '引き落としの申し出が承諾されたとき',
    shortLabel: '申し出の承諾',
    jsdocType: 'OfferAcceptedEvent',
  },
  'mandate.charged': {
    id: 'mandate.charged',
    hatLabel: '定期引き落としが行われたとき',
    shortLabel: '引き落とし実行',
    jsdocType: 'MandateChargedEvent',
  },
  'mandate.ended': {
    id: 'mandate.ended',
    hatLabel: '定期引き落としが終わったとき',
    shortLabel: '引き落とし終了',
    jsdocType: 'MandateEndedEvent',
  },
}

export const HOPPER_EVENT_ORDER: HopperEventType[] = ['offer.accepted', 'mandate.charged', 'mandate.ended']

export interface ServiceSpec {
  id: ServiceId
  label: string
  consoleCheckLabel: string
  friendlyLabel: string
  namespace: string
  fuelItemKey: 'COAL' | 'REDSTONE' | 'IRON_INGOT' | null
  fuelItemJa: string
  unitsPerUse: number
  feeG: number
  approxGPerItem: number
}

export const CRAFTER_FUEL = {
  itemKey: 'COAL' as const,
  itemJa: '石炭',
  unitsPerRun: 0.1,
  approxGPerItem: 12,
}

export const MARKET_METHOD_FUEL: Record<
  'get' | 'auctions' | 'auction' | 'auctionHistory' | 'decrees',
  { itemKey: 'REDSTONE' | 'IRON_INGOT'; itemJa: string; units: number; approxGPerItem: number }
> = {
  get: { itemKey: 'REDSTONE', itemJa: 'レッドストーン', units: 0.0002, approxGPerItem: 16 },
  auctions: { itemKey: 'IRON_INGOT', itemJa: '鉄インゴット', units: 0.25, approxGPerItem: 25 },
  auction: { itemKey: 'IRON_INGOT', itemJa: '鉄インゴット', units: 1, approxGPerItem: 25 },
  auctionHistory: { itemKey: 'IRON_INGOT', itemJa: '鉄インゴット', units: 0.5, approxGPerItem: 25 },
  decrees: { itemKey: 'IRON_INGOT', itemJa: '鉄インゴット', units: 0.25, approxGPerItem: 25 },
}

export const SERVICES: Record<ServiceId, ServiceSpec> = {
  chest: {
    id: 'chest',
    label: 'Chest',
    consoleCheckLabel: 'Chest (nozk.chest)',
    friendlyLabel: 'お客さん・お店のメモ',
    namespace: 'nozk.chest',
    fuelItemKey: 'REDSTONE',
    fuelItemJa: 'レッドストーン',
    unitsPerUse: 0.125,
    feeG: 0,
    approxGPerItem: 16,
  },
  payouts: {
    id: 'payouts',
    label: 'Emerald',
    consoleCheckLabel: 'Emeraldでの払い出し (nozk.payouts)',
    friendlyLabel: 'Gの還元・払い出し',
    namespace: 'nozk.payouts',
    fuelItemKey: null,
    fuelItemJa: '手数料',
    unitsPerUse: 0,
    feeG: 1,
    approxGPerItem: 1,
  },
  bell: {
    id: 'bell',
    label: 'Bell',
    consoleCheckLabel: 'Bell (nozk.bell)',
    friendlyLabel: 'お客さんへのチャット通知',
    namespace: 'nozk.bell',
    fuelItemKey: 'IRON_INGOT',
    fuelItemJa: '鉄インゴット',
    unitsPerUse: 0.2,
    feeG: 0,
    approxGPerItem: 25,
  },
  attrs: {
    id: 'attrs',
    label: 'Scoreboard',
    consoleCheckLabel: 'Scoreboard (nozk.attrs)',
    friendlyLabel: '会員名簿（ランク・累計額）',
    namespace: 'nozk.attrs',
    fuelItemKey: 'REDSTONE',
    fuelItemJa: 'レッドストーン',
    unitsPerUse: 0.0005,
    feeG: 0,
    approxGPerItem: 16,
  },
  market: {
    id: 'market',
    label: 'Spyglass',
    consoleCheckLabel: 'Spyglass (nozk.market)',
    friendlyLabel: '市場・オークション・布告の参照',
    namespace: 'nozk.market',
    fuelItemKey: 'IRON_INGOT',
    fuelItemJa: '鉄インゴット',
    unitsPerUse: 0.25,
    feeG: 0,
    approxGPerItem: 25,
  },
  offers: {
    id: 'offers',
    label: 'Hopper',
    consoleCheckLabel: 'Hopper (nozk.offers)',
    friendlyLabel: '定期引き落とし・分割の申し出',
    namespace: 'nozk.offers',
    fuelItemKey: null,
    fuelItemJa: '無料',
    unitsPerUse: 0,
    feeG: 0,
    approxGPerItem: 0,
  },
  horn: {
    id: 'horn',
    label: 'Horn',
    consoleCheckLabel: 'Horn (nozk.horn)',
    friendlyLabel: 'サーバー全体への放送',
    namespace: 'nozk.horn',
    fuelItemKey: 'IRON_INGOT',
    fuelItemJa: '鉄インゴット',
    unitsPerUse: 25,
    feeG: 0,
    approxGPerItem: 25,
  },
  menus: {
    id: 'menus',
    label: 'Shulker',
    consoleCheckLabel: 'Shulker (nozk.menus)',
    friendlyLabel: 'メニュー画面を開く',
    namespace: 'nozk.menus',
    fuelItemKey: 'IRON_INGOT',
    fuelItemJa: '鉄インゴット',
    unitsPerUse: 0.2,
    feeG: 0,
    approxGPerItem: 25,
  },
  allay: {
    id: 'allay',
    label: 'Allay',
    consoleCheckLabel: 'Allay (nozk.allay)',
    friendlyLabel: '他の法人の公開関数を呼ぶ',
    namespace: 'nozk.allay',
    fuelItemKey: 'COAL',
    fuelItemJa: '石炭',
    unitsPerUse: 1,
    feeG: 0,
    approxGPerItem: 12,
  },
}

export const SERVICE_ORDER: ServiceId[] = ['chest', 'payouts', 'bell', 'attrs', 'market', 'offers', 'horn', 'menus', 'allay']

export const DEFAULT_LIMITS = {
  cpu_ms: 50,
  mem_mb: 16,
  wall_s: 10,
  max_calls: 50,
  log_max_kb: 16,
  chest_key_max: 128,
  chest_key_max_kb: 32,
  chest_max_keys: 10000,
  payout_max: 1000,
  payout_customer_days: 30,
  /** 関数の 1 日の上限（オーナーが設定。未設定なら null） */
  payout_daily_cap: null as number | null,
  /** 関数の段階上限。1 日の上限はこれと payout_daily_cap の小さい方。超えると関数は自動停止 */
  payout_stage_cap: 500,
  /** 法人の 1 日の上限 = 直近 7 日の決済端末・チェストショップの売上 × この割合 */
  outflow_rate: 0.5,
  bell_text_max: 80,
  bell_per_customer_daily: 20,
  bell_receipts_per_payment: 2,
  horn_daily_max: 3,
  horn_interval_min: 30,
  shulker_open_window_s: 10,
  hopper_secured_ratio: 1.5,
  hopper_secured_min_play_hours: 10,
  offers_per_day: 100,
  offer_name_max: 32,
  offer_expires_max_hours: 168,
  allay_calls_per_run: 5,
} as const

export type AttrType = 'num' | 'choice' | 'bool' | 'date'

export interface ShopAttrSchema {
  key: string
  name: string
  type: AttrType
  unit?: string
  min?: number | null
  max?: number | null
  options?: string[]
  holderCap?: number | null
}

export type HornVarType = 'num' | 'player' | 'item'

export interface ShopHornTemplate {
  key: string
  text: string
  vars: Record<string, HornVarType>
}

export interface ShopTerminal {
  id: string
  name: string
}

export interface ShopChestShop {
  id: string
  name: string
  item: string
  unitPrice: number
  world: string
  x: number
  y: number
  z: number
  capacity: number
}

export type FormFieldType = 'text' | 'num' | 'player'

export interface ShopFormField {
  key: string
  label: string
  type: FormFieldType
}

export interface ShopFormDef {
  id: string
  name: string
  fields: ShopFormField[]
}

export interface ShopMenuDef {
  id: string
  name: string
  buttons: string[]
}

export interface ShopAllayEndpoint {
  fn: string
  fee: number
  byCustomerOnly?: boolean
  all?: boolean
  resultJson: string
}

export interface ShopEnvironment {
  corpName: string
  corpHandle?: string
  casinoLicensed?: boolean
  terminals: ShopTerminal[]
  shops: ShopChestShop[]
  forms: ShopFormDef[]
  menus: ShopMenuDef[]
  allayEndpoints: ShopAllayEndpoint[]
  attrs: ShopAttrSchema[]
  hornTemplates: ShopHornTemplate[]
}

export const DEFAULT_SHOP_ENV: ShopEnvironment = {
  corpName: 'ノズク商会',
  corpHandle: 'nozk-shop',
  casinoLicensed: false,
  terminals: [
    { id: '1', name: '本店のレジ' },
    { id: '2', name: '駅前支店のレジ' },
    { id: '3', name: 'VIPカウンター' },
  ],
  shops: [
    { id: '101', name: 'ダイヤ販売箱', item: 'DIAMOND', unitPrice: 120, world: 'main', x: 120, y: 64, z: -45, capacity: 1728 },
    { id: '102', name: 'パン販売箱', item: 'BREAD', unitPrice: 15, world: 'main', x: 122, y: 64, z: -45, capacity: 1728 },
  ],
  forms: [
    {
      id: 'fm_wishlist',
      name: '入荷通知フォーム',
      fields: [
        { key: 'item', label: '欲しい品ID', type: 'text' },
        { key: 'max', label: '上限価格', type: 'num' },
        { key: 'friend', label: '紹介者', type: 'player' },
      ],
    },
  ],
  menus: [
    {
      id: 'mn_3f2a9c1b7d40',
      name: '会員メニュー',
      buttons: ['exchange', 'history', 'offer'],
    },
  ],
  allayEndpoints: [
    {
      fn: 'sample-mall/add-points',
      fee: 0,
      byCustomerOnly: false,
      all: true,
      resultJson: '120',
    },
  ],
  attrs: [
    { key: 'spent', name: '累計利用額', type: 'num', unit: 'G', min: 0, max: null },
    { key: 'visits', name: '来店回数', type: 'num', unit: '回', min: 0, max: null },
    { key: 'points', name: 'ポイント', type: 'num', unit: 'pt', min: 0, max: null },
    { key: 'rank', name: '会員ランク', type: 'choice', options: ['ブロンズ', 'シルバー', 'ゴールド', 'プラチナ'] },
    { key: 'vip', name: 'VIP特典', type: 'bool' },
    { key: 'joined', name: '入会日', type: 'date' },
  ],
  // 放送テンプレは Nozk 側で審査・登録されたものしか送れない。勝手なサンプルは入れない（本番で template_not_found になる）
  hornTemplates: [],
}

export function normalizeShopEnv(raw?: Partial<ShopEnvironment> | null): ShopEnvironment {
  return {
    corpName: raw?.corpName ?? DEFAULT_SHOP_ENV.corpName,
    corpHandle: typeof raw?.corpHandle === 'string' ? raw.corpHandle : DEFAULT_SHOP_ENV.corpHandle,
    casinoLicensed: Boolean(raw?.casinoLicensed),
    terminals: Array.isArray(raw?.terminals) && raw.terminals.length > 0 ? raw.terminals : structuredClone(DEFAULT_SHOP_ENV.terminals),
    shops: Array.isArray(raw?.shops) && raw.shops.length > 0 ? raw.shops : structuredClone(DEFAULT_SHOP_ENV.shops),
    forms: Array.isArray(raw?.forms) && raw.forms.length > 0 ? raw.forms : structuredClone(DEFAULT_SHOP_ENV.forms),
    menus: Array.isArray(raw?.menus) && raw.menus.length > 0 ? raw.menus : structuredClone(DEFAULT_SHOP_ENV.menus),
    allayEndpoints:
      Array.isArray(raw?.allayEndpoints) && raw.allayEndpoints.length > 0
        ? raw.allayEndpoints
        : structuredClone(DEFAULT_SHOP_ENV.allayEndpoints),
    attrs: Array.isArray(raw?.attrs) ? raw.attrs : structuredClone(DEFAULT_SHOP_ENV.attrs),
    hornTemplates: Array.isArray(raw?.hornTemplates) ? raw.hornTemplates : [],
  }
}

/**
 * 放送の「アイテム名」変数・チェストショップ・市場で使えるアイテム辞書（ec.nozk.dev の公式テスト実行と同じ）。
 */
export const HORN_ITEMS: Record<string, string> = MC_ITEMS
export const HORN_CHOICE_KEYS: string[] = COMMON_MC_ITEM_KEYS

export function normalizeMcItemKey(raw: string): string {
  const clean = raw.trim().replace(/^minecraft:/i, '')
  return clean.toUpperCase()
}

export function resolveMcItemJa(raw: string): string {
  const key = normalizeMcItemKey(raw)
  return HORN_ITEMS[key] ?? key.toLowerCase().replaceAll('_', ' ')
}

/** 放送テンプレの変数の型（Nozk の管理画面で選ぶものと同じ表記） */
export const HORN_VAR_LABEL: Record<HornVarType, string> = { num: '数値', player: 'プレイヤー名', item: 'アイテム名' }
/** 1 つのテンプレで使える変数の数（管理画面と同じ） */
export const HORN_VAR_LIMIT = 5
export const HORN_KEY_RE = /^[a-z0-9_]{1,24}$/
export const MENU_ICON_RE = /^(?:[a-z0-9_]{1,64}|@head)$/
/** プレイヤー名として差し込める形（実在するプレイヤーであることも必要） */
export const PLAYER_NAME_RE = /^[A-Za-z0-9_.]{1,16}$/

/**
 * テンプレ本文の {変数} を拾う（管理画面と同じく、半角英小文字・数字・_ のものを先頭から 5 個まで）。
 */
export function inferHornVars(text: string, prev: Record<string, HornVarType> = {}): Record<string, HornVarType> {
  const vars: Record<string, HornVarType> = {}
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) {
    const vk = m[1]
    if (!HORN_KEY_RE.test(vk) || Object.hasOwn(vars, vk)) continue
    vars[vk] = prev[vk] ?? (vk.includes('name') || vk.includes('player') ? 'player' : vk.includes('item') ? 'item' : 'num')
    if (Object.keys(vars).length >= HORN_VAR_LIMIT) break
  }
  return vars
}

export const URL_OR_INVITE_REGEX =
  /https?:\/\/|www\.|discord\.gg|discord(?:app)?\.com|[a-z0-9-]+\.(?:com|net|org|jp|gg|io|dev|me|xyz|info|co|tv|app)(?![a-z0-9])/

export function sanitizeBellText(raw: string): string {
  return raw
    .replace(/§[\s\S]?/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]{2,}/gu, ' ')
    .trim()
}

export function hasForbiddenBellUrl(sanitized: string): boolean {
  const norm = sanitized.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '')
  return URL_OR_INVITE_REGEX.test(norm)
}
