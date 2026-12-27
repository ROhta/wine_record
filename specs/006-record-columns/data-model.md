# データモデル: 記録カラムの拡張（vinica 項目への対応）

001 の `WineRecord` を拡張する。`overall` namespace のメタデータが正本である点、
観点別 namespace が表現タグのみを持つ点は不変。変換入力（段階表現・香り自由記述）は
記録に保持されず、格納時に JSA タグへ変換される（spec FR-004 / FR-006）。

## WineRecord（拡張後）

既存フィールド（wineId / name / color / producer / region / vintage / importer / store /
appearanceTerms / aromaTerms / tasteTerms / imageUrl / recordedAt）は型・意味とも不変。
以下を追加する。すべて任意入力で、未入力は null（品種のみ空配列）。

| フィールド | 型 | 検証・正規化 | 備考 |
|---|---|---|---|
| `style` | `WineStyle \| null` | enum 外は項目エラー | 下記 WineStyle。color とは独立（D1） |
| `grapeVarieties` | `GrapeVariety[]` | 最大 5 件。6 件以上は項目エラー。各要素は英名・日本語名の少なくとも一方が非空 | 順序保持。割合は持たない |
| `rating` | `number \| null` | 0〜5、0.5 刻み（`rating * 2` が整数）。範囲外・刻み外は項目エラー | FR-003 |
| `alcoholPercent` | `number \| null` | 有限数、0 超 100 以下。それ以外は項目エラー | 実測 6.0〜20.0 |
| `drankAt` | `string \| null` | `YYYY-MM-DD` 形式かつ実在日付。それ以外は項目エラー | 前後関係は検証しない（spec エッジケース） |
| `purchasedAt` | `string \| null` | 同上 | |
| `drankPlace` | `string \| null` | トリム済み非空、空は null | |
| `impression` | `string \| null` | 同上 | 飲んだ感想 |
| `memo` | `string \| null` | 同上 | |
| `nameAlt` | `string \| null` | 同上 | ワイン名の別表記 |
| `producerAlt` | `string \| null` | 同上 | 生産者の別表記 |

```ts
type WineStyle =
  | "red" | "white" | "rose"
  | "sparkling-white" | "sparkling-rose" | "sparkling-red"
  | "fortified" | "flavored"

interface GrapeVariety {
  nameEn: string | null
  nameJa: string | null
}
```

### color の導出（D1）

入力 `color` が省略され `style` がある場合のみ導出する。明示 `color` が常に優先。
両方省略は現行どおり項目エラー。

| style | 導出 color |
|---|---|
| red / sparkling-red / rose / sparkling-rose / flavored | red |
| white / sparkling-white / fortified | white |

## 変換入力（記録に保持しない）

| 入力フィールド | 型 | 変換先 |
|---|---|---|
| `tasteStages` | `{volume?, sweetness?, fruitiness?, astringency?, acidity?}` 各値は日本語ラベル文字列 | contracts/conversion-tables.md の変換表で tasteTerms（果実味のみ aromaTerms）へ |
| `aromaDescriptors` | `string[]`（各要素内のカンマ区切りも分解） | 辞書引きで aromaTerms へ |

- 段階ラベルが値域外（軸ごとの 5 ラベル + 「不明」以外）は項目エラー。
  「不明」は未入力として無視する。
- 変換タグは明示指定タグと重複排除してマージする。味わいはサブカテゴリ単位で
  明示指定を優先し、競合した変換タグは未変換一覧へ回す（D4）。
- 明示 `tasteTerms` の要素は文字列（従来形式）または
  `{subcategory, term}`（構造化形式）。構造化形式のみサブカテゴリが特定でき、
  そのサブカテゴリへの変換を抑制する。従来形式で複数サブカテゴリに属する曖昧な
  タグ（赤「力強い」、白「軽い」「強い」）は変換を抑制しない
  （contracts/conversion-tables.md 共通規則）。保存形は従来どおり文字列配列。
- 未変換一覧: `{field: "tasteStages.fruitiness" | "aromaDescriptors" | ..., value: string,
  reason: "no-mapping" | "superseded-by-explicit"}`。preview のみに提示する（D7）。

## メタデータ格納（overall）

既存キーに加え、拡張フィールドを同名キーで格納する。`grapeVarieties` は
オブジェクト配列のまま格納する（D5）。Upstash Vector がネストしたオブジェクト配列を
受理しないことが実装時の実機確認で判明した場合は、JSON 文字列化して格納し
読み取り側でパースする代替に切り替える（契約・型は変えない）。

読み取り側（検索結果の復元・構造判定）は、拡張キーの欠落・型不一致を
null / 空配列として扱う。拡張前の既存記録は移行なしに読める（FR-010）。

## overall 結合テキスト（D6）

`name / nameAlt / producer / producerAlt / 産地各層 / スタイル日本語ラベル /
品種英名・日本語名 / drankPlace / impression / memo / 全表現タグ` を空白結合する。
スタイル日本語ラベルは 赤ワイン / 白ワイン / ロゼワイン / スパークリングワイン（白）/
スパークリングワイン（ロゼ）/ スパークリングワイン（赤）/ 酒精強化ワイン /
フレーバードワイン。評価・度数・日付は含めない。
観点別 namespace のテキストは表現タグのみ（不変）。

## 検索クエリ拡張（D6）

| パラメータ | 型 | 判定 |
|---|---|---|
| `grapeVariety` | string | 品種の英名（大文字小文字無視）または日本語名と exact 一致する記録のみ |
| `style` | WineStyle | exact 一致。enum 外は項目エラー |
| `minRating` | number | `rating >= minRating`。評価なし記録は除外。0〜5 外は項目エラー |
| `drankPlace` | string | exact 一致 |
| `overall` | string | 全体テキスト（overall namespace）に対する意味検索フレーズ（D6）。観点表現・構造条件と組み合わせ可能で、これ単独でも検索条件として成立する |
| `weights.overall` | number | overall 軸の重み（> 0、未指定は 1）。既存の観点重みと同じ規則 |

既存の構造条件（region / vintage / color）および観点表現と AND で組み合わせる。
構造条件はいずれか単独でも検索可能（観点表現も overall も無い場合は overall 走査）。
`overall` 指定時は overall namespace を意味検索し、観点別スコアとは独立の軸として
重み付き合成する（D6）。構造条件の exact 判定は overall 検索時も従来どおり適用し、
ベクトル距離で代替しない（原則 IV）。

検索結果アイテムには拡張項目を全て追加する（style / grapeVarieties / rating /
alcoholPercent / drankAt / drankPlace / purchasedAt / impression / memo /
nameAlt / producerAlt）。既存記録では null / 空配列。保存した拡張項目は
検索結果から全て取得できる（US1 受け入れシナリオ 2）。
意味検索（観点 and/or overall）時は従来の `score` / `aspectScores` に加え、
overall 軸を指定した場合はその内訳スコアも返す。

## posts 35 カラム写像表（FR-011 / D8）

| posts カラム | 写像先 | 変換・プレースホルダ |
|---|---|---|
| 投稿日時 | `recordedAt` | `YYYY/MM/DD HH:mm` → ISO 8601。インポート層が設定（ツール契約には開かない） |
| ワイン名(名称1) | `name` | 空 5 件は全項目不明の記録（#123 で除外判断） |
| ワイン名(名称2) | `nameAlt` | 「不明」→ null |
| ヴィンテージ | `vintage` | `2017年` → 2017、`年` → null |
| スタイル | `style` + color 導出 | `赤ワイン` → red 等。「不明」→ style null、color は #123 で個別判断 |
| アルコール度数 | `alcoholPercent` | `13.00%` → 13.0、`%` / `不明` → null |
| 生産者(名称1) | `producer` | 「不明」→ null |
| 生産者(名称2) | `producerAlt` | 「不明」→ null |
| 生産国 / 生産地域(大) / (中) / (小) | `region.country / region / subregion / commune` | 空 → null |
| 品種1〜5 (名称1/名称2) | `grapeVarieties[0..4]` | 英名/日本語名ペア。空ペアは詰める |
| 飲んだ感想 | `impression` | |
| 評価 | `rating` | 文字列 → number |
| ボリューム / 甘み / 果実味 / 渋み / 酸味 | `tasteStages` | ラベルそのまま。「不明」は無視 |
| 香り | `aromaDescriptors` | カンマ分解 |
| 飲んだ日 | `drankAt` | `YYYY-MM-DD` そのまま |
| 買った日 | `purchasedAt` | 同上 |
| 買った場所 | `store` | 現行 store を流用 |
| 飲んだ場所 | `drankPlace` | |
| メモ | `memo` | 実測 0 件だが写像は定義する |

意図的に落とすカラムは無い。`importer` / `imageUrl` は posts に対応カラムが無く null になる
（画像は #7 / #123 の範囲）。
