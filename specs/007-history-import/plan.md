# 実装計画: vinica 履歴インポート

**ブランチ**: `007-history-import-plan` | **日付**: 2026-12-27 | **仕様**: [spec.md](./spec.md)

**入力**: `/specs/007-history-import/spec.md` の機能仕様

## 概要

vinica の試飲履歴 posts 763 件のうち、名前空 5 件を除き、ワイン以外の 2 件の扱いに
従った対象件数（既定 756 件、含める決定なら 758 件）を、spec 006 で用意した器へ
一括インポートする。写像と JSA 変換は 006 の正本をそのまま使い、ツール契約は変えない。

技術的アプローチ（調査で確定。詳細は [research.md](./research.md)）:

- **決定的 ID（D1）**: `wineId = "vinica-" + sha256(投稿日時 + ワイン名)` の先頭 32 hex。
  実測で自然キーが 763 件一意であり、再実行の重複判定が入力だけから決まる。
  接頭辞で通常利用の UUID と衝突せず、インポート分の特定・取り消しも可能。
- **計画と実行の分離（D3）**: 写像・除外判定・検証・変換までを純粋処理の
  「計画生成」に閉じ、dry-run は計画表示のみ、apply は同じ計画を保存するだけにする。
  検証経路を共有し、dry-run が本番結果をそのまま予告する。
- **冪等性と再開（D2）**: 書き込み前に overall を fetch し、既存 ID はスキップ
  （上書きしない）、観点の欠けだけ補完、新規分だけ保存する。
  途中失敗後の再実行で不足分だけ入る。
- **実行経路（D4）**: リポジトリ内スクリプト（`src/import/` + `scripts/import-vinica.ts`）。
  既存の検証・保存形を再利用し、認証情報は現行と同じ環境変数から読む。
  既定は dry-run で、書き込みは `--apply` の明示必須。
  MCP ツール経由は recordedAt と wineId を指定できないため採らない。
- **実機確認の組み込み（D5）**: `--probe` で品種付き先頭 1 件を保存し
  fetch / scan 両経路の復元を確認してから本番書き込みに入る（FR-011）。
  失敗時はその 1 件を削除して停止し、006 T028 の代替へ分岐する。
- **レポートと取り消し（D7）**: 実行ごとに JSON レポート（件数内訳・除外・エラー・
  未変換・推定色・保存 ID 一覧・入力ハッシュ）を書き出し、照合と取り消しの
  根拠にする。取り消しは `vinica-` 接頭辞の ID のみに限定し、4 namespace 全てから消す。
- **規模（D6）**: 最大約 3,000 ベクトルの upsert で、無料枠 10,000 updates/日の
  範囲に収まる。namespace ごとに 100 件単位のバッチで送る。

## 技術コンテキスト

**言語/バージョン**: TypeScript（Node.js 26・ESM・`@tsconfig/strictest`）。既存スタックに準拠

**主要な依存**: 既存のみ（`zod`、`@upstash/vector`、Node 標準の `node:crypto`）。
CSV パーサは最小実装を自前で持ち、新規依存は入れない（research D8）

**ストレージ**: Upstash Vector。overall 正本 + 観点別 namespace の現行構成のまま。
保存形・メタデータに変更なし。`VectorStore` にバッチ upsert / バッチ削除を追加する

**テスト**: vitest（`vp test`）。写像・除外・ID 導出・計画生成・CSV・実行
（フェイク VectorStore）・probe・取り消しをテスト先行で書く（quickstart.md）。
実データ posts.json はリポジトリに含めず、合成行と 006 の値域フィクスチャを使う。
ゲートは `pnpm run check` / `pnpm test` / `pnpm run build`（Vite+）

**対象プラットフォーム**: オーナーの実行環境で回す一度きりの CLI
（サーバー本体・Vercel デプロイには含めない）

**プロジェクト種別**: 既存サーバーへのインポート層追加
（`src/import/` 新規、`src/storage/vectorStore.ts` 拡張、`scripts/` 新規）

**性能目標**: 対象件数の書き込みが無料枠内で 1 回の実行で完了すること。
バッチ 100 件・順次送信で数分規模の見込み（research D6）

**制約**: ツール契約の変更なし（FR-012）／recordedAt はインポート層のみ（FR-004）／
既存記録の削除・上書きなし（FR-008）／認証情報をリポジトリ・ログ・レポートに出さない
（FR-010）／検証エラーありの計画は apply 拒否

**規模/範囲**: 入力 763 件、対象 756 件（2 件を含む決定なら 758 件）。
再インポートは同一入力に対してのみ冪等性を保証する

## 憲章チェック

*GATE: Phase 0 の調査前に通過しなければならない。Phase 1 の設計後に再チェックする。*

| 原則 | 評価 | 根拠 |
|---|---|---|
| I. MCP 契約の明確さ | ✅ 準拠 | ツール契約は変更しない（FR-012）。CLI の契約は contracts/import-cli.md に明示する。recordedAt と wineId の指定はインポート層に閉じ、クライアント契約へ漏らさない |
| II. テスト駆動 | ✅ **LIVE・厳守** | 写像・除外・ID 導出・計画・CSV・実行・probe・取り消しを先行テストとして名指し（quickstart.md）。計画生成の純粋化とフェイク VectorStore で書き込み系も自動テスト可能にする |
| III. 厳格な型安全 | ✅ 準拠 | 入力 CSV はヘッダ照合と写像の境界で検証し、記録入力は既存の `validateRecordInput` を通す。計画・レポートは型定義を持つ。`any` 不使用 |
| IV. 意味的近さと構造的近さの分離 | ✅ 準拠 | 保存形は現行のまま（overall 正本・観点別は表現タグのみ）。検索側に変更なし |
| V. 縦切り・YAGNI | ✅ 準拠 | 一度きりのインポートに必要な最小構成。Drive API 連携・汎用インポータ・画像取り込み（#7）は作らない。CSV パーサも必要最小限 |
| VI. インフラのコード化（IaC） | 該当なし | インフラ変更なし（env・Vercel・IdP に触れない。既存の環境変数を読み取るのみ） |
| セキュリティ | ✅ 準拠 | 認証情報は環境変数からのみ読み、欠落時はフィールド名のみ表示。レポートは個人データを含むためコミット禁止（`.gitignore`）。取り消しは接頭辞限定で通常利用記録を消せない |

**設計後の再評価**: Phase 1 後も不変。逸脱なし。

## プロジェクト構成

### ドキュメント (この機能)

```text
specs/007-history-import/
├── spec.md              # 機能仕様（マージ済み）
├── plan.md              # このファイル
├── research.md          # Phase 0（D1〜D9: ID 導出・冪等性・dry-run・実行経路・実機確認・規模・レポート・入力形式・未決事項）
├── data-model.md        # Phase 1（入力行・ID 導出・recordedAt 変換・判定表・計画・レポート）
├── quickstart.md        # Phase 1（自動テスト範囲と実機確認手順）
├── contracts/
│   └── import-cli.md    # Phase 1（CLI のコマンド・前提・振る舞い・終了コード）
└── tasks.md             # Phase 2（/speckit-tasks）
```

### ソースコード (リポジトリルート)

```text
src/
├── import/
│   ├── postsRow.ts      # 新規: posts 行の型・35 カラム写像・除外と推定色の判定表
│   ├── importPlan.ts    # 新規: 計画生成（ID 導出・recordedAt 変換・検証・未変換集計）。純粋処理
│   ├── csv.ts           # 新規: 最小 CSV パーサとヘッダ照合
│   ├── importRunner.ts  # 新規: probe / apply / rollback の実行とレポート生成
│   └── report.ts        # 新規: レポート型と書き出し
└── storage/
    └── vectorStore.ts   # 変更: バッチ upsert / バッチ削除を追加

scripts/
└── import-vinica.ts     # 新規: CLI 入口（引数解析と表示のみ。ロジックは src/import/）

tests/unit/
├── postsRow.test.ts     # 新規: 写像・除外・推定色
├── importPlan.test.ts   # 新規: ID 導出・recordedAt・件数不変条件・未変換集計
├── csv.test.ts          # 新規: CSV パーサ
└── importRunner.test.ts # 新規: フェイク VectorStore で保存・スキップ・補完・再開・probe・取り消し
```

あわせて `package.json` に `import:vinica` スクリプトを追加し、
`tsconfig.json` の include に `scripts` を加え、`.gitignore` に
レポートファイル（`import-report-*.json`）を追加する。

**構造の決定**: インポート層を `src/import/` に閉じ、既存のドメイン・ストレージを
再利用する。サーバー本体（`src/server.ts`）には触れない（原則 V）。

## 実装段階の見通し（tasks フェーズで詳細化）

1. **計画生成の基盤**: CSV パーサ、写像と判定表、ID 導出と recordedAt 変換、
   計画生成（dry-run の中核）。テスト先行。
2. **実行系**: `VectorStore` のバッチ拡張、apply（スキップ・補完・リトライ）、
   probe、rollback、レポート。フェイク VectorStore でテスト先行。
3. **CLI と仕上げ**: `scripts/import-vinica.ts`、package.json / tsconfig /
   .gitignore の追随、ドキュメント（README・ガイドに運用手順があれば）。
4. **実機実行**: dry-run → probe → apply → 検索取得 → 再実行確認（quickstart.md）。
   実行環境はオーナー判断（research D4）。結果を #123 に記録する。

## 複雑さの追跡

逸脱なし。憲章の全原則に準拠する（上記チェック参照）。

## 未決事項（plan でも残すもの）

- ワイン以外の 2 件を含めるか否かと、含める場合の color（spec 未決事項）。
  既定は含めない（対象 756 件）で、判定表と `--include-non-wine` で
  どちらにも転べる形にした（research D9）。
- ラベル画像（#7）は対象外。決定的 ID により後付けを妨げない。
- 実行環境の具体（research D4）。推奨はオーナーの手元実行。
  スクリプトと手順はどちらの環境でも同一。
