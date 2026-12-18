<script setup lang="ts">
import { ref } from 'vue'
import {
  ALLAY_CORP_HANDLE_RE,
  ALLAY_FN_NAME_RE,
  HORN_CHOICE_KEYS,
  HORN_ITEMS,
  HORN_KEY_RE,
  HORN_VAR_LABEL,
  inferHornVars,
  resolveMcItemJa,
  type AttrType,
  type FormFieldType,
  type HornVarType,
  type ShopFormField,
} from '../core/nozkSpec'
import { showToast, studioState } from '../store/studioStore'
import DropDown from './DropDown.vue'

const newTermName = ref('')

const newShopName = ref('')
const newShopItem = ref('DIAMOND')
const newShopPrice = ref(100)

const newFormId = ref('')
const newFormName = ref('')
const newFormFields = ref('item:欲しい品ID:text,max:上限価格:num')

const newMenuId = ref('')
const newMenuName = ref('')
const newMenuButtons = ref('exchange,history')

const newAttrKey = ref('')
const newAttrName = ref('')
const newAttrType = ref<AttrType>('num')
const newAttrOpts = ref('ブロンズ,シルバー,ゴールド')

const newHornKey = ref('')
const newHornText = ref('')

const newAllayFn = ref('')
const newAllayRes = ref('{"ok":true}')
const newAllayFee = ref(0)

const ATTR_TYPE_LABEL: Record<string, string> = { num: '数', choice: '選択肢', bool: 'はい/いいえ', date: '日付' }
const ATTR_TYPE_OPTS = Object.entries(ATTR_TYPE_LABEL).map(([value, label]) => ({ value, label }))
const HORN_TYPE_OPTS = Object.entries(HORN_VAR_LABEL).map(([value, label]) => ({ value, label }))
const ITEM_OPTS = HORN_CHOICE_KEYS.map((k) => ({ value: k, label: `${resolveMcItemJa(k)} (${k})` }))
const HORN_ITEM_COUNT = Object.keys(HORN_ITEMS).length

function addTerminal() {
  const name = newTermName.value.trim()
  if (!name) return
  const nextId = String(studioState.shopEnv.terminals.length + 1)
  studioState.shopEnv.terminals.push({ id: nextId, name })
  newTermName.value = ''
}

function addShop() {
  const name = newShopName.value.trim()
  if (!name) return
  const nextId = String(101 + studioState.shopEnv.shops.length)
  studioState.shopEnv.shops.push({
    id: nextId,
    name,
    item: newShopItem.value,
    unitPrice: Math.max(1, Math.floor(Number(newShopPrice.value) || 100)),
    world: 'main',
    x: 120,
    y: 64,
    z: -45,
    capacity: 1728,
  })
  newShopName.value = ''
}

function addForm() {
  const id = newFormId.value.trim() || `fm_${studioState.shopEnv.forms.length + 1}`
  const name = newFormName.value.trim() || id
  const fields: ShopFormField[] = newFormFields.value
    .split(',')
    .map((raw) => raw.trim())
    .filter(Boolean)
    .map((part) => {
      const [k, l, t] = part.split(':').map((s) => s.trim())
      const type: FormFieldType = t === 'num' || t === 'player' ? t : 'text'
      return { key: k || 'field', label: l || k || '項目', type }
    })
  if (fields.length === 0) return
  if (studioState.shopEnv.forms.some((f) => f.id === id)) {
    showToast('同じIDのフォームがあります')
    return
  }
  studioState.shopEnv.forms.push({ id, name, fields })
  newFormId.value = ''
  newFormName.value = ''
}

function addMenu() {
  const id = newMenuId.value.trim() || `mn_custom_${studioState.shopEnv.menus.length + 1}`
  const name = newMenuName.value.trim() || id
  const buttons = newMenuButtons.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (buttons.length === 0) return
  if (studioState.shopEnv.menus.some((m) => m.id === id)) {
    showToast('同じIDのメニューがあります')
    return
  }
  studioState.shopEnv.menus.push({ id, name, buttons })
  newMenuId.value = ''
  newMenuName.value = ''
}

function addAttr() {
  const key = newAttrKey.value.trim().toLowerCase()
  const name = newAttrName.value.trim() || key
  if (!/^[a-z0-9_]{1,24}$/.test(key) || key === 'name') {
    showToast('属性キーは半角英小文字・数字・_（1〜24文字、name以外）にしてください')
    return
  }
  if (studioState.shopEnv.attrs.some((a) => a.key === key)) return
  const options =
    newAttrType.value === 'choice'
      ? newAttrOpts.value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined
  studioState.shopEnv.attrs.push({
    key,
    name,
    type: newAttrType.value,
    ...(options ? { options } : {}),
  })
  newAttrKey.value = ''
  newAttrName.value = ''
}

function addAllayEndpoint() {
  const fn = newAllayFn.value.trim()
  const parts = fn.split('/')
  if (parts.length !== 2 || !ALLAY_CORP_HANDLE_RE.test(parts[0]) || !ALLAY_FN_NAME_RE.test(parts[1])) {
    showToast('呼び出し名は「識別名/公開関数名」（半角英小文字・数字・-）で入力してください')
    return
  }
  if (studioState.shopEnv.allayEndpoints.some((e) => e.fn === fn)) {
    showToast('同じ呼び出し名の公開関数があります')
    return
  }
  studioState.shopEnv.allayEndpoints.push({
    fn,
    fee: Math.max(0, Math.floor(Number(newAllayFee.value) || 0)),
    byCustomerOnly: false,
    all: true,
    resultJson: newAllayRes.value.trim() || 'null',
  })
  newAllayFn.value = ''
}

function addHornTemplate() {
  const key = newHornKey.value.trim().toLowerCase()
  const text = newHornText.value.trim()
  if (!HORN_KEY_RE.test(key) || !text) {
    showToast('テンプレートキーは半角英小文字・数字・_ で入力してください')
    return
  }
  if (studioState.shopEnv.hornTemplates.some((t) => t.key === key)) {
    showToast('同じキーのテンプレートがあります')
    return
  }
  studioState.shopEnv.hornTemplates.push({ key, text, vars: inferHornVars(text) })
  newHornKey.value = ''
  newHornText.value = ''
}
</script>

<template>
  <div v-if="studioState.showShopModal" class="modal-scrim" @pointerdown.self="studioState.showShopModal = false">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="shop-modal-title">
      <div class="modal-head">
        <h2 id="shop-modal-title">お店の設定</h2>
        <button type="button" class="btn btn-quiet" @click="studioState.showShopModal = false">閉じる</button>
      </div>

      <div class="modal-body">
        <section class="form-sec">
          <label class="form-label" for="corp-name">法人名・識別名（テスト用）</label>
          <div class="form-row">
            <input id="corp-name" v-model="studioState.shopEnv.corpName" type="text" class="ctl grow" placeholder="法人名" />
            <input v-model="studioState.shopEnv.corpHandle" type="text" class="ctl ctl-key mono" placeholder="識別名 (nozk-shop)" />
          </div>
        </section>

        <section class="form-sec">
          <div class="form-label">賭場の許可（カジノ営業認可）</div>
          <label class="form-check">
            <input v-model="studioState.shopEnv.casinoLicensed" type="checkbox" />
            <span>賭場の許可がある法人として検査する</span>
          </label>
          <p class="form-help">
            Nozk 本番では許可の有無にかかわらず <code>Math.random()</code> は使えません（再試行で結果が変わるのを防ぐため）。
            代わりにイベントIDから計算するくじ（<code>0〜99のくじ</code>＝<code>parseInt(event.id.slice(4), 16) % 100</code>）を使います。
            オンにすると「くじ＋還元」が公開エラーではなく注意表示になり、「かんたん」モードにも <code>0〜99のくじ</code> が出ます。
          </p>
        </section>

        <section class="form-sec">
          <div class="form-label">レジ</div>
          <ul class="tag-list">
            <li v-for="(t, idx) in studioState.shopEnv.terminals" :key="t.id" class="tag">
              <span>{{ t.name }} <span class="muted">#{{ t.id }}</span></span>
              <button
                v-if="studioState.shopEnv.terminals.length > 1"
                type="button"
                class="tag-x"
                :aria-label="`${t.name} を削除`"
                @click="studioState.shopEnv.terminals.splice(idx, 1)"
              >×</button>
            </li>
          </ul>
          <div class="form-row">
            <input v-model="newTermName" type="text" class="ctl grow" placeholder="新しいレジ名" @keydown.enter="addTerminal" />
            <button type="button" class="btn" @click="addTerminal">追加</button>
          </div>
        </section>

        <section class="form-sec">
          <div class="form-label">チェストショップ（テスト用）</div>
          <ul class="tag-list">
            <li v-for="(s, idx) in studioState.shopEnv.shops" :key="s.id" class="tag">
              <span>{{ s.name }} <span class="muted">{{ resolveMcItemJa(s.item) }} {{ s.unitPrice }}G</span></span>
              <button
                v-if="studioState.shopEnv.shops.length > 1"
                type="button"
                class="tag-x"
                :aria-label="`${s.name} を削除`"
                @click="studioState.shopEnv.shops.splice(idx, 1)"
              >×</button>
            </li>
          </ul>
          <div class="form-row">
            <input v-model="newShopName" type="text" class="ctl grow" placeholder="ショップ名" />
            <DropDown variant="ui" class="dd-fit" title="品目" :value="newShopItem" :options="ITEM_OPTS" @change="(v) => (newShopItem = v)" />
            <input v-model.number="newShopPrice" type="number" min="1" class="ctl ctl-num num" placeholder="単価G" />
            <button type="button" class="btn" @click="addShop">追加</button>
          </div>
        </section>

        <section class="form-sec">
          <div class="form-label">メニュー（Shulker / メニューテスト用）</div>
          <ul class="tag-list">
            <li v-for="(m, idx) in studioState.shopEnv.menus" :key="m.id" class="tag">
              <span>{{ m.name }} <code class="muted">{{ m.id }}</code> <span class="muted">[{{ m.buttons.join(', ') }}]</span></span>
              <button
                v-if="studioState.shopEnv.menus.length > 1"
                type="button"
                class="tag-x"
                :aria-label="`${m.name} を削除`"
                @click="studioState.shopEnv.menus.splice(idx, 1)"
              >×</button>
            </li>
          </ul>
          <div class="form-row">
            <input v-model="newMenuId" type="text" class="ctl ctl-key mono" placeholder="ID (mn_...)" />
            <input v-model="newMenuName" type="text" class="ctl ctl-key" placeholder="表示名" />
            <input v-model="newMenuButtons" type="text" class="ctl grow" placeholder="ボタンキー (exchange,history)" />
            <button type="button" class="btn" @click="addMenu">追加</button>
          </div>
        </section>

        <section class="form-sec">
          <div class="form-label">フォーム（テスト用）</div>
          <ul class="tag-list">
            <li v-for="(f, idx) in studioState.shopEnv.forms" :key="f.id" class="tag">
              <span>{{ f.name }} <code class="muted">{{ f.id }}</code> <span class="muted">({{ f.fields.map((x) => x.key).join(', ') }})</span></span>
              <button
                v-if="studioState.shopEnv.forms.length > 1"
                type="button"
                class="tag-x"
                :aria-label="`${f.name} を削除`"
                @click="studioState.shopEnv.forms.splice(idx, 1)"
              >×</button>
            </li>
          </ul>
          <div class="form-row">
            <input v-model="newFormId" type="text" class="ctl ctl-key mono" placeholder="ID (fm_...)" />
            <input v-model="newFormName" type="text" class="ctl ctl-key" placeholder="フォーム名" />
            <input v-model="newFormFields" type="text" class="ctl grow" placeholder="項目 (key:名:text|num|player)" />
            <button type="button" class="btn" @click="addForm">追加</button>
          </div>
        </section>

        <section class="form-sec">
          <div class="form-label">他法人の公開関数（Allay 呼び出しテスト用）</div>
          <ul class="tag-list">
            <li v-for="(ep, idx) in studioState.shopEnv.allayEndpoints" :key="ep.fn" class="tag">
              <span><code class="mono">{{ ep.fn }}</code> <span class="muted">→ {{ ep.resultJson }}{{ ep.fee > 0 ? ` (${ep.fee}G)` : '' }}</span></span>
              <button
                v-if="studioState.shopEnv.allayEndpoints.length > 1"
                type="button"
                class="tag-x"
                :aria-label="`${ep.fn} を削除`"
                @click="studioState.shopEnv.allayEndpoints.splice(idx, 1)"
              >×</button>
            </li>
          </ul>
          <div class="form-row">
            <input v-model="newAllayFn" type="text" class="ctl grow mono" placeholder="sample-mall/add-points" />
            <input v-model="newAllayRes" type="text" class="ctl ctl-key mono" placeholder="戻り値JSON (120)" />
            <input v-model.number="newAllayFee" type="number" min="0" class="ctl ctl-num num" placeholder="料金G" />
            <button type="button" class="btn" @click="addAllayEndpoint">追加</button>
          </div>
        </section>

        <section class="form-sec">
          <div class="form-label">会員名簿の項目</div>
          <p class="form-help">キーは Nozk の管理画面で決めたもの（半角英小文字）。ブロックには表示名だけが出ます。</p>
          <ul class="tag-list">
            <li v-for="(a, idx) in studioState.shopEnv.attrs" :key="a.key" class="tag">
              <span>{{ a.name }} <code class="muted">{{ a.key }}</code> <span class="muted">{{ ATTR_TYPE_LABEL[a.type] ?? a.type }}</span></span>
              <button type="button" class="tag-x" :aria-label="`${a.name} を削除`" @click="studioState.shopEnv.attrs.splice(idx, 1)">×</button>
            </li>
          </ul>
          <div class="form-row">
            <input v-model="newAttrKey" type="text" class="ctl ctl-key mono" placeholder="キー (points)" />
            <input v-model="newAttrName" type="text" class="ctl ctl-key" placeholder="表示名" />
            <DropDown variant="ui" class="dd-fit" title="型" :value="newAttrType" :options="ATTR_TYPE_OPTS" @change="(v) => (newAttrType = v as AttrType)" />
            <button type="button" class="btn" @click="addAttr">追加</button>
          </div>
          <input
            v-if="newAttrType === 'choice'"
            v-model="newAttrOpts"
            type="text"
            class="ctl"
            placeholder="選択肢（カンマ区切り）"
          />
        </section>

        <section class="form-sec">
          <div class="form-label">全体放送のテンプレート</div>
          <p class="form-help">
            全体放送は、Nozk の管理画面で作って AI 審査を通し「公開」したテンプレートしか送れません。
            そのテンプレートの<b>キー</b>と<b>本文</b>を写し、<code>{変数}</code> の型を管理画面と同じにしてください。
            放送する関数は、テンプレートの［許可する関数］に入れておく必要があります（入れないと horn_not_allowed）。
          </p>
          <ul class="tag-list is-col">
            <li v-for="(h, idx) in studioState.shopEnv.hornTemplates" :key="h.key" class="tag tag-tpl">
              <div class="tpl-main">
                <span class="tag-text"><code>{{ h.key }}</code> {{ h.text }}</span>
                <div v-if="Object.keys(h.vars).length" class="tpl-vars">
                  <label v-for="(vt, vk) in h.vars" :key="vk" class="tpl-var">
                    <code>{{ '{' + vk + '}' }}</code>
                    <DropDown variant="ui" class="dd-sm" :title="`{${vk}} の型`" :value="vt" :options="HORN_TYPE_OPTS" @change="(v) => (h.vars[vk] = v as HornVarType)" />
                  </label>
                </div>
              </div>
              <button type="button" class="tag-x" :aria-label="`${h.key} を削除`" @click="studioState.shopEnv.hornTemplates.splice(idx, 1)">×</button>
            </li>
          </ul>
          <div class="form-row">
            <input v-model="newHornKey" type="text" class="ctl ctl-key mono" placeholder="キー (big_win)" />
            <input v-model="newHornText" type="text" class="ctl grow" placeholder="本文（例: {name}様がゴールド会員になりました）" />
            <button type="button" class="btn" @click="addHornTemplate">追加</button>
          </div>
          <p class="form-help">
            型：数値＝数（null は不可）／プレイヤー名＝実在するプレイヤー名（ふつうは「お客さんの名前」）／アイテム名＝Minecraft の全アイテム名（{{ HORN_ITEM_COUNT }} 種類、DIAMOND・BREAD など）に対応。変数は 5 個まで。
          </p>
        </section>
      </div>
    </div>
  </div>
</template>
