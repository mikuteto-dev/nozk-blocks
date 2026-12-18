import * as acorn from 'acorn'
import { deepClone } from './ir'
import {
  ALLAY_CORP_HANDLE_RE,
  ALLAY_FN_NAME_RE,
  CALLED_FORBIDDEN_SERVICES,
  CRAFTER_FUEL,
  DEFAULT_LIMITS,
  HORN_ITEMS,
  HORN_KEY_RE,
  MARKET_METHOD_FUEL,
  MENU_ICON_RE,
  PLAYER_NAME_RE,
  SERVICES,
  TRIGGERS,
  hasForbiddenBellUrl,
  normalizeMcItemKey,
  resolveMcItemJa,
  sanitizeBellText,
  type AllEventType,
  type ServiceId,
  type ShopEnvironment,
  type TriggerType,
} from './nozkSpec'

export interface SimulatedPaymentInput {
  eventType?: AllEventType
  eventId?: string
  customerId: string
  customerName: string
  terminalId: string
  terminalName: string
  amount: number
  currency?: string
  createdIso?: string
  // チェストショップ (shop.purchased)
  shopId?: string
  quantity?: number
  // フォーム (form.submitted)
  formId?: string
  formValues?: Record<string, string | number>
  // メニュー (menu.clicked)
  menuId?: string
  buttonKey?: string
  // オークション (auction.listed)
  auctionLotId?: string
  auctionItem?: string
  auctionCount?: number
  auctionBuyout?: number
  auctionEnchant?: string
  // 布告 (decree.issued)
  decreeItem?: string
  decreeQuantity?: number
  decreeReward?: number
  decreeTitle?: string
  // Allay (corp.called)
  calledFn?: string
  callerId?: string
  callerName?: string
  calledArgs?: Record<string, unknown>
  calledNoCustomer?: boolean
  // Hopper イベント (offer.accepted / mandate.charged / mandate.ended)
  offerId?: string
  mandateReason?: 'completed' | 'shortfall' | 'defaulted' | 'customer' | 'corp'
  chargeShortfall?: number
  // 異常系テスト
  elapsedSec?: number
  customerOffline?: boolean
  replayCache?: ReplayEntry[]
  injectFuelEmptyAtCall?: number
}

export interface ReplayEntry {
  method: string
  argsJson: string
  result: unknown
}

export interface SimCallTrace {
  method: string
  argsJson: string
  ok: boolean
  code: string | null
  resultPreview: string
  replayed?: boolean
}

export interface SimChatFeedItem {
  kind: 'bell' | 'horn' | 'payout' | 'menu' | 'offer' | 'error' | 'system'
  toCustomerName?: string
  text: string
  subtext?: string
}

export interface SimRunResult {
  eventId: string
  eventType?: AllEventType
  customerName: string
  amount: number
  status: 'ok' | 'killed' | 'error' | 'stopped'
  errorCode: string | null
  errorMessage: string | null
  logs: string[]
  calls: SimCallTrace[]
  succeededReplayEntries: ReplayEntry[]
  feed: SimChatFeedItem[]
  payoutTotalG: number
  feeTotalG: number
  fuelUsed: Record<string, number>
  returnValue?: unknown
}

export interface SimOfferRecord {
  id: string
  to: string
  toName: string
  name: string
  payout: number | null
  amount: number
  every: 'day' | 'week' | 'month'
  total: number
  cancelable: boolean
  chargedTotal: number
  status: 'pending' | 'active' | 'ended'
  mandateId: string
}

export interface SimLotRecord {
  id: string
  itemKey: string
  itemName: string
  count: number
  buyout: number
  start: number | null
  status: 'active' | 'sold'
  final_price: number
  renamed: boolean
  enchants: string[]
  ends_at: string
  country: string
}

export interface SimulatorWorldState {
  chest: Record<string, unknown>
  attrs: Record<string, Record<string, unknown>>
  customerPaid: Record<string, number>
  customerOut: Record<string, number>
  customerBellsToday: Record<string, number>
  eventBellReceipts: Record<string, number>
  payoutIdempotency: Record<string, { id: string; to: string; amount: number }>
  offerIdempotency: Record<string, { id: string }>
  allayIdempotency: Record<string, unknown>
  offers: SimOfferRecord[]
  offerCount: number
  offersSentToday: number
  marketPrices: Record<string, number>
  marketLots: SimLotRecord[]
  payoutCount: number
  payoutTodayG: number
  corpBalanceG: number
  hornSentToday: number
  hornLastSentMinAgo: number | null
  fuelTanks: Record<'COAL' | 'REDSTONE' | 'IRON_INGOT', number>
  autoStoppedReason: string | null
  history: SimRunResult[]
}

export const SAMPLE_CUSTOMERS = [
  { id: 'cus_01_miner', name: 'Taro_MC' },
  { id: 'cus_02_farmer', name: 'Hanako_Craft' },
  { id: 'cus_03_builder', name: 'Ken_Builder' },
]

const DEFAULT_MARKET_PRICES: Record<string, number> = {
  DIAMOND: 120,
  IRON_INGOT: 25,
  GOLD_INGOT: 40,
  EMERALD: 80,
  NETHERITE_INGOT: 950,
  COAL: 12,
  REDSTONE: 16,
  BREAD: 15,
  STONE: 2,
  OAK_LOG: 8,
  DIAMOND_PICKAXE: 420,
  DIAMOND_SWORD: 280,
  ENCHANTED_BOOK: 350,
  ELYTRA: 4500,
  SHULKER_BOX: 600,
}

function createDefaultLots(): SimLotRecord[] {
  const mkSold = (id: string, itemKey: string, price: number): SimLotRecord => ({
    id,
    itemKey,
    itemName: resolveMcItemJa(itemKey),
    count: 1,
    buyout: price,
    start: null,
    status: 'sold',
    final_price: price,
    renamed: false,
    enchants: [],
    ends_at: '2026-12-20T12:00:00+09:00',
    country: 'nozk',
  })
  return [
    mkSold('1001', 'DIAMOND', 115),
    mkSold('1002', 'DIAMOND', 120),
    mkSold('1003', 'DIAMOND', 125),
    mkSold('1004', 'DIAMOND', 130),
    mkSold('1005', 'DIAMOND_PICKAXE', 400),
    mkSold('1006', 'DIAMOND_PICKAXE', 420),
    mkSold('1007', 'DIAMOND_PICKAXE', 450),
    {
      id: '2001',
      itemKey: 'DIAMOND',
      itemName: 'ダイヤモンド',
      count: 1,
      buyout: 80,
      start: null,
      status: 'active',
      final_price: 80,
      renamed: false,
      enchants: ['efficiency_5'],
      ends_at: '2026-12-21T12:00:00+09:00',
      country: 'nozk',
    },
  ]
}

export function createInitialWorldState(noFuel = false): SimulatorWorldState {
  return {
    chest: {},
    attrs: {},
    customerPaid: {},
    customerOut: {},
    customerBellsToday: {},
    eventBellReceipts: {},
    payoutIdempotency: {},
    offerIdempotency: {},
    allayIdempotency: {},
    offers: [],
    offerCount: 0,
    offersSentToday: 0,
    marketPrices: { ...DEFAULT_MARKET_PRICES },
    marketLots: createDefaultLots(),
    payoutCount: 0,
    payoutTodayG: 0,
    corpBalanceG: 200000,
    hornSentToday: 0,
    hornLastSentMinAgo: null,
    fuelTanks: noFuel
      ? { COAL: 10, REDSTONE: 0, IRON_INGOT: 0 }
      : { COAL: 500, REDSTONE: 500, IRON_INGOT: 500 },
    autoStoppedReason: null,
    history: [],
  }
}

class NozkRuntimeError extends Error {
  code: string
  autoStop: string | null
  constructor(code: string, message: string, autoStop: string | null = null) {
    super(message)
    this.code = code
    this.autoStop = autoStop
    this.name = 'NozkError'
  }
}

const RETRYABLE_CODES = new Set(['fuel_empty', 'unavailable', 'internal', 'stopped'])

function compileModuleToRunner(source: string): (
  event: unknown,
  nozk: unknown,
  consoleObj: unknown,
  mathObj: unknown,
) => Promise<unknown> {
  const ast: any = acorn.parse(source, { ecmaVersion: 2023, sourceType: 'module' })
  let transformed = source
  const edits: Array<{ start: number; end: number; text: string }> = []

  for (const stmt of ast.body) {
    if (stmt.type === 'ImportDeclaration') {
      throw new NozkRuntimeError('syntax', 'import は使用できません。')
    }
    if (stmt.type === 'ExportDefaultDeclaration') {
      const decl = stmt.declaration
      if ((decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') && decl.id) {
        edits.push({ start: stmt.start, end: decl.start, text: '' })
        edits.push({ start: stmt.end, end: stmt.end, text: `;\n__nozk_default__ = ${decl.id.name};` })
      } else {
        edits.push({ start: stmt.start, end: decl.start, text: '__nozk_default__ = ' })
      }
    } else if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.declaration) {
        edits.push({ start: stmt.start, end: stmt.declaration.start, text: '' })
      } else if (Array.isArray(stmt.specifiers)) {
        const defSpec = stmt.specifiers.find((s: any) => (s.exported?.name ?? s.exported?.value) === 'default')
        const repl = defSpec ? `__nozk_default__ = ${defSpec.local.name};` : ''
        edits.push({ start: stmt.start, end: stmt.end, text: repl })
      }
    }
  }

  edits.sort((a, b) => b.start - a.start)
  for (const e of edits) {
    transformed = transformed.slice(0, e.start) + e.text + transformed.slice(e.end)
  }

  const body = `"use strict";
const fetch = undefined;
const setTimeout = undefined;
const setInterval = undefined;
let __nozk_default__ = null;
${transformed}
if (typeof __nozk_default__ !== "function") {
  const err = new Error("export default の関数がありません。");
  err.code = "no_export";
  throw err;
}
return __nozk_default__(__event__);`

  const fn = new Function('__event__', 'nozk', 'console', 'Math', body) as (
    ev: unknown,
    nz: unknown,
    con: unknown,
    m: unknown,
  ) => Promise<unknown>
  return async (ev, nz, con, m) => {
    return await fn(ev, nz, con, m)
  }
}

export function makeJstIsoAtHour(hour?: number): string {
  const jst = new Date(Date.now() + 9 * 3600 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const hh = hour !== undefined ? pad(Math.max(0, Math.min(23, Math.floor(hour)))) : pad(jst.getUTCHours())
  return `${jst.getUTCFullYear()}-${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())}T${hh}:${pad(jst.getUTCMinutes())}:${pad(jst.getUTCSeconds())}+09:00`
}

export function buildSimulatedEventPayload(
  env: ShopEnvironment,
  world: SimulatorWorldState,
  input: SimulatedPaymentInput,
  eventId: string,
): { event: Record<string, any>; effectiveAmount: number; hasCustomer: boolean } {
  const evType: AllEventType = input.eventType ?? 'terminal.paid'
  const created = input.createdIso ?? makeJstIsoAtHour()
  const customer = { id: input.customerId, name: input.customerName }

  switch (evType) {
    case 'terminal.paid': {
      const amount = Math.max(1, Math.floor(input.amount))
      const fee = Math.round(amount * 0.01)
      const tax = Math.floor(amount * 0.03)
      return {
        effectiveAmount: amount,
        hasCustomer: true,
        event: {
          id: eventId,
          type: 'terminal.paid',
          created,
          terminal: { id: input.terminalId, name: input.terminalName },
          customer,
          amount,
          fee,
          tax,
          net: amount - fee - tax,
          currency: input.currency ?? 'G',
        },
      }
    }
    case 'shop.purchased': {
      const shop = env.shops?.find((s) => s.id === input.shopId) ?? env.shops?.[0] ?? {
        id: '101',
        name: 'ダイヤ販売箱',
        item: 'DIAMOND',
        unitPrice: 120,
        world: 'main',
        x: 120,
        y: 64,
        z: -45,
        capacity: 1728,
      }
      const qty = Math.max(1, Math.floor(input.quantity ?? 1))
      const amount = Math.max(1, Math.floor(shop.unitPrice * qty))
      const fee = Math.round(amount * 0.08)
      const tax = Math.floor((amount - fee) * 0.05)
      const itemKey = normalizeMcItemKey(shop.item)
      return {
        effectiveAmount: amount,
        hasCustomer: true,
        event: {
          id: eventId,
          type: 'shop.purchased',
          created,
          shop: { id: shop.id, world: shop.world, x: shop.x, y: shop.y, z: shop.z, country: 'nozk' },
          item: {
            id: `minecraft:${itemKey.toLowerCase()}`,
            name: resolveMcItemJa(itemKey),
            count: 1,
            renamed: false,
            enchants: [],
            potion: null,
            durability: null,
            lore: [],
            model: null,
            contents: null,
          },
          quantity: qty,
          unit_price: shop.unitPrice,
          amount,
          fee,
          tax,
          net: amount - fee - tax,
          currency: input.currency ?? 'G',
          stock: { remaining: Math.max(0, shop.capacity - qty), capacity: shop.capacity },
          customer,
        },
      }
    }
    case 'form.submitted': {
      const form = env.forms?.find((f) => f.id === input.formId) ?? env.forms?.[0] ?? {
        id: 'fm_wishlist',
        name: '入荷通知フォーム',
        fields: [
          { key: 'item', label: '欲しい品ID', type: 'text' as const },
          { key: 'max', label: '上限価格', type: 'num' as const },
        ],
      }
      const fields: Record<string, unknown> = {}
      for (const fd of form.fields) {
        const raw = input.formValues?.[fd.key]
        if (fd.type === 'num') {
          fields[fd.key] = raw !== undefined ? Number(raw) : 100
        } else if (fd.type === 'player') {
          const pName = typeof raw === 'string' && raw.trim() ? raw.trim() : SAMPLE_CUSTOMERS[1].name
          const found = SAMPLE_CUSTOMERS.find((c) => c.name.toLowerCase() === pName.toLowerCase() || c.id === pName)
          fields[fd.key] = found ? { id: found.id, name: found.name } : { id: `cus_${pName.toLowerCase()}`, name: pName }
        } else {
          fields[fd.key] = raw !== undefined ? String(raw) : 'minecraft:diamond'
        }
      }
      if (input.formValues) {
        for (const [k, v] of Object.entries(input.formValues)) {
          if (!(k in fields)) fields[k] = v
        }
      }
      return {
        effectiveAmount: 0,
        hasCustomer: true,
        event: {
          id: eventId,
          type: 'form.submitted',
          created,
          form: { id: form.id, name: form.name },
          customer,
          fields,
        },
      }
    }
    case 'menu.clicked': {
      const menu = env.menus?.find((m) => m.id === input.menuId) ?? env.menus?.[0] ?? {
        id: 'mn_3f2a9c1b7d40',
        name: '会員メニュー',
        buttons: ['exchange', 'history'],
      }
      const btnKey = input.buttonKey ?? menu.buttons[0] ?? 'exchange'
      const slot = Math.max(0, menu.buttons.indexOf(btnKey))
      return {
        effectiveAmount: 0,
        hasCustomer: true,
        event: {
          id: eventId,
          type: 'menu.clicked',
          created,
          menu: { id: menu.id, name: menu.name },
          button: { key: btnKey, slot },
          customer,
        },
      }
    }
    case 'auction.listed': {
      const itemKey = normalizeMcItemKey(input.auctionItem ?? 'DIAMOND')
      const count = Math.max(1, Math.floor(input.auctionCount ?? 1))
      const buyout = Math.max(1, Math.floor(input.auctionBuyout ?? 80))
      const lotId = input.auctionLotId ?? String(2000 + world.marketLots.length + 1)
      return {
        effectiveAmount: buyout,
        hasCustomer: false,
        event: {
          id: eventId,
          type: 'auction.listed',
          created,
          lot: { id: lotId, buyout, start: null, ends_at: '2026-12-21T12:00:00+09:00', country: 'nozk' },
          item: { id: `minecraft:${itemKey.toLowerCase()}`, count },
        },
      }
    }
    case 'decree.issued': {
      const itemKey = normalizeMcItemKey(input.decreeItem ?? 'DIAMOND')
      const quantity = Math.max(1, Math.floor(input.decreeQuantity ?? 10))
      const reward = Math.max(1, Math.floor(input.decreeReward ?? 1800))
      return {
        effectiveAmount: reward,
        hasCustomer: false,
        event: {
          id: eventId,
          type: 'decree.issued',
          created,
          decree: {
            id: `dec_${world.history.length + 1}`,
            title: input.decreeTitle ?? `${resolveMcItemJa(itemKey)}の緊急調達`,
            flavor: '王室からの調達令',
            item: `minecraft:${itemKey.toLowerCase()}`,
            quantity,
            reward,
            deadline: '2026-12-25T00:00:00+09:00',
            cap: null,
            source: 'daily',
          },
        },
      }
    }
    case 'corp.called': {
      const callId = eventId.startsWith('evt_') ? `call_${eventId.slice(4)}` : eventId
      const hasCust = !input.calledNoCustomer
      return {
        effectiveAmount: 0,
        hasCustomer: hasCust,
        event: {
          id: callId,
          type: 'corp.called',
          created,
          fn: input.calledFn || 'add-points',
          caller: {
            id: input.callerId || 'sample-shop',
            name: input.callerName || 'サンプル商店',
          },
          customer: hasCust ? { id: input.customerId, name: input.customerName } : null,
          origin: {
            type: 'terminal.paid',
            by_customer: hasCust,
          },
          args: deepClone(input.calledArgs ?? { n: 12, item: 'DIAMOND', qty: 2 }),
        },
      }
    }
    case 'offer.accepted':
    case 'mandate.charged':
    case 'mandate.ended': {
      const offer =
        world.offers.find((o) => o.id === input.offerId) ??
        world.offers[world.offers.length - 1] ?? {
          id: 'of_1',
          to: customer.id,
          toName: customer.name,
          name: '月会費',
          payout: null,
          amount: 150,
          every: 'month' as const,
          total: 1800,
          cancelable: true,
          chargedTotal: 0,
          status: 'active' as const,
          mandateId: 'md_1',
        }
      const offerCust = { id: offer.to, name: offer.toName }
      if (evType === 'offer.accepted') {
        return {
          effectiveAmount: offer.payout ?? offer.amount,
          hasCustomer: true,
          event: {
            id: eventId,
            type: 'offer.accepted',
            created,
            offer: { id: offer.id, name: offer.name },
            mandate: {
              id: offer.mandateId,
              amount: offer.amount,
              every: offer.every,
              total: offer.total,
              cancelable: offer.cancelable,
              next: created.slice(0, 10),
            },
            payout: offer.payout,
            customer: offerCust,
          },
        }
      }
      if (evType === 'mandate.charged') {
        const shortfall = Math.max(0, Math.floor(input.chargeShortfall ?? 0))
        const chargedNow = Math.max(0, offer.amount - shortfall)
        const newTotal = Math.min(offer.total, offer.chargedTotal + chargedNow)
        return {
          effectiveAmount: chargedNow,
          hasCustomer: true,
          event: {
            id: eventId,
            type: 'mandate.charged',
            created,
            mandate: { id: offer.mandateId, name: offer.name },
            charge: {
              id: `ch_${world.history.length + 1}`,
              date: created.slice(0, 10),
              amount: chargedNow,
              shortfall,
              skipped: null,
              tax: Math.floor(chargedNow * 0.03),
            },
            charged_total: newTotal,
            remaining: Math.max(0, offer.total - newTotal),
            customer: offerCust,
          },
        }
      }
      return {
        effectiveAmount: offer.chargedTotal,
        hasCustomer: true,
        event: {
          id: eventId,
          type: 'mandate.ended',
          created,
          mandate: { id: offer.mandateId, name: offer.name },
          reason: input.mandateReason ?? 'defaulted',
          charged_total: offer.chargedTotal,
          customer: offerCust,
        },
      }
    }
  }
}

export async function runSimulatedPayment(
  source: string,
  declaredServices: ServiceId[],
  env: ShopEnvironment,
  world: SimulatorWorldState,
  input: SimulatedPaymentInput,
): Promise<{ world: SimulatorWorldState; result: SimRunResult }> {
  const next: SimulatorWorldState = deepClone(world)
  if (!next.offerIdempotency) next.offerIdempotency = {}
  if (!next.allayIdempotency) next.allayIdempotency = {}
  if (!next.offers) next.offers = []
  if (!next.marketPrices) next.marketPrices = { ...DEFAULT_MARKET_PRICES }
  if (!next.marketLots) next.marketLots = createDefaultLots()

  const evType: AllEventType = input.eventType ?? 'terminal.paid'
  const seq = next.history.length + 1
  const hexId = (((seq * 2654435761) >>> 0).toString(16).padStart(8, '0')) + seq.toString(16).padStart(4, '0')
  const eventId = input.eventId ?? `evt_${hexId}`
  const { event, effectiveAmount, hasCustomer } = buildSimulatedEventPayload(env, next, input, eventId)

  if (next.autoStoppedReason) {
    const res: SimRunResult = {
      eventId,
      eventType: evType,
      customerName: hasCustomer ? event.customer.name : evType,
      amount: effectiveAmount,
      status: 'stopped',
      errorCode: 'stopped',
      errorMessage: `関数は自動停止中です（理由: ${next.autoStoppedReason}）`,
      logs: [],
      calls: [],
      succeededReplayEntries: [],
      feed: [{ kind: 'error', text: `自動停止中: ${next.autoStoppedReason}` }],
      payoutTotalG: 0,
      feeTotalG: 0,
      fuelUsed: {},
    }
    next.history = [res, ...next.history].slice(0, 50)
    return { world: next, result: res }
  }

  // オークション出品イベントなら、そのロットを市場一覧にも登録しておく（market.auction(event.lot.id) で引けるように）
  if (evType === 'auction.listed') {
    const itemKey = normalizeMcItemKey(event.item.id)
    const existingIdx = next.marketLots.findIndex((l) => l.id === event.lot.id)
    const lotRec: SimLotRecord = {
      id: event.lot.id,
      itemKey,
      itemName: resolveMcItemJa(itemKey),
      count: event.item.count,
      buyout: event.lot.buyout,
      start: event.lot.start,
      status: 'active',
      final_price: event.lot.buyout,
      renamed: false,
      enchants: input.auctionEnchant ? [input.auctionEnchant] : [],
      ends_at: event.lot.ends_at,
      country: event.lot.country,
    }
    if (existingIdx >= 0) next.marketLots[existingIdx] = lotRec
    else next.marketLots.push(lotRec)
  }

  // Hopper ライフサイクル状態更新
  if (evType === 'offer.accepted' && input.offerId) {
    const ofRec = next.offers.find((o) => o.id === input.offerId)
    if (ofRec) ofRec.status = 'active'
  } else if (evType === 'mandate.charged' && input.offerId) {
    const ofRec = next.offers.find((o) => o.id === input.offerId)
    if (ofRec) {
      ofRec.chargedTotal = event.charged_total
      next.customerPaid[ofRec.to] = (next.customerPaid[ofRec.to] ?? 0) + event.charge.amount
      if (ofRec.chargedTotal >= ofRec.total) ofRec.status = 'ended'
    }
  } else if (evType === 'mandate.ended' && input.offerId) {
    const ofRec = next.offers.find((o) => o.id === input.offerId)
    if (ofRec) ofRec.status = 'ended'
  }

  const knownPlayers = new Set([...SAMPLE_CUSTOMERS.map((c) => c.name), input.customerName].map((n) => n.toLowerCase()))

  const alreadySeenEvent = next.history.some((h) => h.eventId === eventId)
  if (!alreadySeenEvent && hasCustomer) {
    if (evType === 'terminal.paid' || evType === 'shop.purchased') {
      next.customerPaid[event.customer.id] = (next.customerPaid[event.customer.id] ?? 0) + effectiveAmount
    } else if (!next.customerPaid[event.customer.id]) {
      // フォーム・メニュー利用客も既知顧客として扱う（少額の来店実績を付与）
      next.customerPaid[event.customer.id] = 1000
    }
  }

  const fuelUsed: Record<string, number> = {}
  const consumeFuel = (item: 'COAL' | 'REDSTONE' | 'IRON_INGOT', qty: number, svcLabel: string) => {
    if (qty <= 0) return () => {}
    if (next.fuelTanks[item] < qty) {
      throw new NozkRuntimeError('fuel_empty', `${svcLabel}の燃料（${item}）が不足しています。`)
    }
    next.fuelTanks[item] = Math.round((next.fuelTanks[item] - qty) * 1e6) / 1e6
    fuelUsed[item] = Math.round(((fuelUsed[item] ?? 0) + qty) * 1e6) / 1e6
    return () => {
      next.fuelTanks[item] = Math.round((next.fuelTanks[item] + qty) * 1e6) / 1e6
      fuelUsed[item] = Math.max(0, Math.round(((fuelUsed[item] ?? 0) - qty) * 1e6) / 1e6)
    }
  }

  const logs: string[] = []
  const calls: SimCallTrace[] = []
  const succeededReplayEntries: ReplayEntry[] = []
  const feed: SimChatFeedItem[] = []
  let payoutTotalG = 0
  let feeTotalG = 0
  let callCount = 0
  let allayCallsInRun = 0
  const isKnownCustomer = (custId: string): boolean =>
    Boolean(next.customerPaid[custId]) ||
    SAMPLE_CUSTOMERS.some((c) => c.id === custId) ||
    (hasCustomer && event.customer?.id === custId)
  const isScoreboardEligible = (custId: string): boolean =>
    Boolean(next.customerPaid[custId]) ||
    (hasCustomer && event.customer?.id === custId && (evType !== 'corp.called' || Boolean(event.origin?.by_customer)))
  const declared = new Set(declaredServices)

  try {
    consumeFuel('COAL', CRAFTER_FUEL.unitsPerRun, 'Crafter')
    if (evType in TRIGGERS && TRIGGERS[evType as TriggerType].eventFuelIron > 0) {
      consumeFuel('IRON_INGOT', TRIGGERS[evType as TriggerType].eventFuelIron, 'Spyglass')
    }
  } catch (err: any) {
    const res: SimRunResult = {
      eventId,
      eventType: evType,
      customerName: hasCustomer ? event.customer.name : evType,
      amount: effectiveAmount,
      status: 'killed',
      errorCode: 'fuel_empty',
      errorMessage: err.message,
      logs,
      calls,
      succeededReplayEntries,
      feed: [{ kind: 'error', text: err.message }],
      payoutTotalG: 0,
      feeTotalG: 0,
      fuelUsed,
    }
    next.history = [res, ...next.history].slice(0, 50)
    return { world: next, result: res }
  }

  const encoder = new TextEncoder()
  const guardCall = async <T>(svc: ServiceId, method: string, rawArgs: unknown, fn: () => T): Promise<T> => {
    const fullMethod = `${svc}.${method}`
    const callIdx = callCount
    if (callCount >= DEFAULT_LIMITS.max_calls) {
      const err = new NozkRuntimeError('limit_calls', `1回の実行で呼べるのは ${DEFAULT_LIMITS.max_calls} 回までです。`)
      calls.push({ method: fullMethod, argsJson: JSON.stringify(rawArgs), ok: false, code: err.code, resultPreview: '' })
      throw err
    }
    callCount++
    if (svc === 'allay' && method === 'call') {
      allayCallsInRun++
      if (evType === 'corp.called') {
        const err = new NozkRuntimeError('nested_call', '呼び出された関数から、他の法人の公開関数は呼び出せません')
        calls.push({ method: fullMethod, argsJson: JSON.stringify(rawArgs), ok: false, code: err.code, resultPreview: '' })
        throw err
      }
    }
    if (evType === 'corp.called' && CALLED_FORBIDDEN_SERVICES.includes(svc)) {
      const err = new NozkRuntimeError('not_declared', '呼び出された実行では、このサービスは使えません')
      calls.push({ method: fullMethod, argsJson: JSON.stringify(rawArgs), ok: false, code: err.code, resultPreview: '' })
      throw err
    }
    const serialized = JSON.stringify(rawArgs) ?? 'null'
    if (encoder.encode(serialized).length > 64 * 1024) {
      const err = new NozkRuntimeError('too_large', '引数が64KBを超えています。')
      calls.push({ method: fullMethod, argsJson: '(64KB超過)', ok: false, code: err.code, resultPreview: '' })
      throw err
    }
    if (!declared.has(svc)) {
      const err = new NozkRuntimeError('not_declared', `${SERVICES[svc].label} が［使用するサービス］で宣言されていません。`)
      calls.push({ method: fullMethod, argsJson: serialized, ok: false, code: err.code, resultPreview: '' })
      throw err
    }

    const replayHit = input.replayCache?.[callIdx]
    if (replayHit && replayHit.method === fullMethod && replayHit.argsJson === serialized) {
      const cloned = deepClone(replayHit.result) as T
      calls.push({
        method: fullMethod,
        argsJson: serialized,
        ok: true,
        code: null,
        resultPreview: JSON.stringify(cloned),
        replayed: true,
      })
      succeededReplayEntries[callIdx] = deepClone(replayHit)
      return cloned
    }

    if (input.injectFuelEmptyAtCall !== undefined && callCount === input.injectFuelEmptyAtCall) {
      const err = new NozkRuntimeError('fuel_empty', `${SERVICES[svc].label}の燃料が一時的に空になりました（模擬注入）。`)
      calls.push({ method: fullMethod, argsJson: serialized, ok: false, code: 'fuel_empty', resultPreview: err.message })
      throw err
    }

    try {
      const out = fn()
      calls.push({
        method: fullMethod,
        argsJson: serialized,
        ok: true,
        code: null,
        resultPreview: JSON.stringify(out),
      })
      succeededReplayEntries[callIdx] = {
        method: fullMethod,
        argsJson: serialized,
        result: deepClone(out),
      }
      return out
    } catch (err: any) {
      if (err?.autoStop) {
        next.autoStoppedReason = err.autoStop
      }
      const code = err?.code ?? 'internal'
      calls.push({
        method: fullMethod,
        argsJson: serialized,
        ok: false,
        code,
        resultPreview: err?.message ?? '',
      })
      throw err
    }
  }

  const checkKey = (k: unknown, errCode = 'bad_key') => {
    if (typeof k !== 'string' || [...k].length < 1 || [...k].length > 128 || k.includes('\0')) {
      throw new NozkRuntimeError(errCode, 'キーは1〜128文字の文字列で指定してください。')
    }
  }

  const resolveCustomerLabel = (cid: string) => {
    if (hasCustomer && cid === event.customer.id) return event.customer.name
    return SAMPLE_CUSTOMERS.find((c) => c.id === cid)?.name ?? cid
  }

  const nozk = Object.freeze({
    chest: Object.freeze({
      get: (key: string) =>
        guardCall('chest', 'get', { key }, () => {
          checkKey(key)
          return Object.hasOwn(next.chest, key) ? deepClone(next.chest[key]) : null
        }),
      set: (key: string, value: unknown) =>
        guardCall('chest', 'set', { key, value }, () => {
          const refund = consumeFuel('REDSTONE', SERVICES.chest.unitsPerUse, 'Chest')
          try {
            checkKey(key)
            const json = JSON.stringify(value)
            if (json === undefined || json.includes('\\u0000')) {
              throw new NozkRuntimeError('bad_value', 'JSONに変換できない値です。')
            }
            if (encoder.encode(json).length > DEFAULT_LIMITS.chest_key_max_kb * 1024) {
              throw new NozkRuntimeError('value_too_large', '値が32KBを超えています。')
            }
            if (!Object.hasOwn(next.chest, key) && Object.keys(next.chest).length >= DEFAULT_LIMITS.chest_max_keys) {
              throw new NozkRuntimeError('too_many_keys', '保存キー数が上限（10,000件）に達しています。')
            }
            next.chest[key] = JSON.parse(json)
            return null
          } catch (e) {
            refund()
            throw e
          }
        }),
      incr: (key: string, n = 1) =>
        guardCall('chest', 'incr', { key, n }, () => {
          const refund = consumeFuel('REDSTONE', SERVICES.chest.unitsPerUse, 'Chest')
          try {
            checkKey(key)
            if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) {
              throw new NozkRuntimeError('bad_number', '加算する数は有限の数値を指定してください。')
            }
            const cur = Object.hasOwn(next.chest, key) ? next.chest[key] : 0
            if (typeof cur !== 'number') {
              throw new NozkRuntimeError('not_a_number', '現在の値が数値ではないため加算できません。')
            }
            const updated = cur + n
            if (Math.abs(updated) > Number.MAX_SAFE_INTEGER) {
              throw new NozkRuntimeError('bad_number', '加算後の値が 2^53 を超えています。')
            }
            next.chest[key] = updated
            return updated
          } catch (e) {
            refund()
            throw e
          }
        }),
      delete: (key: string) =>
        guardCall('chest', 'delete', { key }, () => {
          checkKey(key)
          delete next.chest[key]
          return null
        }),
    }),
    payouts: Object.freeze({
      create: (params: { to: string; amount: number; key: string; memo?: string }) =>
        guardCall('payouts', 'create', params, () => {
          if (!params || typeof params !== 'object' || typeof params.to !== 'string' || typeof params.key !== 'string') {
            throw new NozkRuntimeError('bad_args', 'to と key は文字列で指定してください。')
          }
          if (typeof params.amount !== 'number' || !Number.isInteger(params.amount) || params.amount < 1) {
            throw new NozkRuntimeError('bad_amount', '払い出し額は1以上の整数で指定してください。')
          }
          checkKey(params.key)
          if (params.memo != null && (typeof params.memo !== 'string' || [...params.memo].length > 64)) {
            throw new NozkRuntimeError('bad_memo', 'memo は64文字以内の文字列にしてください。')
          }
          if (Object.hasOwn(next.payoutIdempotency, params.key)) {
            feed.push({
              kind: 'system',
              text: `重複防止キー (${params.key}) により二重払い出しをスキップしました`,
            })
            return { ...next.payoutIdempotency[params.key] }
          }
          if (params.amount > DEFAULT_LIMITS.payout_max) {
            throw new NozkRuntimeError('payout_max', `1回の払い出し上限（${DEFAULT_LIMITS.payout_max}G）を超えています。`)
          }
          const paidByCustomer = next.customerPaid[params.to]
          if (!paidByCustomer) {
            throw new NozkRuntimeError('not_customer', '支払い実績のない顧客には払い出せません。')
          }
          const alreadyPaidOut = next.customerOut[params.to] ?? 0
          if (alreadyPaidOut + params.amount > paidByCustomer) {
            throw new NozkRuntimeError(
              'payout_customer_cap',
              `顧客の支払総額上限を超えています（残り ${Math.max(0, paidByCustomer - alreadyPaidOut)}G まで還元可能）。`,
            )
          }
          const caps = [DEFAULT_LIMITS.payout_daily_cap, DEFAULT_LIMITS.payout_stage_cap].filter((c): c is number => c !== null)
          if (caps.length > 0 && next.payoutTodayG + params.amount > Math.min(...caps)) {
            throw new NozkRuntimeError(
              'payout_cap',
              `この関数の今日の払い出しが上限(${Math.min(...caps).toLocaleString('en-US')}G)を超えるため、関数を止めました`,
              'payout_cap',
            )
          }
          const sales = Object.values(next.customerPaid).reduce((a, b) => a + b, 0)
          const corpCap = Math.floor(sales * DEFAULT_LIMITS.outflow_rate)
          if (next.payoutTodayG + params.amount > corpCap) {
            throw new NozkRuntimeError(
              'payout_corp_cap',
              `法人の今日の払い出しが上限(${corpCap.toLocaleString('en-US')}G)を超えています。上限は直近 7 日の売上から決まります`,
            )
          }
          const feeG = SERVICES.payouts.feeG
          if (next.corpBalanceG < params.amount + feeG) {
            throw new NozkRuntimeError('insufficient_funds', '法人口座の残高が不足しています。')
          }
          next.corpBalanceG -= params.amount + feeG
          next.customerOut[params.to] = alreadyPaidOut + params.amount
          next.payoutTodayG += params.amount
          payoutTotalG += params.amount
          feeTotalG += feeG
          const rec = { id: `po_${++next.payoutCount}`, to: params.to, amount: params.amount }
          next.payoutIdempotency[params.key] = rec
          feed.push({
            kind: 'payout',
            toCustomerName: resolveCustomerLabel(params.to),
            text: `${params.amount.toLocaleString('ja-JP')}G を還元しました`,
            subtext: params.memo ? `明細: ${params.memo}（手数料 ${feeG}G）` : `手数料 ${feeG}G`,
          })
          return rec
        }),
    }),
    bell: Object.freeze({
      send: (params: { to: string; text: string }) =>
        guardCall('bell', 'send', params, () => {
          const refund = consumeFuel('IRON_INGOT', SERVICES.bell.unitsPerUse, 'Bell')
          try {
            if (!params || typeof params !== 'object' || typeof params.to !== 'string' || typeof params.text !== 'string') {
              throw new NozkRuntimeError('bad_args', 'to と text は文字列で指定してください。')
            }
            if (!next.customerPaid[params.to]) {
              throw new NozkRuntimeError('not_customer', '利用実績のある顧客にのみ通知を送れます。')
            }
            const clean = sanitizeBellText(params.text)
            if (!clean) throw new NozkRuntimeError('bad_text', '通知の文面が空です。')
            if ([...clean].length > DEFAULT_LIMITS.bell_text_max) {
              throw new NozkRuntimeError('bad_text', `通知は${DEFAULT_LIMITS.bell_text_max}文字までです（現在 ${[...clean].length} 文字）。`)
            }
            if (hasForbiddenBellUrl(clean)) {
              throw new NozkRuntimeError('bad_text', '通知にURLや招待リンクは含められません。')
            }
            const exemptEligible =
              hasCustomer &&
              (evType === 'terminal.paid' || evType === 'shop.purchased' || evType === 'menu.clicked' || evType === 'form.submitted') &&
              params.to === event.customer.id
            const receiptsUsed = next.eventBellReceipts[eventId] ?? 0
            if (exemptEligible && receiptsUsed < DEFAULT_LIMITS.bell_receipts_per_payment) {
              next.eventBellReceipts[eventId] = receiptsUsed + 1
            } else {
              const daily = next.customerBellsToday[params.to] ?? 0
              if (daily + 1 > DEFAULT_LIMITS.bell_per_customer_daily) {
                refund()
                return { sent: false }
              }
              next.customerBellsToday[params.to] = daily + 1
            }
            feed.push({
              kind: 'bell',
              toCustomerName: resolveCustomerLabel(params.to),
              text: `${env.corpName} → ${resolveCustomerLabel(params.to)}: ${clean}`,
            })
            return { sent: true }
          } catch (e) {
            refund()
            throw e
          }
        }),
    }),
    attrs: Object.freeze({
      get: (customer: string, attr: string) =>
        guardCall('attrs', 'get', { customer, attr }, () => {
          if (typeof customer !== 'string' || typeof attr !== 'string') {
            throw new NozkRuntimeError('bad_args', 'customer と attr は文字列で指定してください。')
          }
          const schema = env.attrs.find((a) => a.key === attr)
          if (!schema) throw new NozkRuntimeError('attr_not_found', `属性「${attr}」が定義されていません。`)
          return next.attrs[customer]?.[attr] ?? null
        }),
      set: (customer: string, attr: string, value: unknown) =>
        guardCall('attrs', 'set', { customer, attr, value }, () => {
          const refund = consumeFuel('REDSTONE', SERVICES.attrs.unitsPerUse, 'Scoreboard')
          try {
            if (typeof customer !== 'string' || typeof attr !== 'string') {
              throw new NozkRuntimeError('bad_args', 'customer と attr は文字列で指定してください。')
            }
            const schema = env.attrs.find((a) => a.key === attr)
            if (!schema) throw new NozkRuntimeError('attr_not_found', `属性「${attr}」が定義されていません。`)
            if (!isScoreboardEligible(customer)) throw new NozkRuntimeError('not_customer', '利用実績のない顧客です。')
            if (value !== null) {
              if (schema.type === 'num' && (typeof value !== 'number' || !Number.isFinite(value))) {
                throw new NozkRuntimeError('invalid_value', `属性「${schema.name}」には数値を指定してください。`)
              }
              if (schema.type === 'choice' && (typeof value !== 'string' || (schema.options && !schema.options.includes(value)))) {
                throw new NozkRuntimeError('invalid_value', `属性「${schema.name}」の選択肢にない値です: ${String(value)}`)
              }
              if (schema.type === 'bool' && typeof value !== 'boolean') {
                throw new NozkRuntimeError('invalid_value', `属性「${schema.name}」には真偽値を指定してください。`)
              }
              if (schema.type === 'date' && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
                throw new NozkRuntimeError('invalid_value', '日付は YYYY-MM-DD 形式で指定してください。')
              }
            }
            if (!next.attrs[customer]) next.attrs[customer] = {}
            if (value === null) delete next.attrs[customer][attr]
            else next.attrs[customer][attr] = value
            return null
          } catch (e) {
            refund()
            throw e
          }
        }),
      incr: (customer: string, attr: string, by = 1) =>
        guardCall('attrs', 'incr', { customer, attr, by }, () => {
          const refund = consumeFuel('REDSTONE', SERVICES.attrs.unitsPerUse, 'Scoreboard')
          try {
            if (typeof customer !== 'string' || typeof attr !== 'string') {
              throw new NozkRuntimeError('bad_args', 'customer と attr は文字列で指定してください。')
            }
            const schema = env.attrs.find((a) => a.key === attr)
            if (!schema) throw new NozkRuntimeError('attr_not_found', `属性「${attr}」が定義されていません。`)
            if (schema.type !== 'num') throw new NozkRuntimeError('invalid_value', '数値型の属性にのみ加算できます。')
            if (!isScoreboardEligible(customer)) throw new NozkRuntimeError('not_customer', '利用実績のない顧客です。')
            if (typeof by !== 'number' || !Number.isFinite(by)) {
              throw new NozkRuntimeError('invalid_value', '加算する数は数値を指定してください。')
            }
            if (!next.attrs[customer]) next.attrs[customer] = {}
            const cur = typeof next.attrs[customer][attr] === 'number' ? (next.attrs[customer][attr] as number) : 0
            const updated = cur + by
            if (schema.min != null && updated < schema.min) throw new NozkRuntimeError('invalid_value', '最小値を下回ります。')
            if (schema.max != null && updated > schema.max) throw new NozkRuntimeError('invalid_value', '最大値を超えています。')
            next.attrs[customer][attr] = updated
            return updated
          } catch (e) {
            refund()
            throw e
          }
        }),
    }),
    market: Object.freeze({
      get: (item: string) =>
        guardCall('market', 'get', { item }, () => {
          const refund = consumeFuel('REDSTONE', MARKET_METHOD_FUEL.get.units, 'Spyglass')
          try {
            if (typeof item !== 'string' || !item.trim() || item.length > 80) {
              throw new NozkRuntimeError('bad_args', '品目IDは1〜80文字の文字列で指定してください。')
            }
            const key = normalizeMcItemKey(item)
            if (!Object.hasOwn(HORN_ITEMS, key)) {
              throw new NozkRuntimeError('item_not_found', `上場していない品目です: ${item}`)
            }
            const price = next.marketPrices[key] ?? 50
            return {
              key: `minecraft:${key.toLowerCase()}`,
              price,
              basePrice: price,
              stock: 1200,
              change24h: 0.02,
              history: [price, price, price, price, price, price, price],
              updated: event.created,
            }
          } catch (e) {
            refund()
            throw e
          }
        }),
      auctions: (params?: { item?: string; limit?: number }) =>
        guardCall('market', 'auctions', params ?? {}, () => {
          const refund = consumeFuel('IRON_INGOT', MARKET_METHOD_FUEL.auctions.units, 'Spyglass')
          try {
            if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) {
              throw new NozkRuntimeError('bad_args', 'params はオブジェクトで指定してください。')
            }
            const limit = params?.limit ?? 20
            if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
              throw new NozkRuntimeError('bad_args', 'limit は1〜50の整数で指定してください。')
            }
            const filterKey = params?.item ? normalizeMcItemKey(params.item) : null
            const lots = next.marketLots
              .filter((l) => l.status === 'active' && (!filterKey || l.itemKey === filterKey))
              .slice(0, limit)
              .map((l) => ({
                id: l.id,
                item: `minecraft:${l.itemKey.toLowerCase()}`,
                count: l.count,
                buyout: l.buyout,
                start: l.start,
                ends_at: l.ends_at,
                country: l.country,
              }))
            return { lots }
          } catch (e) {
            refund()
            throw e
          }
        }),
      auction: (id: string) =>
        guardCall('market', 'auction', { id }, () => {
          if (typeof id !== 'string' || !/^[0-9]{1,30}$/.test(id)) {
            throw new NozkRuntimeError('bad_args', 'ロットIDは数字の文字列で指定してください。')
          }
          const found = next.marketLots.find((l) => l.id === id)
          if (!found) return null // 見つからない場合は燃料を消費しない
          consumeFuel('IRON_INGOT', MARKET_METHOD_FUEL.auction.units, 'Spyglass')
          return {
            id: found.id,
            status: found.status,
            buyout: found.buyout,
            start: found.start,
            final_price: found.final_price,
            ends_at: found.ends_at,
            country: found.country,
            seller: { name: 'Seller_MC', kind: 'player' as const },
            item: {
              id: `minecraft:${found.itemKey.toLowerCase()}`,
              name: found.itemName,
              count: found.count,
              renamed: found.renamed,
              enchants: [...found.enchants],
              potion: null,
              durability: null,
              lore: [],
              model: null,
              contents: null,
            },
          }
        }),
      auctionHistory: (params: { item: string; days?: number; limit?: number }) =>
        guardCall('market', 'auctionHistory', params, () => {
          const refund = consumeFuel('IRON_INGOT', MARKET_METHOD_FUEL.auctionHistory.units, 'Spyglass')
          try {
            if (!params || typeof params !== 'object' || typeof params.item !== 'string' || !params.item.trim()) {
              throw new NozkRuntimeError('bad_args', 'item を文字列で指定してください。')
            }
            const days = params.days ?? 30
            const limit = params.limit ?? 20
            if (!Number.isInteger(days) || days < 1 || days > 30 || !Number.isInteger(limit) || limit < 1 || limit > 50) {
              throw new NozkRuntimeError('bad_args', 'days は1〜30、limit は1〜50の整数で指定してください。')
            }
            const key = normalizeMcItemKey(params.item)
            const lots = next.marketLots
              .filter((l) => l.status === 'sold' && l.itemKey === key)
              .slice(0, limit)
              .map((l) => ({
                id: l.id,
                item: `minecraft:${l.itemKey.toLowerCase()}`,
                count: l.count,
                buyout: l.buyout,
                final_price: l.final_price,
                sold_at: event.created,
                country: l.country,
              }))
            return { lots }
          } catch (e) {
            refund()
            throw e
          }
        }),
      decrees: () =>
        guardCall('market', 'decrees', {}, () => {
          consumeFuel('IRON_INGOT', MARKET_METHOD_FUEL.decrees.units, 'Spyglass')
          return {
            decrees: [
              {
                id: 'dec_1',
                title: 'ダイヤモンドの緊急調達',
                flavor: '王室からの調達令',
                item: 'minecraft:diamond',
                quantity: 10,
                reward: 1800,
                deadline: '2026-12-25T00:00:00+09:00',
                cap: null,
                source: 'daily',
                delivered: 2,
                participants: 1,
              },
            ],
          }
        }),
    }),
    offers: Object.freeze({
      create: (params: {
        to: string
        name: string
        payout?: number
        mandate: { amount: number; every: 'day' | 'week' | 'month'; total: number; cancelable: boolean; start?: string }
        expiresInHours?: number
        key: string
      }) =>
        guardCall('offers', 'create', params, () => {
          if (!params || typeof params !== 'object' || typeof params.to !== 'string' || typeof params.name !== 'string' || typeof params.key !== 'string') {
            throw new NozkRuntimeError('bad_args', 'to, name, key は文字列で指定してください。')
          }
          checkKey(params.key, 'bad_args')
          const cleanName = sanitizeBellText(params.name)
          if ([...cleanName].length < 1 || [...cleanName].length > DEFAULT_LIMITS.offer_name_max || hasForbiddenBellUrl(cleanName)) {
            throw new NozkRuntimeError('bad_args', 'name は1〜32文字（URL不可）で指定してください。')
          }
          const m = params.mandate
          if (
            !m ||
            typeof m !== 'object' ||
            !Number.isInteger(m.amount) ||
            m.amount < 1 ||
            !['day', 'week', 'month'].includes(m.every) ||
            !Number.isInteger(m.total) ||
            m.total < m.amount ||
            typeof m.cancelable !== 'boolean'
          ) {
            throw new NozkRuntimeError('bad_args', 'mandate の形式が正しくありません。')
          }
          if (m.start !== undefined && (typeof m.start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(m.start))) {
            throw new NozkRuntimeError('bad_args', 'mandate.start は YYYY-MM-DD 形式で指定してください。')
          }
          if (
            params.expiresInHours !== undefined &&
            (!Number.isInteger(params.expiresInHours) || params.expiresInHours < 1 || params.expiresInHours > DEFAULT_LIMITS.offer_expires_max_hours)
          ) {
            throw new NozkRuntimeError('bad_args', 'expiresInHours は1〜168時間の整数で指定してください。')
          }
          if (m.cancelable) {
            if (params.payout !== undefined && params.payout !== null) {
              throw new NozkRuntimeError('payout_not_allowed', '解約できる申し出には payout を指定できません。')
            }
          } else {
            if (!Number.isInteger(params.payout) || (params.payout ?? 0) < 1) {
              throw new NozkRuntimeError('payout_required', '解約できない申し出には1G以上の整数 payout が必要です。')
            }
            if (m.total > Math.floor((params.payout as number) * DEFAULT_LIMITS.hopper_secured_ratio)) {
              throw new NozkRuntimeError(
                'total_too_large',
                `total が payout の上限倍率（${DEFAULT_LIMITS.hopper_secured_ratio}倍）を超えています。`,
              )
            }
          }
          if (Object.hasOwn(next.offerIdempotency, params.key)) {
            return { ...next.offerIdempotency[params.key] }
          }
          if (!next.customerPaid[params.to]) {
            throw new NozkRuntimeError('not_customer', '利用実績のない顧客には申し出を送れません。')
          }
          if (next.offers.some((o) => o.to === params.to && o.status === 'pending')) {
            throw new NozkRuntimeError('pending_exists', 'この顧客には回答待ちの申し出がすでに1件あります。')
          }
          if (next.offersSentToday >= DEFAULT_LIMITS.offers_per_day) {
            throw new NozkRuntimeError('offers_per_day', '1日の申し出送信上限に達しています。')
          }
          const id = `of_${++next.offerCount}`
          const mandateId = `md_${next.offerCount}`
          next.offersSentToday++
          next.offerIdempotency[params.key] = { id }
          const toName = resolveCustomerLabel(params.to)
          next.offers.push({
            id,
            to: params.to,
            toName,
            name: cleanName,
            payout: m.cancelable ? null : (params.payout as number),
            amount: m.amount,
            every: m.every,
            total: m.total,
            cancelable: m.cancelable,
            chargedTotal: 0,
            status: 'pending',
            mandateId,
          })
          const everyJa = m.every === 'day' ? '毎日' : m.every === 'week' ? '毎週' : '毎月'
          feed.push({
            kind: 'offer',
            toCustomerName: toName,
            text: `[申し出] ${toName} へ「${cleanName}」（${everyJa} ${m.amount}G / 計 ${m.total}G${m.cancelable ? '・解約可' : `・前払い ${params.payout}G`}）`,
            subtext: '下の［契約（Hopper）］から承諾・引き落とし・延滞終了を試せます',
          })
          return { id }
        }),
    }),
    horn: Object.freeze({
      send: (template: string, values: Record<string, unknown> = {}) =>
        guardCall('horn', 'send', { template, values }, () => {
          const refund = consumeFuel('IRON_INGOT', SERVICES.horn.unitsPerUse, 'Horn')
          try {
            if (typeof template !== 'string' || (values !== null && (typeof values !== 'object' || Array.isArray(values)))) {
              throw new NozkRuntimeError('bad_args', '引数 template は文字列、values は省略するか object で渡してください')
            }
            const tpl = HORN_KEY_RE.test(template) ? env.hornTemplates.find((t) => t.key === template) : undefined
            if (!tpl) throw new NozkRuntimeError('template_not_found', 'テンプレートがないか、公開していません')
            const vObj = values ?? {}
            const expectedKeys = Object.keys(tpl.vars)
            const badValue = () => new NozkRuntimeError('invalid_value', '差し込めない値です')
            if (Object.keys(vObj).length !== expectedKeys.length || !expectedKeys.every((k) => Object.hasOwn(vObj, k))) {
              throw badValue()
            }
            for (const [k, vt] of Object.entries(tpl.vars)) {
              const val = vObj[k]
              if (vt === 'num') {
                if (typeof val !== 'number' || !Number.isFinite(val) || Math.abs(Math.trunc(val)) > 2 ** 53) throw badValue()
              } else if (vt === 'player') {
                if (typeof val !== 'string' || !PLAYER_NAME_RE.test(val) || !knownPlayers.has(val.toLowerCase())) throw badValue()
              } else if (vt === 'item') {
                if (typeof val !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(val) || !Object.hasOwn(HORN_ITEMS, val.toUpperCase())) {
                  throw badValue()
                }
              } else {
                throw badValue()
              }
            }
            if (next.hornSentToday >= DEFAULT_LIMITS.horn_daily_max) {
              throw new NozkRuntimeError('horn_limit', '1日の放送の上限を超えました')
            }
            if (next.hornLastSentMinAgo !== null && next.hornLastSentMinAgo < DEFAULT_LIMITS.horn_interval_min) {
              throw new NozkRuntimeError('horn_interval', `前回の放送から${DEFAULT_LIMITS.horn_interval_min}分たっていません`)
            }
            const rendered = tpl.text.replace(/\{([^{}]*)\}/g, (m, k) => {
              if (!Object.hasOwn(tpl.vars, k)) return m
              const val = vObj[k]
              const vt = tpl.vars[k]
              if (vt === 'num') {
                const n = val as number
                const s = Number.isInteger(n) ? n.toLocaleString('en-US') : Number(n.toFixed(2)).toLocaleString('en-US', { maximumFractionDigits: 2 })
                return s === '-0' ? '0' : s
              }
              if (vt === 'item') return HORN_ITEMS[String(val).toUpperCase()]
              return String(val)
            })
            next.hornSentToday += 1
            next.hornLastSentMinAgo = 0
            feed.push({
              kind: 'horn',
              text: `[放送] [${env.corpName}] ${rendered}`,
            })
            return { id: `horn_${next.hornSentToday}` }
          } catch (e) {
            refund()
            throw e
          }
        }),
    }),
    menus: Object.freeze({
      open: (params: {
        to: string
        menu: string
        values?: Record<string, number | string>
        buttons?: Record<string, { icon?: string; amount?: number; hidden?: boolean }>
      }) =>
        guardCall('menus', 'open', params, () => {
          const refund = consumeFuel('IRON_INGOT', SERVICES.menus.unitsPerUse, 'Shulker')
          try {
            if (!params || typeof params !== 'object' || typeof params.to !== 'string' || typeof params.menu !== 'string' || !params.menu.trim()) {
              throw new NozkRuntimeError('bad_args', 'to と menu は文字列で指定してください。')
            }
            const canOpenTrigger = evType === 'terminal.paid' || evType === 'form.submitted' || evType === 'menu.clicked'
            if (!canOpenTrigger || (input.elapsedSec ?? 0) >= DEFAULT_LIMITS.shulker_open_window_s) {
              throw new NozkRuntimeError('not_now', '顧客の操作から時間が経っているか、メニューを開けないトリガーです。')
            }
            if (input.customerOffline) {
              throw new NozkRuntimeError('offline', '顧客がオフラインのためメニューを開けません。')
            }
            const knownMenu = env.menus?.find((m) => m.id === params.menu)
            if (!knownMenu && !/^mn_[A-Za-z0-9_]+$/.test(params.menu)) {
              throw new NozkRuntimeError('menu_not_found', `メニュー「${params.menu}」が見つかりません。`)
            }
            if (params.values !== undefined) {
              if (params.values === null || typeof params.values !== 'object' || Array.isArray(params.values)) {
                throw new NozkRuntimeError('bad_args', 'values はオブジェクトで指定してください。')
              }
              for (const v of Object.values(params.values)) {
                const okNum = typeof v === 'number' && Number.isFinite(v)
                const okStr = typeof v === 'string' && [...v].length <= 64
                if (!okNum && !okStr) throw new NozkRuntimeError('invalid_value', 'values には数値または64文字以内の文字列を指定してください。')
              }
            }
            if (params.buttons !== undefined) {
              if (params.buttons === null || typeof params.buttons !== 'object' || Array.isArray(params.buttons)) {
                throw new NozkRuntimeError('bad_args', 'buttons はオブジェクトで指定してください。')
              }
              for (const b of Object.values(params.buttons)) {
                if (!b || typeof b !== 'object' || Array.isArray(b)) {
                  throw new NozkRuntimeError('bad_args', 'ボタンの上書き設定が不正です。')
                }
                if (b.icon !== undefined && (typeof b.icon !== 'string' || !MENU_ICON_RE.test(b.icon))) {
                  throw new NozkRuntimeError('invalid_value', 'icon の形式が正しくありません。')
                }
                if (b.amount !== undefined && (!Number.isInteger(b.amount) || b.amount < 1 || b.amount > 64)) {
                  throw new NozkRuntimeError('invalid_value', 'amount は1〜64の整数で指定してください。')
                }
                if (b.hidden !== undefined && typeof b.hidden !== 'boolean') {
                  throw new NozkRuntimeError('invalid_value', 'hidden は真偽値で指定してください。')
                }
              }
            }
            const menuTitle = knownMenu?.name ?? params.menu
            const valSummary = params.values ? ` 差し込み: ${JSON.stringify(params.values)}` : ''
            feed.push({
              kind: 'menu',
              toCustomerName: resolveCustomerLabel(params.to),
              text: `[メニュー表示] ${resolveCustomerLabel(params.to)} に「${menuTitle}」を開きました`,
              ...(valSummary ? { subtext: valSummary.trim() } : {}),
            })
            return { opened: true }
          } catch (e) {
            refund()
            throw e
          }
        }),
    }),
    allay: Object.freeze({
      call: (params: { fn: string; args?: Record<string, unknown>; customer?: string | null; key: string }) =>
        guardCall('allay', 'call', params, () => {
          if (!params || typeof params !== 'object' || Array.isArray(params)) {
            throw new NozkRuntimeError('bad_args', '引数の形が正しくありません')
          }
          if (typeof params.fn !== 'string' || params.fn.split('/').length !== 2) {
            throw new NozkRuntimeError('bad_args', 'fn には「法人の識別名/公開関数の名前」を指定してください')
          }
          const [targetHandle, targetFn] = params.fn.split('/')
          if (!ALLAY_CORP_HANDLE_RE.test(targetHandle) || !ALLAY_FN_NAME_RE.test(targetFn)) {
            throw new NozkRuntimeError('bad_args', 'fn には「法人の識別名/公開関数の名前」を指定してください')
          }
          checkKey(params.key, 'bad_args')
          const argsObj = params.args ?? {}
          if (argsObj === null || typeof argsObj !== 'object' || Array.isArray(argsObj)) {
            throw new NozkRuntimeError('bad_args', 'args には JSON にできるオブジェクトを指定してください')
          }
          const cust = params.customer ?? null
          if (cust !== null && (typeof cust !== 'string' || cust === '')) {
            throw new NozkRuntimeError('bad_args', 'customer には顧客 ID を文字列で指定してください')
          }
          const selfHandle = (env.corpHandle ?? '').trim()
          if (!selfHandle || !ALLAY_CORP_HANDLE_RE.test(selfHandle)) {
            throw new NozkRuntimeError('handle_required', '法人の識別名を設定してから呼び出してください')
          }
          if (targetHandle === selfHandle) {
            throw new NozkRuntimeError('not_allowed', '自法人の公開関数は呼び出せません')
          }
          if (allayCallsInRun > DEFAULT_LIMITS.allay_calls_per_run) {
            throw new NozkRuntimeError('call_limited', `1回の実行で呼べるのは ${DEFAULT_LIMITS.allay_calls_per_run} 回までです`)
          }
          if (Object.hasOwn(next.allayIdempotency, params.key)) {
            const cached = deepClone(next.allayIdempotency[params.key])
            feed.push({
              kind: 'system',
              text: `[Allay 再送スキップ] key="${params.key}" は実行済みのため前回の戻り値を返しました`,
            })
            return cached
          }
          const ep = (env.allayEndpoints ?? []).find((x) => x.fn === params.fn)
          if (!ep) {
            throw new NozkRuntimeError('fn_not_found', '公開関数がないか、停止中です')
          }
          if (ep.all === false) {
            throw new NozkRuntimeError('not_allowed', '公開関数の［許可する法人］に入っていません')
          }
          if (cust !== null && !isKnownCustomer(cust)) {
            throw new NozkRuntimeError('not_customer', '呼び出した法人の顧客 ID ではありません')
          }
          const byCustomerOrigin =
            hasCustomer &&
            (evType === 'terminal.paid' || evType === 'shop.purchased' || evType === 'form.submitted' || evType === 'menu.clicked') &&
            cust === event.customer?.id
          if (ep.byCustomerOnly && !byCustomerOrigin) {
            throw new NozkRuntimeError('not_allowed', 'この公開関数は、顧客の操作で始まった呼び出しだけを受け付けます')
          }
          const fee = Math.max(0, Math.floor(Number(ep.fee) || 0))
          if (fee > 0 && next.corpBalanceG < fee) {
            throw new NozkRuntimeError('insufficient_funds', '法人口座の残高が料金に満たないため呼び出せません')
          }
          const refund = consumeFuel('COAL', SERVICES.allay.unitsPerUse, 'Allay')
          try {
            let parsedResult: unknown = null
            try {
              parsedResult = ep.resultJson.trim() === '' ? null : JSON.parse(ep.resultJson)
            } catch {
              parsedResult = ep.resultJson
            }
            if (fee > 0) {
              next.corpBalanceG -= fee
              feeTotalG += fee
            }
            next.allayIdempotency[params.key] = deepClone(parsedResult)
            feed.push({
              kind: 'offer',
              text: `[Allay 呼び出し] ${params.fn} → ${JSON.stringify(parsedResult)}`,
              subtext: `引数: ${JSON.stringify(argsObj)}${fee > 0 ? ` / 料金 ${fee}G` : ''}`,
            })
            return deepClone(parsedResult)
          } catch (e) {
            refund()
            throw e
          }
        }),
    }),
  })

  const consoleProxy = {
    log: (...items: unknown[]) => {
      const line = items.map((x) => (typeof x === 'string' ? x : JSON.stringify(x) ?? String(x))).join(' ')
      if (logs.length < 100) logs.push(line)
    },
  }

  const mathProxy = Object.create(Math, {
    random: {
      value: () => {
        throw new NozkRuntimeError('no_random', 'Math.random は使用できません。')
      },
    },
  })

  let status: 'ok' | 'killed' | 'error' = 'ok'
  let errorCode: string | null = null
  let errorMessage: string | null = null
  let returnValue: unknown = undefined

  try {
    const runner = compileModuleToRunner(source)
    returnValue = await runner(event, nozk, consoleProxy, mathProxy)
    if (returnValue !== undefined) {
      feed.push({
        kind: 'menu',
        text: `[戻り値] ${JSON.stringify(returnValue)}`,
      })
    }
  } catch (err: any) {
    errorCode = typeof err?.code === 'string' ? err.code : 'error'
    errorMessage = err?.message ?? String(err)
    status = RETRYABLE_CODES.has(errorCode!) ? 'killed' : 'error'
    feed.push({
      kind: 'error',
      text: `${errorCode}: ${errorMessage}`,
      subtext: status === 'killed' ? '自動リトライ対象（燃料補充後に続きから再開）' : 'コード例外（自動リトライなし）',
    })
  }

  const res: SimRunResult = {
    eventId,
    eventType: evType,
    customerName: hasCustomer ? event.customer.name : evType,
    amount: effectiveAmount,
    status,
    errorCode,
    errorMessage,
    logs,
    calls,
    succeededReplayEntries,
    feed,
    payoutTotalG,
    feeTotalG,
    fuelUsed,
    ...(returnValue !== undefined ? { returnValue: deepClone(returnValue) } : {}),
  }
  next.history = [res, ...next.history].slice(0, 50)
  return { world: next, result: res }
}
