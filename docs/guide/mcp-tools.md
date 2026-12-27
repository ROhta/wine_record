# MCP ツール

このサーバーが公開する MCP ツールの一覧。

| ツール | 役割 | 副作用 |
| --- | --- | --- |
| `preview_record` | 下書きを正規化・検証し「保存される内容」をテキストで返す（保存前確認） | なし |
| `record_wine` | 確認済みの記録を Upstash Vector へ保存（明示承認後にのみ呼ぶ） | upsert |
| `get_jsa_taxonomy` | `color`（white/red）別・カテゴリ別の JSA 表現語彙を返す | なし |
| `search_wines` | 記録済みワインを観点別（外観/香り/味わい）に意味検索し、産地・ヴィンテージ・色・品種・スタイル・評価下限・飲んだ場所で構造的に絞り込む（読み取り専用・004/006） | なし |

## 記録項目（006）

基本項目（名前・生産者・産地・ヴィンテージ・色・輸入業者・購入店舗・JSA 表現タグ）に加え、次の拡張項目を任意で記録できる。

- `style`（`red` / `white` / `rose` / `sparkling-white` / `sparkling-rose` / `sparkling-red` / `fortified` / `flavored`）、`grapeVarieties`（品種の英名/日本語名ペア、最大 5 件）、`rating`（0〜5、0.5 刻み）、`alcoholPercent`、`drankAt` / `purchasedAt`（日付）、`drankPlace`、`impression`（感想）、`memo`、`nameAlt` / `producerAlt`（別表記）
- `color` は `style` 指定時に省略でき、style から導出される（ロゼ系 → red、酒精強化 → white 等。明示指定が常に優先）。導出結果は preview に表示される
- 非 JSA 表現の入力は格納時に JSA 語彙へ変換される: `tasteStages`（ボリューム/甘み/果実味/渋み/酸味の 5 段階表現）と `aromaDescriptors`（香りの自由記述、英語の語リスト）。生値は保持しない。変換できなかった段階・語は preview の未変換一覧（`unconverted`）で提示される
- 明示した JSA タグと変換結果はマージされる。味わいの段階変換を明示タグで抑制するには、構造化形式 `{subcategory, term}` で対象サブカテゴリを指定する必要がある（従来の文字列形式も受理するが、サブカテゴリを特定できないため変換は抑制されず、両方のタグが残る）。香りタグは明示分と変換分が重複排除のうえマージされる

## 検索（004/006）

- 観点別意味検索（外観/香り/味わい）に加え、`overall` を明示指定したときだけ全体テキスト（別表記・スタイル・品種・飲んだ場所・感想・メモ等を含む）の意味検索軸が加わる。未指定時は観点別検索のみで従来どおり
- 構造的絞り込みは exact 一致: 産地・ヴィンテージ・色に加え、`grapeVariety`（英名は大文字小文字無視・日本語名）、`style`、`minRating`（評価下限、評価なし記録は除外）、`drankPlace`
- 検索結果には拡張項目も全件含まれる（拡張前に保存された記録では null / 空配列）

契約の詳細は [`specs/001-record-wine/contracts/mcp-tools.md`](../../specs/001-record-wine/contracts/mcp-tools.md)、[`specs/004-wine-aspect-search/contracts/search-wines-tool.md`](../../specs/004-wine-aspect-search/contracts/search-wines-tool.md)、[`specs/006-record-columns/`](../../specs/006-record-columns/)（spec / plan / data-model / contracts）。
