# データモデル: vinica 履歴インポート

記録そのもののスキーマ・保存形は spec 006 のまま変えない（FR-012）。
本書はインポート層が扱う中間表現（入力行・計画・レポート）と、
写像表に無い判断（ID 導出・recordedAt 変換・除外と推定色）の確定事項を定める。
35 カラムの写像は [006 data-model.md](../006-record-columns/data-model.md) の
「posts 35 カラム写像表」が正本であり、ここでは再掲しない（FR-002）。

## 入力行（PostsRow）

posts CSV の 1 行。35 カラム名をキーとする文字列レコード。
ヘッダが写像表の 35 カラムと一致しない入力は受け付けない（research D8）。

## 記録 ID の導出（research D1）

```text
wineId = "vinica-" + sha256hex(trim(投稿日時) + "\n" + trim(ワイン名(名称1)))[0..32]
```

- 投稿日時は入力文字列そのまま（`YYYY/MM/DD HH:mm`）を使う。
  recordedAt への変換結果ではなく入力文字列をキーにすることで、
  変換規則の将来変更で ID が変わらない。
- 計画生成時に ID の重複を検出し、重複した行は検証エラーとして報告する
  （実測では 763 件すべて一意）。
- 通常利用の記録は UUID のため接頭辞で判別できる。取り消しは
  `vinica-` 接頭辞の ID のみに限定する（FR-008）。

## recordedAt の変換（FR-004）

- 投稿日時 `YYYY/MM/DD HH:mm` は日本時間（Asia/Tokyo）の壁時計時刻とみなす。
- 保存形は現行の通常利用記録と同じ UTC ISO 8601（ミリ秒）へ変換する。
  例: `2021/04/17 8:52` → `2021-04-16T23:52:00.000Z`。
- 形式が合わない・実在しない日時の行は検証エラーとする（黙って補正しない）。
- ツール契約には開かず、インポート層が `WineRecord.recordedAt` へ直接設定する。

## 除外と推定色の判定表（FR-001 / FR-003）

判定は計画生成の冒頭で、写像・検証より前に行う。

| 条件 | 扱い | レポート表記 |
|---|---|---|
| ワイン名(名称1) が空 | 除外（5 件） | 理由「ワイン名が空」 |
| ワイン名が「ワイン以外の飲料」/「alcohol free drink (not wine)」 | 既定で除外（2 件）。含める決定時は推定色 red / white で対象化 | 理由「ワイン以外の飲料（未決・既定で除外）」または推定色一覧 |
| スタイル「不明」かつワイン 6 件（spec 背景に列挙） | 推定色で対象化（style は null） | 推定色一覧に名前と色を明記 |
| 上記以外 | 写像表どおり | — |

推定色 6 件は名前をキーとする判定表で持つ（Romio Chianti → red、
Tokaji Aszú 5 Puttonyos → white、Laseda Cava Brut → white、
Lion d'Or Rouge Sec → red、Argatia Naoussa Single Vineyard → red、
Huis Ten Bosch Piemonte Barbera → red）。
スタイル「不明」で判定表に無い名前が現れた場合は検証エラーとし、
黙って色を決めない（入力更新時の防御）。

## インポート計画（ImportPlan）

dry-run と apply が共有する中間表現（research D3）。計画生成は純粋処理で、
書き込みも認証情報も要らない。

| フィールド | 内容 |
|---|---|
| `inputCount` | 入力行数（763） |
| `targets` | 対象行の配列。各要素は wineId、写像・検証済みの `WineRecord`、未変換一覧、推定色フラグ |
| `excluded` | 除外行の配列（行番号、ワイン名、理由） |
| `errors` | 検証エラー行の配列（行番号、ワイン名、項目エラー一覧） |
| `unconvertedSummary` | 未変換の集計（香りの未変換語の延べ件数と語別件数、果実味の未変換件数） |
| `inferredColors` | 推定色で保存する行の一覧（ワイン名、推定色） |

件数の不変条件: `inputCount = targets + excluded + errors`。
検証エラーが 1 件でもある計画は apply を拒否する（先に直して dry-run し直す。
部分的な取り込みで照合を曖昧にしない）。

## 実行結果レポート（ImportReport）

apply / probe / rollback の実行ごとに JSON ファイルへ書き出す（research D7）。
リポジトリにはコミットしない。

| フィールド | 内容 |
|---|---|
| `mode` | `apply` / `probe` / `rollback` |
| `executedAt` | 実行日時（UTC ISO 8601） |
| `inputSha256` | 入力 CSV の sha256（rollback 時は元レポートから引き継ぐ） |
| `counts` | 内訳（入力 / 対象 / 新規保存 / スキップ（既存）/ 観点補完 / 除外 / エラー） |
| `savedIds` | 今回新規保存した wineId 一覧（取り消しの対象） |
| `skippedIds` | 既存のためスキップした wineId 一覧 |
| `excluded` / `errors` | 計画の除外・エラー一覧 |
| `unconvertedSummary` / `unconvertedByRecord` | 未変換の集計と記録別一覧（FR-005） |
| `inferredColors` | 推定色の一覧（FR-003） |

照合（FR-009）はレポートの内訳で確認する。初回 apply では
「入力 763 件 = 新規保存 + 除外 + エラー（0）」が成り立つこと、
再実行では新規保存 0 件・スキップ = 対象件数になることをもって
SC-002 / SC-003 の件数面を満たす。検索取得の確認は quickstart.md の手順による。

## 保存形（不変の確認）

- overall namespace が正本、観点別 namespace は表現タグのみ、という現行構成のまま。
  表現が空の観点は現行どおりスキップする（香り空 18 件等）。
- `imageUrl` / `importer` は null（posts に対応カラムなし。画像は #7）。
- メタデータにインポート由来を示すキーは追加しない。由来の判別は
  wineId の `vinica-` 接頭辞で行い、保存形を通常利用記録と揃える。
