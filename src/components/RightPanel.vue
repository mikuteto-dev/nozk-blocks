<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { HORN_CHOICE_KEYS, HOPPER_EVENTS, SERVICES, resolveMcItemJa } from '../core/nozkSpec'
import { SAMPLE_CUSTOMERS } from '../core/simulator'
import DropDown from './DropDown.vue'
import {
  formatJsFromBlocks,
  pulseBlock,
  resetSimulation,
  studioState,
  triggerHopperLifecycle,
  triggerRegisterPayment,
  updateFromJsEditor,
} from '../store/studioStore'

// ---------------------------------------------------------------------------
// コード
// ---------------------------------------------------------------------------
const taEl = ref<HTMLTextAreaElement | null>(null)
const gutterEl = ref<HTMLElement | null>(null)

const lineCount = computed(() => studioState.codeText.split('\n').length)
const errorLine = computed(() => studioState.decompileError?.line ?? -1)
const warnLines = computed(() => new Set(problems.value.map((p) => p.line)))

function syncGutter() {
  if (gutterEl.value && taEl.value) gutterEl.value.scrollTop = taEl.value.scrollTop
}

function onTab(ev: KeyboardEvent) {
  const ta = ev.target as HTMLTextAreaElement
  ev.preventDefault()
  const s = ta.selectionStart
  const e = ta.selectionEnd
  const v = ta.value
  ta.value = v.slice(0, s) + '  ' + v.slice(e)
  ta.selectionStart = ta.selectionEnd = s + 2
  updateFromJsEditor(ta.value)
}

const problems = computed(() => [
  ...studioState.compiled.analysis.findings.filter((f) => f.severity !== 'info'),
  ...studioState.dryRunFindings,
])

function jumpToLine(line: number) {
  const ids = studioState.compiled.lineToBlockIds[line]
  if (ids && ids.length > 0) {
    pulseBlock(ids[0])
    if (window.matchMedia('(max-width: 860px)').matches) studioState.view = 'blocks'
    nextTick(() => {
      document.querySelector(`[data-stmt-id="${ids[0]}"]`)?.scrollIntoView({ block: 'center', inline: 'nearest' })
    })
  }
}

/** 同じ燃料をまとめる（「レッドストーン 0.125 ＋ レッドストーン 0.0015」みたいな並びにしない） */
const fuelRows = computed(() => {
  const map = new Map<string, { label: string; amount: number; unit: string; loop: boolean }>()
  for (const c of studioState.compiled.analysis.costs) {
    const isFee = c.service === 'payouts'
    const key = isFee ? '手数料' : c.itemJa
    const prev = map.get(key) ?? { label: key, amount: 0, unit: isFee ? 'G' : '個', loop: false }
    prev.amount += isFee ? c.feeG : c.itemUnits
    prev.loop = prev.loop || c.inLoop
    map.set(key, prev)
  }
  return [...map.values()].map((r) => ({ ...r, amount: Number(r.amount.toFixed(4)) }))
})

// Nozk の管理画面でチェックを入れる名前（英語）に、何をするものかを添える
const SERVICE_JA: Record<string, string> = {
  chest: 'メモ',
  payouts: '還元',
  bell: '通知',
  attrs: '会員名簿',
  market: '市場・出品',
  offers: '定期引き落とし',
  horn: '全体放送',
  menus: 'メニュー表示',
  allay: '法人間呼び出し',
}
const usedServiceLabels = computed(() =>
  studioState.compiled.requiredServices.map((id) => `${SERVICE_JA[id] ?? ''}（${SERVICES[id]?.label ?? id}）`),
)

// ---------------------------------------------------------------------------
// テスト
// ---------------------------------------------------------------------------
const logEl = ref<HTMLElement | null>(null)

const standaloneHopperEvent = computed(() =>
  studioState.program.body.length === 0 && studioState.program.handlers?.length === 1
    ? studioState.program.handlers[0].eventType
    : null,
)
const activeTrigger = computed(() => studioState.program.trigger ?? 'terminal.paid')

const CUSTOMER_OPTS = SAMPLE_CUSTOMERS.map((c) => ({ value: c.id, label: c.name }))
const CUSTOMER_NAME_OPTS = SAMPLE_CUSTOMERS.map((c) => ({ value: c.name, label: c.name }))
const ITEM_OPTS = HORN_CHOICE_KEYS.map((k) => ({ value: k, label: resolveMcItemJa(k) }))

const selectedForm = computed(
  () => studioState.shopEnv.forms.find((f) => f.id === studioState.simFormId) ?? studioState.shopEnv.forms[0],
)
const selectedMenu = computed(
  () => studioState.shopEnv.menus.find((m) => m.id === studioState.simMenuId) ?? studioState.shopEnv.menus[0],
)
const menuButtonOpts = computed(() =>
  (selectedMenu.value?.buttons ?? ['exchange']).map((b) => ({ value: b, label: b })),
)

function onSelectMenu(menuId: string) {
  studioState.simMenuId = menuId
  const m = studioState.shopEnv.menus.find((x) => x.id === menuId)
  if (m && m.buttons.length > 0 && !m.buttons.includes(studioState.simButtonKey)) {
    studioState.simButtonKey = m.buttons[0]
  }
}

const primaryActionLabel = computed(() => {
  if (standaloneHopperEvent.value) {
    return `${HOPPER_EVENTS[standaloneHopperEvent.value]?.shortLabel ?? 'イベント'}を送る`
  }
  switch (activeTrigger.value) {
    case 'shop.purchased':
      return '購入する'
    case 'form.submitted':
      return 'フォームを送る'
    case 'menu.clicked':
      return 'ボタンを押す'
    case 'auction.listed':
      return '出品イベントを送る'
    case 'decree.issued':
      return '布告イベントを送る'
    case 'corp.called':
      return '呼び出しを送る'
    default:
      return '支払う'
  }
})

const supportsBatch10 = computed(
  () => !standaloneHopperEvent.value && (activeTrigger.value === 'terminal.paid' || activeTrigger.value === 'shop.purchased'),
)

const feed = computed(() => {
  const out: Array<{ id: string; kind: string; text: string; subtext?: string; head?: string }> = []
  const runs = [...studioState.simWorld.history.slice(0, 20)].reverse()
  for (const run of runs) {
    out.push({
      id: `${run.eventId}_h`,
      kind: 'head',
      text: run.eventType ? `${run.eventId} (${run.eventType})` : run.eventId,
    })
    run.feed.forEach((f, i) => out.push({ id: `${run.eventId}_${i}`, kind: f.kind, text: f.text, subtext: f.subtext }))
    run.logs.forEach((l, j) => out.push({ id: `${run.eventId}_log_${j}`, kind: 'system', text: `log: ${l}` }))
  }
  return out
})

watch(
  () => feed.value.length,
  async () => {
    await nextTick()
    if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight
  },
)

const chestEntries = computed(() => Object.entries(studioState.simWorld.chest))
const attrEntries = computed(() => Object.entries(studioState.simWorld.attrs[studioState.simCustomerId] ?? {}))
const activeOffers = computed(() => studioState.simWorld.offers)
const canRun = computed(() => !studioState.simBusy && !studioState.decompileError)

const EVERY_JA: Record<string, string> = { day: '日', week: '週', month: '月' }

const HOUR_OPTS = [
  { value: 'now', label: 'いま' },
  { value: '12', label: '12:00' },
  { value: '21', label: '21:00' },
  { value: '1', label: '01:00' },
]
</script>

<template>
  <aside class="right-pane" aria-label="コードとテスト">
    <div class="tabs" role="tablist">
      <button
        type="button"
        role="tab"
        class="tab"
        :class="{ active: studioState.rightTab === 'code' }"
        :aria-selected="studioState.rightTab === 'code'"
        @click="studioState.rightTab = 'code'"
      >
        コード
        <span v-if="studioState.decompileError" class="tab-dot is-err" />
        <span v-else-if="problems.length" class="tab-count">{{ problems.length }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="tab"
        :class="{ active: studioState.rightTab === 'test' }"
        :aria-selected="studioState.rightTab === 'test'"
        @click="studioState.rightTab = 'test'"
      >テスト</button>
    </div>

    <!-- コード -->
    <section v-show="studioState.rightTab === 'code'" class="pane code-pane">
      <div class="pane-bar">
        <span class="file-name mono">index.js</span>
        <span v-if="studioState.compiled.stats.savedApiCalls > 0" class="muted">
          通信 {{ studioState.compiled.stats.savedApiCalls }} 回ぶん削減済み
        </span>
        <span class="spacer" />
        <button type="button" class="btn btn-sm" title="ブロックから書き直す" @click="formatJsFromBlocks">整形</button>
      </div>

      <div class="editor">
        <div ref="gutterEl" class="editor-gutter mono" aria-hidden="true">
          <div
            v-for="n in lineCount"
            :key="n"
            :class="{ 'is-err': n === errorLine, 'is-warn': warnLines.has(n) }"
          >{{ n }}</div>
        </div>
        <textarea
          ref="taEl"
          class="editor-text mono"
          wrap="off"
          spellcheck="false"
          autocapitalize="off"
          autocomplete="off"
          aria-label="JavaScript（書き換えるとブロックに反映）"
          :value="studioState.codeText"
          @input="updateFromJsEditor(($event.target as HTMLTextAreaElement).value)"
          @scroll="syncGutter"
          @keydown.tab="onTab"
        />
      </div>

      <div class="code-foot">
        <div v-if="studioState.decompileError" class="problem is-err">
          <span class="problem-line mono">{{ studioState.decompileError.line }}行</span>
          <span class="problem-msg">構文エラー: {{ studioState.decompileError.message }}</span>
        </div>
        <template v-else>
          <button
            v-for="(f, i) in problems"
            :key="i"
            type="button"
            class="problem"
            :class="f.severity === 'error' ? 'is-err' : 'is-warn'"
            @click="jumpToLine(f.line)"
          >
            <span class="problem-line mono">{{ f.line }}行</span>
            <span class="problem-msg">{{ f.message }}</span>
          </button>
        </template>

        <dl class="facts">
          <div class="fact">
            <dt>必要なサービス</dt>
            <dd>
              <span v-for="s in usedServiceLabels" :key="s" class="fuel">{{ s }}</span>
              <span v-if="usedServiceLabels.length === 0">なし</span>
            </dd>
          </div>
          <div class="fact">
            <dt>1回あたりの燃料</dt>
            <dd>
              <span v-for="r in fuelRows" :key="r.label" class="fuel">
                {{ r.label }} <b class="num">{{ r.amount }}</b>{{ r.unit }}<template v-if="r.loop">×回数</template>
              </span>
            </dd>
          </div>
          <div v-if="!studioState.decompileError && problems.length === 0" class="fact">
            <dt>検査</dt>
            <dd class="ok">問題なし</dd>
          </div>
        </dl>
      </div>
    </section>

    <!-- テスト -->
    <section v-show="studioState.rightTab === 'test'" class="pane test-pane">
      <!-- Hopper 単体ハンドラ -->
      <div v-if="standaloneHopperEvent" class="test-form">
        <label class="field">
          <span>お客さん</span>
          <DropDown variant="ui" title="お客さん" :value="studioState.simCustomerId" :options="CUSTOMER_OPTS" @change="(v) => (studioState.simCustomerId = v)" />
        </label>
        <label class="field">
          <span>時刻</span>
          <DropDown variant="ui" title="時刻" :value="studioState.simHourMode" :options="HOUR_OPTS" @change="(v) => (studioState.simHourMode = v as typeof studioState.simHourMode)" />
        </label>
      </div>

      <!-- チェストショップ購入 -->
      <div v-else-if="activeTrigger === 'shop.purchased'" class="test-form">
        <label class="field">
          <span>お客さん</span>
          <DropDown variant="ui" title="お客さん" :value="studioState.simCustomerId" :options="CUSTOMER_OPTS" @change="(v) => (studioState.simCustomerId = v)" />
        </label>
        <label class="field">
          <span>ショップ</span>
          <DropDown
            variant="ui"
            title="ショップ"
            :value="studioState.simShopId"
            :options="studioState.shopEnv.shops.map((s) => ({ value: s.id, label: `${s.name} (${s.unitPrice}G)` }))"
            @change="(v) => (studioState.simShopId = v)"
          />
        </label>
        <label class="field">
          <span>個数</span>
          <input v-model.number="studioState.simQuantity" type="number" min="1" step="1" class="ctl num" />
        </label>
        <label class="field">
          <span>時刻</span>
          <DropDown variant="ui" title="時刻" :value="studioState.simHourMode" :options="HOUR_OPTS" @change="(v) => (studioState.simHourMode = v as typeof studioState.simHourMode)" />
        </label>
      </div>

      <!-- フォーム送信 -->
      <div v-else-if="activeTrigger === 'form.submitted'" class="test-form">
        <label class="field">
          <span>お客さん</span>
          <DropDown variant="ui" title="お客さん" :value="studioState.simCustomerId" :options="CUSTOMER_OPTS" @change="(v) => (studioState.simCustomerId = v)" />
        </label>
        <label class="field">
          <span>フォーム</span>
          <DropDown
            variant="ui"
            title="フォーム"
            :value="studioState.simFormId"
            :options="studioState.shopEnv.forms.map((f) => ({ value: f.id, label: f.name }))"
            @change="(v) => (studioState.simFormId = v)"
          />
        </label>
        <label v-for="fld in selectedForm?.fields ?? []" :key="fld.key" class="field">
          <span>{{ fld.label }} ({{ fld.key }})</span>
          <DropDown
            v-if="fld.type === 'player'"
            variant="ui"
            :title="fld.label"
            :value="String(studioState.simFormValues[fld.key] ?? CUSTOMER_NAME_OPTS[0].value)"
            :options="CUSTOMER_NAME_OPTS"
            @change="(v) => (studioState.simFormValues[fld.key] = v)"
          />
          <input
            v-else-if="fld.type === 'num'"
            v-model.number="studioState.simFormValues[fld.key]"
            type="number"
            class="ctl num"
          />
          <input
            v-else
            v-model="studioState.simFormValues[fld.key]"
            type="text"
            class="ctl"
          />
        </label>
        <label class="field">
          <span>時刻</span>
          <DropDown variant="ui" title="時刻" :value="studioState.simHourMode" :options="HOUR_OPTS" @change="(v) => (studioState.simHourMode = v as typeof studioState.simHourMode)" />
        </label>
      </div>

      <!-- メニューボタン押下 -->
      <div v-else-if="activeTrigger === 'menu.clicked'" class="test-form">
        <label class="field">
          <span>お客さん</span>
          <DropDown variant="ui" title="お客さん" :value="studioState.simCustomerId" :options="CUSTOMER_OPTS" @change="(v) => (studioState.simCustomerId = v)" />
        </label>
        <label class="field">
          <span>メニュー</span>
          <DropDown
            variant="ui"
            title="メニュー"
            :value="studioState.simMenuId"
            :options="studioState.shopEnv.menus.map((m) => ({ value: m.id, label: m.name }))"
            @change="onSelectMenu"
          />
        </label>
        <label class="field">
          <span>押すボタン</span>
          <DropDown variant="ui" title="ボタン" :value="studioState.simButtonKey" :options="menuButtonOpts" @change="(v) => (studioState.simButtonKey = v)" />
        </label>
        <label class="field">
          <span>時刻</span>
          <DropDown variant="ui" title="時刻" :value="studioState.simHourMode" :options="HOUR_OPTS" @change="(v) => (studioState.simHourMode = v as typeof studioState.simHourMode)" />
        </label>
      </div>

      <!-- オークション出品 -->
      <div v-else-if="activeTrigger === 'auction.listed'" class="test-form">
        <label class="field">
          <span>出品アイテム</span>
          <DropDown variant="ui" title="品目" :value="studioState.simAuctionItem" :options="ITEM_OPTS" @change="(v) => (studioState.simAuctionItem = v)" />
        </label>
        <label class="field">
          <span>即決価格</span>
          <span class="ctl-unit">
            <input v-model.number="studioState.simAuctionBuyout" type="number" min="1" step="10" class="ctl num" />
            <span>G</span>
          </span>
        </label>
        <label class="field">
          <span>個数</span>
          <input v-model.number="studioState.simAuctionCount" type="number" min="1" step="1" class="ctl num" />
        </label>
        <label class="field">
          <span>エンチャント（任意）</span>
          <input v-model="studioState.simAuctionEnchant" type="text" class="ctl mono" placeholder="mending 1" />
        </label>
      </div>

      <!-- 他法人からの呼び出し (Allay) -->
      <div v-else-if="activeTrigger === 'corp.called'" class="test-form">
        <label class="field">
          <span>公開関数名</span>
          <input v-model="studioState.simCalledFn" type="text" class="ctl mono" placeholder="add-points" />
        </label>
        <label class="field">
          <span>呼び出し元の識別名</span>
          <input v-model="studioState.simCallerId" type="text" class="ctl mono" placeholder="sample-shop" />
        </label>
        <label class="field">
          <span>お客さん</span>
          <DropDown
            variant="ui"
            title="お客さん"
            :value="studioState.simCalledWithCustomer ? studioState.simCustomerId : '__none__'"
            :options="[...CUSTOMER_OPTS, { value: '__none__', label: '指定なし (null)' }]"
            @change="(v) => { if (v === '__none__') studioState.simCalledWithCustomer = false; else { studioState.simCalledWithCustomer = true; studioState.simCustomerId = v } }"
          />
        </label>
        <label class="field">
          <span>引数 JSON (event.args)</span>
          <input v-model="studioState.simCalledArgsJson" type="text" class="ctl mono" placeholder='{"n":12}' />
        </label>
      </div>

      <!-- 布告の発出 -->
      <div v-else-if="activeTrigger === 'decree.issued'" class="test-form">
        <label class="field">
          <span>納品アイテム</span>
          <DropDown variant="ui" title="品目" :value="studioState.simDecreeItem" :options="ITEM_OPTS" @change="(v) => (studioState.simDecreeItem = v)" />
        </label>
        <label class="field">
          <span>必要数</span>
          <input v-model.number="studioState.simDecreeQty" type="number" min="1" step="1" class="ctl num" />
        </label>
        <label class="field">
          <span>総報酬</span>
          <span class="ctl-unit">
            <input v-model.number="studioState.simDecreeReward" type="number" min="1" step="100" class="ctl num" />
            <span>G</span>
          </span>
        </label>
        <label class="field">
          <span>時刻</span>
          <DropDown variant="ui" title="時刻" :value="studioState.simHourMode" :options="HOUR_OPTS" @change="(v) => (studioState.simHourMode = v as typeof studioState.simHourMode)" />
        </label>
      </div>

      <!-- 決済端末（既定） -->
      <div v-else class="test-form">
        <label class="field">
          <span>お客さん</span>
          <DropDown variant="ui" title="お客さん" :value="studioState.simCustomerId" :options="CUSTOMER_OPTS" @change="(v) => (studioState.simCustomerId = v)" />
        </label>
        <label class="field">
          <span>レジ</span>
          <DropDown variant="ui" title="レジ" :value="studioState.simTerminalId" :options="studioState.shopEnv.terminals.map((t) => ({ value: t.id, label: t.name }))" @change="(v) => (studioState.simTerminalId = v)" />
        </label>
        <label class="field">
          <span>時刻</span>
          <DropDown variant="ui" title="時刻" :value="studioState.simHourMode" :options="HOUR_OPTS" @change="(v) => (studioState.simHourMode = v as typeof studioState.simHourMode)" />
        </label>
        <label class="field">
          <span>支払額</span>
          <span class="ctl-unit">
            <input v-model.number="studioState.simAmount" type="number" inputmode="numeric" min="1" step="100" class="ctl num" />
            <span>G</span>
          </span>
        </label>
      </div>

      <div class="test-actions">
        <button type="button" class="btn btn-primary" :disabled="!canRun" @click="triggerRegisterPayment(1)">
          {{ primaryActionLabel }}
        </button>
        <button v-if="supportsBatch10" type="button" class="btn" :disabled="!canRun" @click="triggerRegisterPayment(10)">10回</button>
        <span class="spacer" />
        <button type="button" class="btn btn-quiet" @click="resetSimulation">リセット</button>
      </div>

      <div v-if="studioState.simBanner" class="banner" :class="`is-${studioState.simBanner.kind}`">
        {{ studioState.simBanner.text }}
      </div>

      <div ref="logEl" class="chat-log mono">
        <div v-if="feed.length === 0" class="chat-empty">「{{ primaryActionLabel }}」を押すと、通知・メニュー・契約・還元がここに出ます</div>
        <div v-for="item in feed" :key="item.id" class="chat-line" :class="`k-${item.kind}`">
          <div>{{ item.text }}</div>
          <div v-if="item.subtext" class="chat-sub">{{ item.subtext }}</div>
        </div>
      </div>

      <!-- Hopper 申し出・契約ライフサイクル操作 -->
      <div v-if="activeOffers.length > 0" class="hopper-box">
        <div class="checks-title">定期引き落とし（Hopper）</div>
        <div v-for="o in activeOffers" :key="o.id" class="hopper-row">
          <div class="hopper-info">
            <b>{{ o.name }}</b>
            <span class="muted">{{ o.toName }} / {{ o.amount }}G×毎{{ EVERY_JA[o.every] ?? o.every }}（上限 {{ o.total }}G・済 {{ o.chargedTotal }}G）</span>
          </div>
          <div class="hopper-btns">
            <button
              v-if="o.status === 'pending'"
              type="button"
              class="btn btn-sm"
              :disabled="!canRun"
              @click="triggerHopperLifecycle(o.id, 'offer.accepted')"
            >承諾</button>
            <template v-else-if="o.status === 'active'">
              <button type="button" class="btn btn-sm" :disabled="!canRun" @click="triggerHopperLifecycle(o.id, 'mandate.charged')">引き落とし</button>
              <button type="button" class="btn btn-sm" :disabled="!canRun" @click="triggerHopperLifecycle(o.id, 'mandate.ended', 'defaulted')">延滞終了</button>
              <button type="button" class="btn btn-sm" :disabled="!canRun" @click="triggerHopperLifecycle(o.id, 'mandate.ended', 'completed')">完了</button>
            </template>
            <span v-else class="muted">終了</span>
          </div>
        </div>
      </div>

      <div class="state-tables">
        <table class="kv">
          <caption>メモ（Chest）</caption>
          <tbody>
            <tr v-if="chestEntries.length === 0"><td class="muted" colspan="2">まだ無い</td></tr>
            <tr v-for="[k, v] in chestEntries" :key="k">
              <th class="mono" :title="k">{{ k }}</th>
              <td class="mono num">{{ JSON.stringify(v) }}</td>
            </tr>
          </tbody>
        </table>
        <table class="kv">
          <caption>名簿（このお客さん）</caption>
          <tbody>
            <tr v-if="attrEntries.length === 0"><td class="muted" colspan="2">まだ無い</td></tr>
            <tr v-for="[k, v] in attrEntries" :key="k">
              <th :title="String(k)">{{ k }}</th>
              <td class="num">{{ String(v) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

    </section>
  </aside>
</template>
