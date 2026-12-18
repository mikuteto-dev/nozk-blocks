import { describe, expect, it } from 'vitest'
import { declaredListNames, declaredVarNames, PALETTE_TEMPLATES, visibleReporters, visibleTemplates } from '../src/core/catalog'
import { compileProgram } from '../src/core/compiler'
import { decompileJsToProgram } from '../src/core/decompiler'
import { evField, inspectAndOptimizeIR, nextBlockId, numLit, strLit, type BlockProgram } from '../src/core/ir'
import { DEFAULT_SHOP_ENV, type ShopHornTemplate } from '../src/core/nozkSpec'
import { analyzeNozkCode } from '../src/core/linter'
import { findStaleReads } from '../src/core/staleReads'
import { fitWidth } from '../src/components/textWidth'

const TEST_HORN_TEMPLATES: ShopHornTemplate[] = [
  { key: 'gold_member', text: '{name}様がゴールド会員に昇格しました！（累計 {total}G）', vars: { name: 'player', total: 'num' } },
  { key: 'jackpot_hit', text: '{name}様がキリ番ボーナス {prize}G を獲得しました！', vars: { name: 'player', prize: 'num' } },
  { key: 'sale', text: 'ただいま {item} が特別価格 {price}G で販売中です！', vars: { item: 'item', price: 'num' } },
]
const TEST_ENV = { ...DEFAULT_SHOP_ENV, hornTemplates: TEST_HORN_TEMPLATES }
import { createInitialWorldState, makeJstIsoAtHour, runSimulatedPayment } from '../src/core/simulator'
import {
  commitBlockMutation,
  deleteBlock,
  duplicateSingleBlock,
  insertBlockIntoContainer,
  parkBlockToScratchpad,
  redoStudio,
  resetSimulation,
  runBackgroundDryRun,
  studioState,
  triggerRegisterPayment,
  undoStudio,
  updateFromJsEditor,
  applyExprDrop,
  buildPreviewContext,
  createVariable,
  declaredLists,
  declaredVars,
  deleteVariable,
  getExprAt,
  renameVariable,
} from '../src/store/studioStore'

function buildSamplePrograms(): Array<{ id: string; prog: BlockProgram }> {
  return [
    {
      id: 'cashback_3pct',
      prog: {
        body: [
          {
            id: nextBlockId(),
            kind: 'cashback_pct',
            percent: 3,
            maxG: 1000,
            base: 'amount',
            memo: '3%還元',
          },
        ],
      },
    },
    {
      id: 'stamp_card_10',
      prog: {
        body: [
          {
            id: nextBlockId(),
            kind: 'stamp_card',
            recordName: 'stamps',
            goal: 10,
            onComplete: [
              { id: nextBlockId(), kind: 'payout', amount: numLit(100), memo: 'スタンプ満タン特典' },
              { id: nextBlockId(), kind: 'bell_send', parts: [strLit('スタンプ10個達成！100Gを還元しました')] },
            ],
            onProgress: [
              {
                id: nextBlockId(),
                kind: 'bell_send',
                parts: [
                  strLit('スタンプ '),
                  { kind: 'stamp_metric', metric: 'current' },
                  strLit('/10（あと'),
                  { kind: 'stamp_metric', metric: 'remaining' },
                  strLit('個）'),
                ],
              },
            ],
          },
        ],
      },
    },
    {
      id: 'vip_rank_promotion',
      prog: {
        body: [
          {
            id: nextBlockId(),
            kind: 'rank_up_check',
            attr: 'spent',
            delta: evField('amount'),
            threshold: numLit(50000),
            thenBody: [
              { id: nextBlockId(), kind: 'attr_set', attr: 'rank', value: strLit('gold') },
              {
                id: nextBlockId(),
                kind: 'horn_send',
                template: 'gold_member',
                values: { name: evField('customer_name'), total: { kind: 'attr_get', attr: 'spent' } },
                skipOnLimit: true,
              },
            ],
          },
        ],
      },
    },
    {
      id: 'first_visit_and_night_sale',
      prog: {
        body: [
          {
            id: nextBlockId(),
            kind: 'first_visit',
            recordName: 'visits',
            thenBody: [{ id: nextBlockId(), kind: 'bell_send', parts: [strLit('初来店ありがとうございます！')] }],
            elseBody: [],
          },
          {
            id: nextBlockId(),
            kind: 'time_window',
            startHour: 20,
            endHour: 23,
            thenBody: [{ id: nextBlockId(), kind: 'payout', amount: numLit(30), memo: '夜割ボーナス' }],
            elseBody: [],
          },
        ],
      },
    },
  ]
}

describe('Nozk Blocks Core Engine', () => {
  it('starts with an empty canvas and compiles every palette template with 0 errors', () => {
    expect(studioState.program.body).toEqual([])
    for (const tpl of PALETTE_TEMPLATES) {
      const blk = tpl.create()
      // 放送はお店の設定でテンプレを選ぶ前提なので、テスト用テンプレを入れる
      if (blk.kind === 'horn_send') {
        blk.template = 'gold_member'
        blk.values = { name: evField('customer_name'), total: numLit(1) }
      }
      const prog: BlockProgram = { body: [blk] }
      const out = compileProgram(prog)
      const errs = out.analysis.findings.filter((f) => f.severity === 'error')
      expect(errs, `Template ${tpl.id} produced compile errors: ${JSON.stringify(errs)}\n${out.code}`).toEqual([])
    }
  })

  it('compiles representative multi-block programs with 0 errors and 0 risk warnings, and round-trips stably', () => {
    for (const item of buildSamplePrograms()) {
      const c1 = compileProgram(item.prog)
      const nonInfo = c1.analysis.findings.filter((f) => f.severity !== 'info')
      expect(nonInfo, `${item.id} produced lint findings: ${JSON.stringify(nonInfo)}\n${c1.code}`).toEqual([])

      const dec = decompileJsToProgram(c1.code)
      expect(dec.ok, `Decompile failed for ${item.id}: ${dec.error}`).toBe(true)
      const c2 = compileProgram(dec.program!)
      expect(c2.code).toBe(c1.code)
    }
  })

  it('executes Vue reactive studioStore mutations, undo/redo, JS live sync, and simulator without DataCloneError', async () => {
    commitBlockMutation((p) => {
      p.body = []
      p.scratchpad = []
    })
    studioState.undoStack = []
    studioState.redoStack = []
    resetSimulation()

    const tpl = PALETTE_TEMPLATES.find((t) => t.create().kind === 'stamp_card')!
    const blk = tpl.create()
    insertBlockIntoContainer(blk, 'root')
    expect(studioState.program.body).toHaveLength(1)

    duplicateSingleBlock(studioState.program.body[0], 'root', 1)
    expect(studioState.program.body).toHaveLength(2)

    parkBlockToScratchpad(studioState.program.body[1].id)
    expect(studioState.program.body).toHaveLength(1)
    expect(studioState.program.scratchpad?.length).toBe(1)

    await triggerRegisterPayment(2)
    expect(studioState.simWorld.history.length).toBe(2)
    expect(studioState.simWorld.history[0].status).toBe('ok')

    const historyLenBefore = studioState.simWorld.history.length
    const bgOk = await runBackgroundDryRun()
    expect(bgOk).toEqual([])
    expect(studioState.simWorld.history.length).toBe(historyLenBefore)

    undoStudio()
    expect(studioState.program.body).toHaveLength(2)
    redoStudio()
    expect(studioState.program.body).toHaveLength(1)

    updateFromJsEditor(`export default async function (event) {\n  await nozk.payouts.create({ to: event.customer.id, amount: 50, key: event.id })\n}`)
    expect(studioState.decompileError).toBeNull()
    expect(studioState.program.body).toHaveLength(1)
    expect(studioState.program.body[0].kind).toBe('payout')

    deleteBlock(studioState.program.body[0].id, 'single')
    expect(studioState.program.body).toHaveLength(0)
  })

  it('lifts official ec.nozk.dev/console & developers.nozk.dev JS templates into clean zero-customerId blocks', async () => {
    const officialStamp = `/** @param {TerminalPaidEvent} event */
export default async function (event) {
  const k = "stamps:" + event.customer.id
  const n = await nozk.chest.incr(k, 1)
  console.log(event.customer.name, n)
  if (n % 10 === 0) {
    await nozk.payouts.create({ to: event.customer.id, amount: 100, key: event.id })
  } else {
    await nozk.bell.send({ to: event.customer.id, text: "スタンプ" + (n % 10) + "/10" })
  }
}`
    const dStamp = decompileJsToProgram(officialStamp)
    expect(dStamp.ok).toBe(true)
    expect(dStamp.program!.body[0].kind).toBe('record_incr')
    expect(dStamp.program!.body[1].kind).toBe('log_stmt')
    expect(dStamp.program!.body[2].kind).toBe('if_stmt')
    const recompiledStamp = compileProgram(dStamp.program!)
    expect(recompiledStamp.code).not.toContain('chest.get')
    expect(recompiledStamp.stats.savedApiCalls).toBeGreaterThanOrEqual(3)

    const officialPoints = `/** @param {TerminalPaidEvent} event */
export default async function (event) {
  const point = Math.min(Math.floor(event.amount * 0.03), 1000)
  if (point < 1) return
  await nozk.payouts.create({ to: event.customer.id, amount: point, key: event.id })
}`
    const dPoints = decompileJsToProgram(officialPoints)
    expect(dPoints.ok).toBe(true)
    expect(dPoints.program!.body).toHaveLength(1)
    expect(dPoints.program!.body[0].kind).toBe('cashback_pct')

    const officialHorn = `export default async function (event) {
  const id = event.customer.id
  const spent = await nozk.attrs.incr(id, "spent", event.amount)
  if (spent >= 50000 && spent - event.amount < 50000) {
    try {
      await nozk.horn.send("gold_member", { name: event.customer.name, total: spent })
    } catch (e) {
      if (e.code !== "horn_limit" && e.code !== "horn_interval") throw e
      console.log("放送を見送りました: " + e.code)
    }
  }
}`
    const dHorn = decompileJsToProgram(officialHorn)
    expect(dHorn.ok).toBe(true)
    expect(dHorn.program!.body).toHaveLength(1)
    expect(dHorn.program!.body[0].kind).toBe('rank_up_check')
  })

  it('preserves arithmetic precedence in string concatenation ("合計: " + (a + b)) and negative/NaN numeric literals', () => {
    const src = `export default async function (event) {
  await nozk.bell.send({ to: event.customer.id, text: "合計: " + (event.amount + 50) })
}`
    const dec = decompileJsToProgram(src)
    expect(dec.ok).toBe(true)
    const recomp = compileProgram(dec.program!)
    expect(recomp.code).toContain('"合計: " + (event.amount + 50)')

    const negProg: BlockProgram = {
      body: [
        {
          id: nextBlockId(),
          kind: 'log_stmt',
          args: [
            { kind: 'unary', op: '-', arg: numLit(-5) },
            numLit(Number.NaN),
          ],
        },
      ],
    }
    const negOut = compileProgram(negProg)
    expect(negOut.code).toContain('-(-5)')
    expect(negOut.code).not.toContain('--5')
    expect(negOut.code).not.toContain('NaN')
  })

  it('preserves shop Chest keys 1-to-1 without adding artificial prefixes ("config:rate")', () => {
    const src = `export default async function (event) {
  const rate = (await nozk.chest.get("config:rate")) ?? 0.03
  console.log(rate)
}`
    const dec = decompileJsToProgram(src)
    expect(dec.ok).toBe(true)
    const out = compileProgram(dec.program!)
    expect(out.code).toContain('"config:rate"')
    expect(out.code).not.toContain('"shop:config:rate"')
  })

  it('Tier A & Tier B optimizers forward writes, deduplicate reads, coalesce increments, and prune dead overwrites', () => {
    const prog: BlockProgram = {
      body: [
        { id: nextBlockId(), kind: 'record_incr', scope: 'customer', name: 'points', delta: numLit(10) },
        {
          id: nextBlockId(),
          kind: 'bell_send',
          parts: [
            strLit('現在 '),
            { kind: 'record_get', scope: 'customer', name: 'points' },
            strLit(' pt / 確認: '),
            { kind: 'record_get', scope: 'customer', name: 'points' },
          ],
        },
      ],
    }
    const compiled = compileProgram(prog)
    expect(compiled.code).not.toContain('nozk.chest.get')
    expect(compiled.stats.savedApiCalls).toBe(2)

    const progB: BlockProgram = {
      body: [
        { id: 'a1', kind: 'record_incr', scope: 'customer', name: 'stamps', delta: numLit(1) },
        { id: 'a2', kind: 'record_incr', scope: 'customer', name: 'stamps', delta: numLit(2) },
        { id: 's1', kind: 'record_set', scope: 'shop', name: 'banner', value: strLit('old') },
        { id: 's2', kind: 'record_set', scope: 'shop', name: 'banner', value: strLit('new') },
      ],
    }
    const applied = inspectAndOptimizeIR(progB, true)
    expect(applied.program.body).toHaveLength(2)
  })

  it('verifies runtime edge cases: 10G small purchase, duplicate event.id, overnight JST sale, and fuel_empty retry replay', async () => {
    const cashbackOut = compileProgram({
      body: [{ id: nextBlockId(), kind: 'cashback_pct', percent: 3, maxG: 1000, base: 'amount' }],
    })
    const world = createInitialWorldState()
    const rSmall = await runSimulatedPayment(cashbackOut.code, cashbackOut.requiredServices, DEFAULT_SHOP_ENV, world, {
      customerId: 'cus_1',
      customerName: 'Taro',
      terminalId: '1',
      terminalName: '本店',
      amount: 10,
    })
    expect(rSmall.result.status).toBe('ok')
    expect(rSmall.result.payoutTotalG).toBe(0)

    const rNormal = await runSimulatedPayment(cashbackOut.code, cashbackOut.requiredServices, DEFAULT_SHOP_ENV, rSmall.world, {
      eventId: 'evt_dup_test',
      customerId: 'cus_1',
      customerName: 'Taro',
      terminalId: '1',
      terminalName: '本店',
      amount: 1000,
    })
    expect(rNormal.result.payoutTotalG).toBe(30)

    const rDup = await runSimulatedPayment(cashbackOut.code, cashbackOut.requiredServices, DEFAULT_SHOP_ENV, rNormal.world, {
      eventId: 'evt_dup_test',
      customerId: 'cus_1',
      customerName: 'Taro',
      terminalId: '1',
      terminalName: '本店',
      amount: 1000,
    })
    expect(rDup.result.payoutTotalG).toBe(0)

    const stampAndSafe: BlockProgram = {
      body: [
        { id: nextBlockId(), kind: 'record_incr', scope: 'customer', name: 'stamps', delta: numLit(1) },
        {
          id: nextBlockId(),
          kind: 'safe_try',
          logSkipped: true,
          body: [{ id: nextBlockId(), kind: 'bell_send', parts: [strLit('ありがとう！')] }],
        },
      ],
    }
    const cSafe = compileProgram(stampAndSafe)
    const attempt1 = await runSimulatedPayment(cSafe.code, cSafe.requiredServices, DEFAULT_SHOP_ENV, createInitialWorldState(), {
      eventId: 'evt_retry_1',
      customerId: 'cus_1',
      customerName: 'Taro',
      terminalId: '1',
      terminalName: '本店',
      amount: 500,
      injectFuelEmptyAtCall: 2,
    })
    expect(attempt1.result.status).toBe('killed')
    expect(attempt1.world.chest['stamps:cus_1']).toBe(1)

    const attempt2 = await runSimulatedPayment(cSafe.code, cSafe.requiredServices, DEFAULT_SHOP_ENV, attempt1.world, {
      eventId: 'evt_retry_1',
      customerId: 'cus_1',
      customerName: 'Taro',
      terminalId: '1',
      terminalName: '本店',
      amount: 500,
      replayCache: attempt1.result.succeededReplayEntries,
    })
    expect(attempt2.result.status).toBe('ok')
    expect(attempt2.world.chest['stamps:cus_1']).toBe(1)

    const cOver = compileProgram({
      body: [
        {
          id: nextBlockId(),
          kind: 'time_window',
          startHour: 22,
          endHour: 2,
          thenBody: [{ id: nextBlockId(), kind: 'payout', amount: numLit(20) }],
          elseBody: [],
        },
      ],
    })
    const r01am = await runSimulatedPayment(cOver.code, cOver.requiredServices, DEFAULT_SHOP_ENV, createInitialWorldState(), {
      customerId: 'cus_1',
      customerName: 'Taro',
      terminalId: '1',
      terminalName: '本店',
      amount: 500,
      createdIso: makeJstIsoAtHour(1),
    })
    expect(r01am.result.payoutTotalG).toBe(20)
  })

  it('never broadcasts null into a num horn variable for a brand-new customer, and round-trips', async () => {
    // 名簿を増やす前に放送する（初回客は spent が未設定）
    const prog: BlockProgram = {
      body: [
        {
          id: nextBlockId(),
          kind: 'horn_send',
          template: 'gold_member',
          values: { name: evField('customer_name'), total: { kind: 'attr_get', attr: 'spent' } },
          skipOnLimit: true,
        },
      ],
    }
    const out = compileProgram(prog, { hornTemplates: TEST_ENV.hornTemplates })
    expect(out.code).toContain('total: Number((await nozk.attrs.get(event.customer.id, "spent")) ?? 0)')
    // name は player 型なので数値化しない
    expect(out.code).toContain('name: event.customer.name')

    const run = await runSimulatedPayment(out.code, out.requiredServices, TEST_ENV, createInitialWorldState(), {
      customerId: 'cus_new',
      customerName: 'Newbie',
      terminalId: '1',
      terminalName: '本店',
      amount: 500,
    })
    expect(run.result.status).toBe('ok')
    const horn = run.result.feed.find((f) => f.kind === 'horn')
    expect(horn?.text).toBeDefined()
    expect(horn!.text).not.toContain('null')
    expect(horn!.text).toContain('累計 0G')

    const dec = decompileJsToProgram(out.code)
    expect(dec.ok).toBe(true)
    const back = dec.program!.body[0]
    expect(back.kind).toBe('horn_send')
    expect(back.kind === 'horn_send' && back.values.total).toEqual({ kind: 'attr_get', attr: 'spent' })
    expect(compileProgram(dec.program!, { hornTemplates: TEST_ENV.hornTemplates }).code).toBe(out.code)
  })

  it('ships no sample horn templates and flags an empty template choice', () => {
    expect(DEFAULT_SHOP_ENV.hornTemplates).toEqual([])
    const tpl = PALETTE_TEMPLATES.find((t) => t.id === 'tpl_horn_send')!
    const out = compileProgram({ body: [tpl.create()] })
    expect(out.analysis.findings.some((f) => f.rule === 'horn_template' && f.severity === 'error')).toBe(true)
  })

  it('warns when a message reads a value that is updated later, but not across exclusive branches', () => {
    const horn = (id: string) => ({
      id,
      kind: 'horn_send' as const,
      template: 'gold_member',
      values: { name: evField('customer_name'), total: { kind: 'attr_get' as const, attr: 'spent' } },
      skipOnLimit: true,
    })
    const incr = { id: nextBlockId(), kind: 'attr_incr' as const, attr: 'spent', delta: evField('amount') }
    const label = (k: string) => k

    // 放送 → 増やす：警告
    expect(findStaleReads({ body: [horn('h1'), incr] }, label).map((s) => s.blockId)).toEqual(['h1'])
    // 増やす → 放送：警告なし
    expect(findStaleReads({ body: [incr, horn('h2')] }, label)).toEqual([])
    // 昇格ブロックの中の放送（増やした後に実行）：警告なし
    expect(
      findStaleReads(
        { body: [{ id: 'r', kind: 'rank_up_check', attr: 'spent', delta: evField('amount'), threshold: numLit(10), thenBody: [horn('h3')] }] },
        label,
      ),
    ).toEqual([])
    // then で放送、else で増やす：同時に通らないので警告なし
    expect(
      findStaleReads(
        { body: [{ id: 'i', kind: 'if_stmt', cond: { kind: 'bool_lit', value: true }, thenBody: [horn('h4')], elseIfs: [], elseBody: [incr] }] },
        label,
      ),
    ).toEqual([])
  })

  it('round-trips every palette block (Japanese memo / variable names included) through JS and back', () => {
    for (const tpl of PALETTE_TEMPLATES) {
      const blk = tpl.create()
      if (blk.kind === 'horn_send') {
        blk.template = 'gold_member'
        blk.values = { name: evField('customer_name'), total: numLit(1) }
      }
      const c1 = compileProgram({ body: [blk] })
      const dec = decompileJsToProgram(c1.code)
      expect(dec.ok, `${tpl.id}: ${dec.error}\n${c1.code}`).toBe(true)
      const c2 = compileProgram(dec.program!).code
      if (JSON.stringify(blk).includes('raw_js')) {
        // 生JSの中身はブロックに昇格されて書式が変わることがある（既存の挙動）。2 周目以降は一致すること
        const c3 = compileProgram(decompileJsToProgram(c2).program!).code
        expect(c3, tpl.id).toBe(c2)
      } else {
        expect(c2, tpl.id).toBe(c1.code)
      }
    }
    const v = compileProgram({ body: [{ id: nextBlockId(), kind: 'var_decl', declKind: 'let', name: 'ボーナス', init: numLit(5) }] })
    expect(v.code).toContain('let ボーナス = 5')
  })

  it('moves a value block between holes in one undo step (incl. the message "join" hole)', () => {
    commitBlockMutation((p) => {
      p.body = [
        { id: 'if1', kind: 'if_stmt', cond: { kind: 'binary', op: '>=', left: evField('amount'), right: numLit(1) }, thenBody: [], elseIfs: [], elseBody: [] },
        { id: 'bell1', kind: 'bell_send', parts: [strLit('a'), strLit('b')] },
      ]
    })
    const undoBefore = studioState.undoStack.length
    // 支払額 を もし の左から 通知の 2 つ目へ
    applyExprDrop({
      expr: evField('amount'),
      from: { path: ['if1', 'cond', 'left'], accept: 'value' },
      to: ['bell1', '$parts', 'parts', 1],
    })
    const [ifb, bell] = studioState.program.body as any[]
    expect(ifb.cond.left).toEqual(strLit(''))
    expect(bell.parts).toEqual([strLit('a'), evField('amount')])
    expect(studioState.undoStack.length).toBe(undoBefore + 1)
    // 通知の穴そのものに 1 個だけ入れると parts は 1 個に
    applyExprDrop({ expr: strLit('x'), to: ['bell1', '$parts'] })
    expect((studioState.program.body[1] as any).parts).toEqual([strLit('x')])
    expect(getExprAt(studioState.program, ['bell1', '$parts'])).toEqual(strLit('x'))
  })

  it('validates horn values the same way as the official ec.nozk.dev test runner', async () => {
    const env = {
      ...DEFAULT_SHOP_ENV,
      hornTemplates: [{ key: 'sale', text: '{who}さん、{item}が{price}G！', vars: { who: 'player' as const, item: 'item' as const, price: 'num' as const } }],
    }
    const run = async (values: string) => {
      const code = `export default async function (event) {\n  await nozk.horn.send("sale", ${values})\n}\n`
      const r = await runSimulatedPayment(code, ['horn'], env, createInitialWorldState(), {
        customerId: 'cus_1', customerName: 'Taro_MC', terminalId: '1', terminalName: '本店', amount: 100,
      })
      return r.result
    }
    const ok = await run('{ who: event.customer.name, item: "diamond", price: 1234.5 }')
    expect(ok.status).toBe('ok')
    expect(ok.feed.find((f) => f.kind === 'horn')!.text).toContain('Taro_MCさん、ダイヤモンドが1,234.5G！')
    const okBread = await run('{ who: event.customer.name, item: "bread", price: 15 }')
    expect(okBread.status).toBe('ok')
    expect(okBread.feed.find((f) => f.kind === 'horn')!.text).toContain('Taro_MCさん、パンが15G！')
    // null の数・登録外のアイテム・実在しないプレイヤー・変数の過不足は invalid_value
    for (const bad of [
      '{ who: event.customer.name, item: "diamond", price: null }',
      '{ who: event.customer.name, item: "not_an_item", price: 1 }',
      '{ who: "Nobody_Here", item: "stone", price: 1 }',
      '{ who: event.customer.name, item: "stone" }',
    ]) {
      const r = await run(bad)
      expect(r.status, bad).not.toBe('ok')
      expect(r.errorCode, bad).toBe('invalid_value')
    }
    // 公開していない（登録していない）キーは template_not_found
    const nf = await (async () => {
      const code = 'export default async function (event) {\n  await nozk.horn.send("nope", {})\n}\n'
      return (await runSimulatedPayment(code, ['horn'], env, createInitialWorldState(), {
        customerId: 'cus_1', customerName: 'Taro_MC', terminalId: '1', terminalName: '本店', amount: 100,
      })).result
    })()
    expect(nf.errorCode).toBe('template_not_found')
  })

  it('auto-populates variable & list palette chips, defaults, and Scratch operations (change by, lists, rename, delete, preview)', async () => {
    expect(declaredVarNames({ body: [] })).toEqual([])
    expect(declaredListNames({ body: [] })).toEqual([])
    expect(visibleReporters('easy', 'variable', [], [])).toEqual([])
    expect(visibleTemplates('easy', 'variable', [], []).map((t) => t.id)).toEqual([
      'tpl_var_decl',
      'tpl_var_assign',
      'tpl_var_change',
      'tpl_list_decl',
    ])
    expect(visibleReporters('all', 'variable', [], []).map((r) => r.id)).toContain('rp_var')

    // Dropping var_change onto an empty canvas auto-declares let ボーナス = 0
    commitBlockMutation((p) => { p.body = []; p.scratchpad = [] })
    insertBlockIntoContainer({ id: nextBlockId(), kind: 'var_change', name: 'ボーナス', op: '-=', delta: numLit(10) })
    expect(declaredVars.value).toEqual(['ボーナス'])
    expect(studioState.codeText).toContain('let ボーナス = 0')
    expect(studioState.codeText).toContain('ボーナス -= 10')

    // JS += / -= / *= / ++ / -- / negative delta and 1-based list operations round-trip & execute accurately
    const js = [
      'export default async function (event) {',
      '  let ポイント = 10',
      '  ポイント += 25',
      '  ポイント -= 5',
      '  ポイント++',
      '  ポイント *= 2',
      '  ポイント += -2',
      '  let VIP = ["Taro_MC", "Hanako_MC"]',
      '  VIP.push("Jiro_MC")',
      '  VIP.splice(1, 0, "Guest_MC")',
      '  VIP[2] = "Sub_MC"',
      '  VIP.splice(0, 1)',
      '  if (VIP.includes(event.customer.name) && VIP.length >= 2) {',
      '    await nozk.bell.send({ to: event.customer.id, text: VIP[0] + ":" + String(VIP.indexOf("Sub_MC") + 1) + ":" + String(ポイント) })',
      '  }',
      '}',
      '',
    ].join('\n')
    updateFromJsEditor(js)
    expect(studioState.decompileError).toBeNull()
    expect(declaredVars.value).toEqual(['ポイント'])
    expect(declaredLists.value).toEqual(['VIP'])

    // Verify stable round-trip of compiled JS
    const c1 = studioState.compiled.code
    const dec = decompileJsToProgram(c1)
    expect(dec.ok).toBe(true)
    expect(compileProgram(dec.program!).code).toBe(c1)

    // Verify -= / *= / += -2 stay faithful and preview accurately: ((10 + 25 - 5 + 1) * 2) - 2 = 60
    expect(c1).toContain('ポイント -= 5')
    expect(c1).toContain('ポイント *= 2')
    expect(c1).toContain('ポイント += -2')
    const preview = buildPreviewContext()
    expect(preview.vars?.['ポイント']).toBe(60)
    expect(preview.vars?.['VIP']).toEqual(['Guest_MC', 'Sub_MC', 'Jiro_MC'])

    // Verify Scratch global rename & delete in 1 undo step each
    commitBlockMutation((p) => { p.body = []; p.scratchpad = [] })
    createVariable('ボーナス', 'var')
    createVariable('対象者', 'list')
    insertBlockIntoContainer({ id: nextBlockId(), kind: 'var_change', name: 'ボーナス', delta: numLit(50) })
    insertBlockIntoContainer({ id: nextBlockId(), kind: 'list_push', name: '対象者', item: evField('customer_name') })
    insertBlockIntoContainer({
      id: nextBlockId(),
      kind: 'if_stmt',
      cond: { kind: 'list_contains', name: '対象者', item: evField('customer_name') },
      thenBody: [{ id: nextBlockId(), kind: 'payout', amount: { kind: 'var_ref', name: 'ボーナス' } }],
      elseIfs: [],
      elseBody: [],
    })

    expect(renameVariable('ボーナス', '還元額', 'var')).toBe(true)
    expect(renameVariable('対象者', 'VIPリスト', 'list')).toBe(true)
    expect(studioState.codeText).toContain('let 還元額 = 0')
    expect(studioState.codeText).toContain('還元額 += 50')
    expect(studioState.codeText).toContain('Math.floor(還元額)')
    expect(studioState.codeText).toContain('VIPリスト.includes(')

    const sim = await runSimulatedPayment(
      studioState.codeText,
      studioState.compiled.requiredServices,
      DEFAULT_SHOP_ENV,
      createInitialWorldState(),
      { customerId: 'cus_1', customerName: 'Taro_MC', terminalId: '1', terminalName: '本店', amount: 500 },
    )
    expect(sim.result.status).toBe('ok')
    expect(sim.result.payoutTotalG).toBe(50)

    const beforeDeleteCode = studioState.codeText
    deleteVariable('VIPリスト', 'list')
    expect(declaredLists.value).toEqual([])
    expect(studioState.compiled.analysis.findings.filter((f) => f.severity === 'error')).toEqual([])
    undoStudio()
    expect(studioState.codeText).toBe(beforeDeleteCode)
  })

  it('decompiles and round-trips every official Nozk JS recipe with ZERO raw_js fallback', () => {
    const hasAnyRawJs = (prog: BlockProgram): string[] => {
      const hits: string[] = []
      const walkExpr = (e: any) => {
        if (!e || typeof e !== 'object') return
        if (e.kind === 'raw_js_expr') hits.push(`raw_js_expr:${e.code}`)
        for (const v of Object.values(e)) {
          if (Array.isArray(v)) v.forEach(walkExpr)
          else if (v && typeof v === 'object') walkExpr(v)
        }
      }
      const walkStmts = (list: any[]) => {
        for (const s of list) {
          if (s.kind === 'raw_js_stmt') hits.push(`raw_js_stmt:${s.code}`)
          for (const [k, v] of Object.entries(s)) {
            if (k === 'id' || k === 'kind') continue
            if (Array.isArray(v)) {
              if (v.length > 0 && v[0] && typeof v[0] === 'object' && 'id' in v[0] && 'kind' in v[0]) walkStmts(v)
              else if (k === 'elseIfs') v.forEach((b: any) => { walkExpr(b.cond); walkStmts(b.body) })
              else v.forEach(walkExpr)
            } else if (v && typeof v === 'object') {
              walkExpr(v)
            }
          }
        }
      }
      walkStmts(prog.body)
      for (const h of prog.handlers ?? []) walkStmts(h.body)
      return hits
    }

    const recipes: Array<{ name: string; expectedTrigger?: string; js: string }> = [
      {
        name: 'shop.purchased receipt',
        expectedTrigger: 'shop.purchased',
        js: `export default async function (event) {
  await nozk.bell.send({ to: event.customer.id, text: event.item.name + " を " + event.quantity + " 個お買い上げいただきました" })
}`,
      },
      {
        name: 'form.submitted wishlist save',
        expectedTrigger: 'form.submitted',
        js: `export default async function (event) {
  console.log(event.customer.name, event.form.name)
  const key = "wants:" + event.fields.item
  const list = (await nozk.chest.get(key)) ?? []
  list.push({ customer: event.customer.id, max: event.fields.max, friend: event.fields.friend.id })
  await nozk.chest.set(key, list)
}`,
      },
      {
        name: 'menu.clicked handler',
        expectedTrigger: 'menu.clicked',
        js: `export default async function (event) {
  console.log(event.customer.name, event.menu.name, event.button.key)
}`,
      },
      {
        name: 'shulker menus.open with not_now/offline guard',
        js: `export default async function (event) {
  const points = await nozk.attrs.incr(event.customer.id, "points", 10)
  try {
    await nozk.menus.open({
      to: event.customer.id,
      menu: "mn_3f2a9c1b7d40",
      values: { pts: points },
      buttons: { exchange: { hidden: points < 100 } },
    })
  } catch (e) {
    if (e.code !== "not_now" && e.code !== "offline") throw e
  }
}`,
      },
      {
        name: 'spyglass auction.listed wishlist alert',
        expectedTrigger: 'auction.listed',
        js: `/** @param {AuctionListedEvent} event */
export default async function (event) {
  const wants = (await nozk.chest.get("wants:" + event.item.id)) ?? []
  const hits = wants.filter(w => event.lot.buyout <= w.max)
  if (hits.length === 0) return
  const lot = await nozk.market.auction(event.lot.id)
  if (!lot || lot.status !== "active" || lot.item.renamed) return
  for (const w of hits) {
    if (w.enchant && !lot.item.enchants.includes(w.enchant)) continue
    await nozk.bell.send({ to: w.customer, text: lot.item.name + "が即決" + event.lot.buyout + "Gで出品されました" })
  }
}`,
      },
      {
        name: 'spyglass auctionHistory median check',
        expectedTrigger: 'auction.listed',
        js: `export default async function (event) {
  const past = await nozk.market.auctionHistory({ item: event.item.id, days: 14 })
  if (past.lots.length < 3) return
  const prices = past.lots.map(l => l.final_price).sort((a, b) => a - b)
  const median = prices[Math.floor(prices.length / 2)]
  if (event.lot.buyout <= median * 0.7) {
    console.log("いつもより安い出品", event.lot.id, event.lot.buyout, median)
  }
}`,
      },
      {
        name: 'spyglass decree.issued check',
        expectedTrigger: 'decree.issued',
        js: `/** @param {DecreeIssuedEvent} event */
export default async function (event) {
  const d = event.decree
  const m = await nozk.market.get(d.item)
  const perItem = d.reward / d.quantity
  if (perItem >= m.price * 1.2) {
    console.log("取引所より2割以上高く買い取る布告", d.title, perItem)
  }
}`,
      },
      {
        name: 'hopper offers.create monthly subscription (cancelable)',
        js: `export default async function (event) {
  await nozk.offers.create({
    to: event.customer.id,
    name: "VIP会員パス",
    mandate: { amount: 300, every: "month", total: 3600, cancelable: true },
    expiresInHours: 48,
    key: event.id,
  })
}`,
      },
      {
        name: 'hopper offers.create advance-payout installment (non-cancelable)',
        js: `export default async function (event) {
  await nozk.offers.create({
    to: event.customer.id,
    name: "拠点建築の分割払い",
    payout: 600,
    mandate: { amount: 180, every: "week", total: 900, cancelable: false, start: "2026-12-20" },
    key: event.id,
  })
}`,
      },
      {
        name: 'hopper mandate.ended callback',
        js: `export default async function (event) {
  if (event.type !== "mandate.ended") return
  if (event.reason !== "defaulted") return
  await nozk.chest.set("defaulted:" + event.customer.id, { mandate: event.mandate.id, at: event.created })
}`,
      },
      {
        name: 'official casino-licensed lottery draw (event.id parseInt % 100)',
        js: `export default async function (event) {
  const r = parseInt(event.id.slice(4), 16) % 100
  if (r < 10) {
    await nozk.payouts.create({ to: event.customer.id, amount: 100, key: event.id })
  }
}`,
      },
      {
        name: 'allay caller (nozk.allay.call with args & customer & return binding)',
        js: `export default async function (event) {
  const pt = Math.min(Math.floor(event.amount / 100), 50)
  if (pt < 1) return
  const total = await nozk.allay.call({
    fn: "sample-mall/add-points",
    args: { n: pt },
    customer: event.customer.id,
    key: event.id,
  })
  console.log(event.customer.name, total)
}`,
      },
      {
        name: 'allay caller wrapped in safe try with bindVar',
        js: `export default async function (event) {
  let total = null
  try {
    total = await nozk.allay.call({
      fn: "sample-mall/add-points",
      args: { n: 12 },
      customer: event.customer.id,
      key: event.id,
    })
  } catch (e) {
    if (e.code === "fuel_empty" || e.code === "unavailable") throw e
    console.log("allay skipped:", e.code, e.message)
  }
  console.log(total)
}`,
      },
      {
        name: 'allay corp.called console starter template',
        expectedTrigger: 'corp.called',
        js: `/** @param {CorpCalledEvent} event */
export default async function (event) {
  console.log(event.caller.name, event.args)
  return { caller: event.caller.id, args: event.args }
}`,
      },
      {
        name: 'allay corp.called add-points with Number.isInteger, throw Error, and return chest.incr',
        expectedTrigger: 'corp.called',
        js: `export default async function (event) {
  const n = event.args.n
  if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error("1回に加算できるのは1〜50ptです")
  return await nozk.chest.incr("points:" + event.customer.id, n)
}`,
      },
      {
        name: 'allay corp.called stock reservation with destructured event.args & rollback',
        expectedTrigger: 'corp.called',
        js: `export default async function (event) {
  const { item, qty } = event.args
  if (!Number.isInteger(qty) || qty < 1) throw new Error("個数を指定してください")
  const left = await nozk.chest.incr("stock:" + item, -qty)
  if (left < 0) {
    await nozk.chest.incr("stock:" + item, qty)
    throw new Error("在庫が足りません")
  }
  await nozk.chest.set("order:" + event.id, { from: event.caller.name, item, qty })
  return { order: event.id, left }
}`,
      },
      {
        name: 'allay corp.called caller counter & stock lookup',
        expectedTrigger: 'corp.called',
        js: `export default async function (event) {
  const day = event.created.slice(0, 10)
  const used = await nozk.chest.incr("calls:" + event.caller.id + ":" + day, 1)
  console.log(event.caller.name, used)
  return (await nozk.chest.get("stock:" + event.args.item)) ?? 0
}`,
      },
    ]

    for (const r of recipes) {
      const dec1 = decompileJsToProgram(r.js)
      expect(dec1.ok, `${r.name}: ${dec1.error}`).toBe(true)
      expect(hasAnyRawJs(dec1.program!), `${r.name} had raw_js fallback`).toEqual([])
      if (r.expectedTrigger) {
        expect(dec1.program!.trigger, r.name).toBe(r.expectedTrigger)
      }
      const c1 = compileProgram(dec1.program!).code
      const dec2 = decompileJsToProgram(c1)
      expect(dec2.ok, `${r.name} re-decompile: ${dec2.error}`).toBe(true)
      expect(hasAnyRawJs(dec2.program!), `${r.name} re-decompile raw_js`).toEqual([])
      const c2 = compileProgram(dec2.program!).code
      expect(c2, r.name).toBe(c1)
    }
  })

  it('supports multi-Hat Hopper lifecycle simulation & upstream linter rules (pseudo_random, menus_open, offers key, market fuel)', async () => {
    const multiHatJs = `export default async function (event) {
  if (event.type === "mandate.ended") {
    if (event.reason === "defaulted") {
      await nozk.chest.set("defaulted:" + event.customer.id, { mandate: event.mandate.id, paid: event.charged_total })
    }
    return
  }
  await nozk.offers.create({
    to: event.customer.id,
    name: "プレミアム会員",
    mandate: { amount: 300, every: "month", total: 900, cancelable: true },
    key: event.id,
  })
}
`
    const dec = decompileJsToProgram(multiHatJs)
    expect(dec.ok).toBe(true)
    expect(dec.program!.body.every((s) => s.kind !== 'raw_js_stmt')).toBe(true)
    expect(dec.program!.handlers?.[0].body.every((s) => s.kind !== 'raw_js_stmt')).toBe(true)
    expect(dec.program!.handlers?.map((h) => h.eventType)).toEqual(['mandate.ended'])
    const compiled = compileProgram(dec.program!)
    expect(compiled.requiredServices).toEqual(['chest', 'offers'])
    expect(compiled.analysis.findings.filter((f) => f.severity !== 'info')).toEqual([])

    // Run terminal.paid -> creates offer -> accept -> charge -> end (defaulted)
    let world = createInitialWorldState()
    const base = { customerId: 'cus_1', customerName: 'Taro_MC', terminalId: '1', terminalName: '本店', amount: 500 }
    const step1 = await runSimulatedPayment(compiled.code, compiled.requiredServices, DEFAULT_SHOP_ENV, world, base)
    expect(step1.result.status).toBe('ok')
    world = step1.world
    expect(world.offers.length).toBe(1)
    const offerId = world.offers[0].id

    const step2 = await runSimulatedPayment(compiled.code, compiled.requiredServices, DEFAULT_SHOP_ENV, world, {
      ...base,
      eventType: 'offer.accepted',
      offerId,
    })
    expect(step2.result.status).toBe('ok')
    world = step2.world
    expect(world.offers[0].status).toBe('active')

    const step3 = await runSimulatedPayment(compiled.code, compiled.requiredServices, DEFAULT_SHOP_ENV, world, {
      ...base,
      eventType: 'mandate.charged',
      offerId,
    })
    expect(step3.result.status).toBe('ok')
    world = step3.world
    expect(world.offers[0].chargedTotal).toBe(300)

    const step4 = await runSimulatedPayment(compiled.code, compiled.requiredServices, DEFAULT_SHOP_ENV, world, {
      ...base,
      eventType: 'mandate.ended',
      offerId,
      mandateReason: 'defaulted',
    })
    expect(step4.result.status).toBe('ok')
    expect(step4.world.chest['defaulted:cus_1']).toEqual({
      mandate: step4.world.offers[0].mandateId,
      paid: 300,
    })

    // Linter parity checks
    const prngWithPayout = analyzeNozkCode(`export default async function (event) {
  if (parseInt(event.id.slice(4), 16) % 10 === 0) {
    await nozk.payouts.create({ to: event.customer.id, amount: 100, key: event.id })
  }
}`)
    expect(prngWithPayout.findings.some((f) => f.rule === 'pseudo_random' && f.severity === 'error')).toBe(true)

    const prngNoPayout = analyzeNozkCode(`export default async function (event) {
  if (parseInt(event.id.slice(4), 16) % 10 === 0) console.log("hit")
}`)
    expect(prngNoPayout.findings.some((f) => f.rule === 'pseudo_random' && f.severity === 'risk')).toBe(true)

    // event.created slice must NOT trigger pseudo_random
    const createdHour = analyzeNozkCode(`export default async function (event) {
  const h = Number(event.created.slice(11, 13))
  if (h >= 20) await nozk.payouts.create({ to: event.customer.id, amount: 50, key: event.id })
}`)
    expect(createdHour.findings.some((f) => f.rule === 'pseudo_random')).toBe(false)

    // menus.open trigger check
    const menuOnShop = analyzeNozkCode(
      `export default async function (event) { await nozk.menus.open({ to: event.customer.id, menu: "mn_1" }) }`,
      undefined,
      { trigger: 'shop.purchased' },
    )
    expect(menuOnShop.findings.some((f) => f.rule === 'menus_open')).toBe(true)

    const menuOnTerminal = analyzeNozkCode(
      `export default async function (event) {
  try { await nozk.menus.open({ to: event.customer.id, menu: "mn_1" }) } catch (e) { if (e.code !== "not_now") throw e }
}`,
      undefined,
      { trigger: 'terminal.paid' },
    )
    expect(menuOnTerminal.findings.some((f) => f.rule === 'menus_open')).toBe(false)

    // offers.create key check
    const offerNoKey = analyzeNozkCode(`export default async function (event) {
  await nozk.offers.create({
    to: event.customer.id,
    name: "定額",
    mandate: { amount: 100, every: "month", total: 300, cancelable: true },
  })
}`)
    expect(offerNoKey.findings.some((f) => f.rule === 'key')).toBe(true)

    // Spyglass event + per-method fuel
    const spyglass = analyzeNozkCode(
      `export default async function (event) {
  await nozk.market.auctionHistory({ item: event.item.id })
  await nozk.market.auction(event.lot.id)
}`,
      undefined,
      { trigger: 'auction.listed' },
    )
    const ironTotal = spyglass.costs
      .filter((c) => c.itemJa === '鉄インゴット')
      .reduce((acc, c) => acc + c.itemUnits, 0)
    expect(Number(ironTotal.toFixed(4))).toBe(1.75) // 0.25 (event) + 0.5 (auctionHistory) + 1.0 (auction)
  })

  it('toggles casinoLicensed in shopEnv (error -> risk, unlocks rp_casino_draw in easy mode, and runs hex event.id draws)', async () => {
    const casinoJs = `export default async function (event) {
  const r = parseInt(event.id.slice(4), 16) % 100
  console.log(r)
  if (r < 50) {
    await nozk.payouts.create({ to: event.customer.id, amount: 100, key: event.id })
  }
}`
    studioState.shopEnv.casinoLicensed = false
    updateFromJsEditor(casinoJs)
    expect(studioState.decompileError).toBeNull()
    expect(
      studioState.compiled.analysis.findings.find((f) => f.rule === 'pseudo_random')?.severity,
    ).toBe('error')
    expect(
      visibleReporters('easy', 'operator', undefined, undefined, ['terminal.paid'], false).some((r) => r.id === 'rp_casino_draw'),
    ).toBe(false)

    // Toggle casinoLicensed ON
    studioState.shopEnv.casinoLicensed = true
    const recompiled = compileProgram(studioState.program, { casinoLicensed: true })
    expect(recompiled.analysis.findings.find((f) => f.rule === 'pseudo_random')?.severity).toBe('risk')
    expect(
      visibleReporters('easy', 'operator', undefined, undefined, ['terminal.paid'], true).some((r) => r.id === 'rp_casino_draw'),
    ).toBe(true)

    // Live preview & 10x simulator runs produce valid 0..99 integers (never NaN)
    const preview = buildPreviewContext()
    expect(typeof preview.vars?.r).toBe('number')
    expect(Number.isInteger(preview.vars?.r)).toBe(true)
    expect((preview.vars?.r as number) >= 0 && (preview.vars?.r as number) < 100).toBe(true)

    let world = createInitialWorldState()
    const draws = new Set<number>()
    for (let i = 0; i < 10; i++) {
      const step = await runSimulatedPayment(recompiled.code, recompiled.requiredServices, studioState.shopEnv, world, {
        customerId: 'cus_1',
        customerName: 'Taro_MC',
        terminalId: '1',
        terminalName: '本店',
        amount: 200,
      })
      expect(step.result.status).toBe('ok')
      const n = Number(step.result.logs[0])
      expect(Number.isInteger(n) && n >= 0 && n < 100).toBe(true)
      draws.add(n)
      world = step.world
    }
    expect(draws.size).toBeGreaterThan(5)
    studioState.shopEnv.casinoLicensed = false
  })

  it('runs background pre-publish checks silently without mutating simWorld and surfaces only failures', async () => {
    resetSimulation()
    // Unguarded 3% cashback fails on 10G (Math.floor(0.3) === 0 -> bad_amount)
    updateFromJsEditor(`export default async function (event) {
  const amt = Math.min(Math.floor(event.amount * 0.03), 1000)
  await nozk.payouts.create({ to: event.customer.id, amount: amt, key: event.id })
}`)
    const findings = await runBackgroundDryRun()
    expect(findings.some((f) => f.rule === 'dry_run' && f.message.includes('10G'))).toBe(true)
    // simWorld must remain completely untouched
    expect(studioState.simWorld.history).toHaveLength(0)
    expect(studioState.simWorld.chest).toEqual({})

    // Guarding amt < 1 clears background findings completely
    updateFromJsEditor(`export default async function (event) {
  const amt = Math.min(Math.floor(event.amount * 0.03), 1000)
  if (amt < 1) return
  await nozk.payouts.create({ to: event.customer.id, amount: amt, key: event.id })
}`)
    expect(await runBackgroundDryRun()).toEqual([])
    expect(studioState.dryRunFindings).toEqual([])
  })

  it('validates Allay linter rules (allay_try, called_services, key, coal fuel) and simulates caller + corp.called execution', async () => {
    // 1. Unwrapped allay.call -> allay_try risk; wrapped -> clean; fuel = 0.1 + 1.0 = 1.1 Coal
    const unwrapped = analyzeNozkCode(`export default async function (event) {
  await nozk.allay.call({ fn: "sample-mall/add-points", args: { n: 5 }, key: event.id })
}`)
    expect(unwrapped.findings.some((f) => f.rule === 'allay_try' && f.severity === 'risk')).toBe(true)
    const coalTotal = unwrapped.costs.filter((c) => c.itemJa === '石炭').reduce((s, c) => s + c.itemUnits, 0)
    expect(Number(coalTotal.toFixed(4))).toBe(1.1)

    const wrappedNoKey = analyzeNozkCode(`export default async function (event) {
  try {
    await nozk.allay.call({ fn: "sample-mall/add-points" })
  } catch (e) {
    console.log(e.code)
  }
}`)
    expect(wrappedNoKey.findings.some((f) => f.rule === 'allay_try')).toBe(false)
    expect(wrappedNoKey.findings.some((f) => f.rule === 'key')).toBe(true)

    // 2. corp.called forbids payouts / horn / offers / allay
    for (const badCall of [
      'await nozk.payouts.create({ to: event.customer.id, amount: 10, key: event.id })',
      'await nozk.offers.create({ to: event.customer.id, name: "x", mandate: { amount: 10, every: "month", total: 30, cancelable: true }, key: event.id })',
      'try { await nozk.allay.call({ fn: "other-corp/fn", key: event.id }) } catch (e) { console.log(e) }',
    ]) {
      const res = analyzeNozkCode(`export default async function (event) { ${badCall} }`, undefined, {
        trigger: 'corp.called',
      })
      expect(res.findings.some((f) => f.rule === 'called_services' && f.severity === 'error')).toBe(true)
    }

    // 3. Simulate caller (nozk.allay.call) + idempotency
    const callerCode = `export default async function (event) {
  const total = await nozk.allay.call({
    fn: "sample-mall/add-points",
    args: { n: 12 },
    customer: event.customer.id,
    key: event.id,
  })
  console.log("total=" + total)
}`
    let world = createInitialWorldState()
    const base = { customerId: 'cus_01_miner', customerName: 'Taro_MC', terminalId: '1', terminalName: '本店', amount: 500 }
    const c1 = await runSimulatedPayment(callerCode, ['allay'], DEFAULT_SHOP_ENV, world, { ...base, eventId: 'evt_a11a70000001' })
    expect(c1.result.status).toBe('ok')
    expect(c1.result.logs).toEqual(['total=120'])
    expect(c1.result.fuelUsed.COAL).toBeCloseTo(1.1)

    const c2 = await runSimulatedPayment(callerCode, ['allay'], DEFAULT_SHOP_ENV, c1.world, { ...base, eventId: 'evt_a11a70000001' })
    expect(c2.result.status).toBe('ok')
    expect(c2.result.logs).toEqual(['total=120'])
    expect(c2.result.fuelUsed.COAL).toBeCloseTo(0.1) // no duplicate Allay send fuel on idempotent replay

    // 4. Simulate corp.called callee (valid args -> return value; invalid args -> error; nested allay.call -> nested_call)
    const calleeCode = `export default async function (event) {
  const n = event.args.n
  if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error("1回に加算できるのは1〜50ptです")
  return await nozk.chest.incr("points:" + event.customer.id, n)
}`
    const okCall = await runSimulatedPayment(calleeCode, ['chest'], DEFAULT_SHOP_ENV, createInitialWorldState(), {
      ...base,
      eventType: 'corp.called',
      calledFn: 'add-points',
      calledArgs: { n: 15 },
    })
    expect(okCall.result.status).toBe('ok')
    expect(okCall.result.returnValue).toBe(15)

    const badArgsCall = await runSimulatedPayment(calleeCode, ['chest'], DEFAULT_SHOP_ENV, okCall.world, {
      ...base,
      eventType: 'corp.called',
      calledFn: 'add-points',
      calledArgs: { n: 999 },
    })
    expect(badArgsCall.result.status).toBe('error')
    expect(badArgsCall.result.errorMessage).toContain('1〜50pt')

    const nestedCall = await runSimulatedPayment(callerCode, ['allay'], DEFAULT_SHOP_ENV, createInitialWorldState(), {
      ...base,
      eventType: 'corp.called',
    })
    expect(nestedCall.result.status).toBe('error')
    expect(nestedCall.result.errorCode).toBe('nested_call')
  })

  it('grows input fitWidth linearly with long Japanese/ASCII strings without premature clamping', () => {
    const px = (s: string) => Number.parseInt(s, 10)
    const shortJp = px(fitWidth('こんにちは', 14))
    const longJp = px(fitWidth('お買い上げありがとうございます！またのご来店を心よりお待ちしております！', 14))
    expect(longJp).toBeGreaterThan(450)
    expect(longJp).toBeGreaterThan(shortJp * 5)

    // Inline pill inputs include border-box padding+border (+16px over standard)
    expect(px(fitWidth('points', 20, { inline: true })) - px(fitWidth('points', 20))).toBe(16)

    // Empty string uses placeholder width so placeholder text is not clipped
    expect(px(fitWidth('', 30, { placeholder: '例: 来店ポイント' }))).toBeGreaterThan(80)
  })
})

