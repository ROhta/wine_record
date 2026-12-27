# 実装計画: 記録カラムの拡張（vinica 項目への対応）

**ブランチ**: `006-record-columns-plan` | **日付**: 2026-12-27 | **仕様**: [spec.md](./spec.md)

**入力**: `/specs/006-record-columns/spec.md` の機能仕様

## 概要

記録スキーマに vinica 項目（スタイル・品種・評価・アルコール度数・飲んだ日/場所・
買った日・感想・メモ・別表記）を任意カラムとして追加し、味わいの段階表現と香りの
自由記述は格納時に JSA 語彙へ変換して既存タグに入れる（生値は保持しない）。
検索には品種・スタイル・評価下限・飲んだ場所の構造的絞り込みを追加する。
既存記録・既存入力・既存検索は移行なしにそのまま動く（後方互換）。

技術的アプローチ（調査で確定。詳細は [research.md](./research.md)）:

- **スタイルと color の分離（D1）**: `style` は独立した任意 enum カラムとして追加し、
  `color`（white/red 必須）は JSA 語彙セットの選択子として維持する。color 省略時は
  style から導出する（ロゼ系 → red、酒精強化 → white。実データの語彙適合に基づく既定値で、
  明示 color が常に優先し、導出結果は preview に表示される）。
- **段階表現の変換表（D2）**: ボリューム → アタック、甘み → 甘味、酸味 → 酸味、
  渋み → タンニン分（赤）/ 苦味（白）を 5 段階 × 白/赤の全セルで定義する。
  果実味は双極軸のためフルーティ側のみ香りの印象「第1アロマが強い」へ変換し、
  普通・スパイシー側は未変換として preview に示す。
- **香り変換辞書（D3）**: vinica の香り語彙は統制語彙 75 語のみであり、全語について
  白/赤別の変換先を定義した（[contracts/conversion-tables.md](./contracts/conversion-tables.md)）。
  実データ適用時の変換率は延べ語数で 93.8%、全語変換可能な記録は 77.6%。
  変換できない語は黙って落とさず preview の未変換一覧に理由付きで示す。
- **selectCount は強制しない（D4）**: 現行どおり参考情報とし、切り捨ては行わない
  （強制すると香り変換の 8.1% が失われる）。衝突規則は味わいサブカテゴリ単位の
  「明示指定タグ優先」のみ。明示タグは構造化形式 `{subcategory, term}` でも指定でき
  （従来の文字列形式も受理）、複数サブカテゴリに属する曖昧な文字列タグ
  （赤「力強い」等）は変換を抑制しない。
- **変換はドメイン層で一本化（D7）**: `validateRecordInput` 内で変換・マージ・未変換収集を
  行い、preview と record の同一経路を維持する。未変換一覧は preview のみに提示し、
  record_wine の応答形は変えない。
- **検索（D6）**: 品種・スタイル・評価下限・飲んだ場所は構造的 exact 絞り込みとして追加し
  （原則 IV）、観点別 namespace のテキストは表現タグのみのまま変えない。
  overall 結合テキストには別表記・スタイル・品種・場所・感想・メモを追加し、
  検索パラメータ `overall`（明示指定時のみクエリする独立の意味検索軸、
  `weights.overall` 対応）で実際に検索できる経路を用意する（FR-009）。
  検索結果アイテムには拡張項目を全て（感想・メモ・買った日含む）復元する。

## 技術コンテキスト

**言語/バージョン**: TypeScript（Node.js 24・ESM・`@tsconfig/strictest`）。既存スタックに準拠

**主要な依存**: 既存のみ（`zod` の入力スキーマ拡張、`@upstash/vector`）。新規依存なし。
香り辞書は `src/data/aroma-dictionary.json` としてタクソノミー JSON と同じ方式で
バンドルに取り込む

**ストレージ**: Upstash Vector。`overall` メタデータに拡張キーを追加（正本）。
観点別 namespace は不変。既存記録の移行なし

**テスト**: vitest（`vp test`）。変換表・辞書とタクソノミーの突合、入力検証、変換マージ、
メタデータ写像、検索絞り込み、後方互換をテスト先行で書く（quickstart.md）。
ゲートは `pnpm run check` / `pnpm test` / `pnpm run build`（Vite+）

**対象プラットフォーム**: リモート MCP サーバー（Vercel・Express + Streamable HTTP）

**プロジェクト種別**: 既存サーバーのスキーマ・ツール契約拡張
（`src/domain/`・`src/storage/`・`src/search/`・`src/server.ts` の入力スキーマ）

**性能目標**: 該当なし（構造判定は現行どおり候補プール/走査に対するアプリ側判定。
763 件規模のインポート後も同方式で足りる）

**制約**: ツール契約の後方互換（FR-012）／preview 無副作用・保存は承認後のみ（001 の境界）／
JSA 語彙制約の維持（FR-006）／既存記録の移行なし（FR-010）

**規模/範囲**: 実質単一ユーザー。既存記録 + 将来のインポート 763 件

## 憲章チェック

*GATE: Phase 0 の調査前に通過しなければならない。Phase 1 の設計後に再チェックする。*

| 原則 | 評価 | 根拠 |
|---|---|---|
| I. MCP 契約の明確さ | ✅ 準拠 | 入力フィールドの追加のみで既存フィールドの意味・必須性・副作用は不変（FR-012）。color 省略可は style 指定時のみで、従来入力は全て有効。未変換一覧は preview の出力追加として明示する |
| II. テスト駆動 | ✅ **LIVE・厳守** | 変換表・辞書突合、検証、変換マージ、検索絞り込み、後方互換を先行テストとして名指し（quickstart.md）。辞書 JSON の全タグがタクソノミー内にあることをテストで機械担保する |
| III. 厳格な型安全 | ✅ 準拠 | `WineStyle` / `GrapeVariety` 等を型定義し、外部入力は `validateRecordInput` / `validateSearchQuery` の境界で検証して内部型へ変換する。メタデータ読み取りは欠落・型不一致を防御的に扱う。`any` 不使用 |
| IV. 意味的近さと構造的近さの分離 | ✅ 準拠 | 品種・スタイル・評価・場所は構造的 exact 絞り込みとし、ベクトル距離で代替しない。観点別 namespace は表現タグのみで観点独立性を維持する。overall 意味検索は明示指定時のみの独立軸とし、構造判定は exact フィルタが正のまま順位付けにのみ使う |
| V. 縦切り・YAGNI | ✅ 準拠 | US1（記録）→ US2（検索）の縦切りで届ける。品種割合・価格等の投機的項目は入れない。辞書は実データ 75 語に限定し、汎用翻訳機構は作らない |
| VI. インフラのコード化（IaC） | 該当なし | インフラ変更なし（env・Vercel・IdP に触れない） |
| セキュリティ | ✅ 準拠 | 新規シークレットなし。拡張入力も既存と同じ境界検証を通す。感想・メモ等の自由文は本人の記録データであり、ログへ出さない現行方針を維持する |

**設計後の再評価**: Phase 1 後も不変。逸脱なし。

## プロジェクト構成

### ドキュメント (この機能)

```text
specs/006-record-columns/
├── spec.md              # 機能仕様（マージ済み）
├── plan.md              # このファイル
├── research.md          # Phase 0（D1〜D8: スタイル/color・変換表・辞書・selectCount・内部表現・検索・後方互換・写像境界）
├── data-model.md        # Phase 1（拡張フィールド・導出規則・メタデータ格納・検索パラメータ・posts 写像表）
├── quickstart.md        # Phase 1（自動テスト範囲と手動確認手順）
├── contracts/
│   └── conversion-tables.md   # Phase 1（段階変換の全セル表 + 香り辞書 75 語の正本）
└── tasks.md             # Phase 2（/speckit-tasks）
```

### ソースコード (リポジトリルート)

```text
src/
├── domain/
│   ├── wineRecord.ts        # 変更: WineStyle / GrapeVariety / 拡張フィールド追加
│   ├── recordInput.ts       # 変更: 拡張項目の検証、color 導出、変換・マージ・未変換収集
│   ├── stageConversion.ts   # 新規: 段階表現 → JSA 変換表と変換関数（contracts の符号化）
│   └── aromaDictionary.ts   # 新規: 香り辞書引きと変換関数
├── data/
│   └── aroma-dictionary.json  # 新規: 香り辞書 75 語（contracts の符号化。import でバンドルへ）
├── storage/
│   └── recordMapping.ts     # 変更: overall メタデータと結合テキストへの拡張項目追加
├── search/
│   ├── searchQuery.ts       # 変更: grapeVariety / style / minRating / drankPlace / overall / weights.overall の検証
│   ├── combineScores.ts     # 変更: overall 軸を含むスコア合成への一般化
│   └── searchWines.ts       # 変更: 構造判定の拡張、overall クエリ経路、結果アイテムへの拡張項目復元
├── tools/
│   └── previewRecord.ts     # 変更: 未変換一覧を結果に含める
└── server.ts                # 変更: record/preview/search の入力スキーマと説明文、preview テキスト整形

tests/unit/
├── stageConversion.test.ts  # 新規: 変換表全セルとタクソノミー突合
├── aromaDictionary.test.ts  # 新規: 辞書 75 語とタクソノミー突合、未変換判定
├── recordInput.test.ts      # 変更: 拡張検証・導出・変換マージ
├── recordMapping.test.ts    # 変更: メタデータ・結合テキスト
├── searchQuery.test.ts      # 変更: 新規構造条件の検証
└── searchWines 系テスト      # 変更: 絞り込みと後方互換（既存ファイル構成に合わせる）
```

**構造の決定**: 変換ロジックはドメイン層の新規モジュール 2 件に閉じ、
`validateRecordInput` から呼ぶ。ツール層・検索層の構造は現行のまま拡張する（原則 V）。

## 実装段階の見通し（tasks フェーズで詳細化）

1. **ドメイン基盤**: 型追加（WineStyle / GrapeVariety / 拡張フィールド）、
   変換表・辞書の符号化とタクソノミー突合テスト。
2. **記録フロー（US1 / US4）**: 入力検証・color 導出・変換マージ・未変換収集、
   メタデータ写像、preview 提示、入力スキーマ更新。後方互換テスト。
3. **検索（US2）**: 構造条件の検証・判定、overall 意味検索軸（候補統合・重み合成）、
   結果アイテム拡張（全拡張項目の復元）、入力スキーマ更新。
4. **仕上げ**: ドキュメント追随（README・ガイドに記録項目の説明があれば）、
   プレビュー環境での手動確認（quickstart.md。Upstash メタデータ実機確認を含む）。

US3（インポートの器）は写像表と変換規則の定義で満たされ、実施は #123。

## 複雑さの追跡

逸脱なし。憲章の全原則に準拠する（上記チェック参照）。
