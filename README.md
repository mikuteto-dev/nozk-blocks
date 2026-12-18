# Nozk Blocks

Minecraft 経済サーバー Nozk MC の法人サービス（Crafter / `export default async function (event)`）向けのビジュアルブロックエディタです。Scratch ライクなブロック組み立てと ES2023 JavaScript コードを双方向にロスレス変換し、燃料推計・静的検査・ドライラン・ローカル模擬実行をブラウザ単体で完結できます。

- **双方向変換**: ブロック IR ⇄ ES2023 JavaScript（`acorn` ベース）。公式ドキュメントの全レシピを `[生JS]` フォールバックなしで往復変換
- **全トリガー・全サービス対応**: 7 トリガー + Hopper 3 イベント（複数帽子スクリプト）、全 9 `nozk.*` サービスに対応
- **燃料・通信削減**: 重複読み取りの自動キャッシュ・書き込み値フォワーディング（常時）＋連続 `incr` / 上書き `set` の 1 クリック統合
- **コンソール互換リンター & 自動ドライラン**: `ec.nozk.dev/console` 準拠の静的検査（冪等キー、`menus.open` トリガー制約、`event.id` データフロー追跡つき疑似乱数検査、燃料計算）に加え、編集後に裏で隔離ワールドによるドライラン（2連続実行・少額10G端数・同一 `event.id` 再送・`fuel_empty` 再試行）を自動実行
- **内蔵シミュレーター**: 全トリガーの模擬イベント送信、Chest / Scoreboard 状態確認、Hopper 定期引き落としライフサイクル（承諾 → 引き落とし → 延滞終了 / 完了）の対話テスト

## 対応仕様

### トリガー・イベント

| 種別 | イベント (`event.type`) | 用途 |
| :--- | :--- | :--- |
| 主トリガー | `terminal.paid` | 決済端末での支払い |
| 主トリガー | `shop.purchased` | チェストショップでの購入 |
| 主トリガー | `form.submitted` | フォーム送信（各入力フィールド・プレイヤー型対応） |
| 主トリガー | `menu.clicked` | Shulker メニューのボタン押下 |
| 主トリガー | `auction.listed` | オークション出品通知（Spyglass 受信燃料計上） |
| 主トリガー | `decree.issued` | 王室布告の発令通知（Spyglass 受信燃料計上） |
| 主トリガー | `corp.called` | 他法人からの公開関数呼び出し（Allay / `return` 戻り値・`throw new Error` 応答対応） |
| 追加帽子 (Hopper) | `offer.accepted` / `mandate.charged` / `mandate.ended` | 定期引き落とし・分割回収の承諾・課金・終了コールバック |

### サービス (`nozk.*`)

| サービス | 名前空間 | 主なブロック・機能 |
| :--- | :--- | :--- |
| Chest | `nozk.chest` | 客メモ / 店メモ（`get` / `set` / `incr` / `delete`）、スタンプカード、初回来店分岐、自由キー読み書き |
| Emerald | `nozk.payouts` | 割合還元（上限・0Gガード自動付与）、固定・計算額還元（`event.id` 冪等キー自動管理） |
| Bell | `nozk.bell` | チャット通知（文字連結、日次上限 20 通・80 文字・URL 禁止検査） |
| Scoreboard | `nozk.attrs` | 会員名簿の読み取り・更新・加算、閾値到達（昇格）判定 |
| Spyglass | `nozk.market` | 相場 `get`、出品一覧 `auctions`、ロット詳細 `auction`、落札履歴 `auctionHistory`、布告一覧 `decrees` |
| Hopper | `nozk.offers` | 定額サブスクリプション（解約可）および前払い `payout` 付き分割回収の申し出作成 |
| Horn | `nozk.horn` | 全体放送テンプレート差し込み（全 1,843 Minecraft アイテム辞書・型検査・上限スキップ対応） |
| Shulker | `nozk.menus` | メニュー画面表示（差し込み値・ボタン表示/個数上書き・`not_now` / `offline` 安全スキップ） |
| Allay | `nozk.allay` | 他法人の公開関数呼び出し（`call`・引数 `args`・顧客引き継ぎ・戻り値変数バインド・`try` 保護） |

## 使い方

1. 左パレット（**かんたん** / **ぜんぶ** 切替）からブロックをキャンバスへドラッグ、または右の **コード** タブに直接 JavaScript を貼り付けます。
2. **お店の設定** からテスト用の法人名、賭場営業認可の有無、レジ、チェストショップ、メニュー、フォーム、会員名簿属性、全体放送テンプレートを設定できます。
3. **テスト** タブでイベントを発火して通知・放送・メニュー・契約・Chest・名簿の挙動を確認し、右上の **コピー** から Nozk 管理画面の `index.js` に貼り付けます。

## 開発

```bash
bun install
bun run dev      # 開発サーバー起動
bun run test     # Vitest 単体・往復変換・リンター・シミュレーターテスト
bun run build    # vue-tsc 型検査 + Vite 本番ビルド (dist/)
```

## 関連リンク

- Nozk 公式ドキュメント: https://developers.nozk.dev/
- Nozk サービス管理画面: https://ec.nozk.dev/console
