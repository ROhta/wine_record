---
description: "タスクリスト: vinica 履歴インポート"
---

# タスク: vinica 履歴インポート

**入力**: `/specs/007-history-import/` の設計ドキュメント
**前提**: plan.md・spec.md（必須）、research.md（D1〜D9）・data-model.md・contracts/import-cli.md・quickstart.md（plan は PR #214 でマージ済み）

**オーナー決定の反映**: ワイン以外の 2 件（「ワイン以外の飲料」「alcohol free drink (not wine)」）は
インポート対象に含めないことが 2026-12-27 に確定した（#123 に記録済み）。spec の未決事項だったこの点は
解消済みとして扱い、対象は **756 件**（763 件 − 名前空 5 件 − ワイン以外 2 件）、除外は **7 件**で固定する。
plan / contracts にある `--include-non-wine` の切替は不要になったため実装せず、該当記述の整理は
Phase 4 のドキュメント追随（T024）で行う。

**テスト**: 憲章 原則 II（LIVE）により、コード変更は **TDD でテストを先に書く**。各 Phase では「★先行」タスクを
実装タスクより前に置き、**まず失敗を確認**してから実装する。検証オラクルは data-model.md（ID 導出・
recordedAt 変換・除外と推定色の判定表・計画とレポートの形）と contracts/import-cli.md（CLI の振る舞い・
終了コード）。自動テストの範囲は quickstart.md の 1〜7 に対応させる。実データ posts.json はリポジトリに
含めず、合成行と spec 006 の値域フィクスチャ（`tests/fixtures/vinicaValueDomain.ts`）を使う
（006 Phase 4 のフィクスチャ方式を踏襲）。実機確認は Phase 5 で行う。

**フェーズ構成**: plan.md「実装段階の見通し」に対応させる。Phase 1（計画生成の基盤: CSV・写像と判定表・
ID 導出と recordedAt 変換・計画生成）→ Phase 2（実行系: apply と冪等性・レポート）→
Phase 3（probe と取り消し）→ Phase 4（CLI と仕上げ）→ Phase 5（実機実行と照合）。
各 Phase は独立にマージ可能で、Phase 1 完了時点で「dry-run の中核（計画生成）が純粋処理として存在する」
状態、Phase 4 完了時点で「CLI から dry-run / probe / apply / rollback を実行できる」状態になる。
ツール契約は全 Phase を通じて変更しない（FR-012）。サーバー本体（`src/server.ts`）には触れない。

**境界（本タスクリストの対象外）**:

- **実インポートの実行（本番書き込み）は実装 PR の範囲外**。実行環境はオーナーの手元実行が推奨
  （research D4）であり、Phase 5 はその手順と照合・記録を定めるもので、実装側が本番へ書き込むことはしない。
- ラベル画像の取り込みは #7。`imageUrl` は null のままとし、決定的 ID で後付けを妨げない（research D9）。
- spec 006 T028（`grapeVarieties` の JSON 文字列化代替）は、Phase 3 の probe が実機で失敗した場合のみ
  実施する条件付き分岐（T018）。probe 成功時は実施しない。
- マスタデータの DB 化（#198）と認可移行（005）とは切り離す。インポート先は現行の Upstash Vector のまま。
- posts 側の更新に対する再インポートは範囲外。冪等性は同一入力に対してのみ保証する（spec 前提）。

## フォーマット: `[ID] [P?] [Story] 説明`

- **[P]**: 並列実行可能（異なるファイル・依存なし）
- **[Story]**: US1/US2/US3/US4（基盤・仕上げはラベルなし）
- **（条件付き）**: 前段の判定結果によってのみ実施するタスク

---

## Phase 1: 計画生成の基盤（CSV・写像と判定表・ID 導出・計画生成）

**ゴール**: 入力 CSV の全行について写像・除外判定・ID 導出・検証・JSA 変換・未変換収集までを行う
純粋処理の「計画生成」を、書き込み経路に触れずに用意する（US2 dry-run の中核、research D3）。
単体でマージ可能（既存挙動不変が受け入れ条件）。

**独立したテスト**: 代表行が写像表と判定表どおりに対象 / 除外 / 推定色へ振り分けられ、計画の件数不変条件
（入力 = 対象 + 除外 + エラー）が成り立ち、計画生成が書き込みを一切行わないこと（quickstart 1〜4）。

### テスト（★先行）

- [x] T001 [P] [US2] `tests/unit/csv.test.ts` を新規作成する（quickstart 4）: 引用符内のカンマ・改行・二重引用符のエスケープ、末尾改行の有無、空行の扱い、ヘッダ行が写像表の 35 カラムと一致しない場合の検出（不足・余分・順序違い）★先行・失敗を確認
- [x] T002 [P] [US1] [US2] `tests/unit/postsRow.test.ts` を新規作成する（quickstart 1）: 代表行（全項目あり・プレースホルダ含む）が 006 写像表どおりに写像されること、名前空の行が理由「ワイン名が空」で除外されること、ワイン以外の 2 件が除外されること（対象 756 件・除外 7 件の確定判定）、スタイル「不明」のワイン 6 件が判定表の推定色で対象化され style が null になること、スタイル「不明」で判定表に無い名前が検証エラーになること ★先行・失敗を確認
- [x] T003 [P] [US1] [US2] [US3] `tests/unit/importPlan.test.ts` を新規作成する（quickstart 2・3）: ID 導出（同じ行から常に同じ `vinica-` + 32 hex が導かれること、投稿日時またはワイン名が違えば ID が変わること、同一自然キーの重複行が計画の検証エラーになること）、recordedAt 変換（`2021/04/17 8:52` JST → `2021-04-16T23:52:00.000Z`、形式不正・実在しない日時が検証エラーになること）、計画生成（件数不変条件 `inputCount = targets + excluded + errors`、未変換の集計（香りの未変換語の延べ・語別件数、果実味の未変換件数）、推定色一覧、検証エラー行の項目エラー一覧、計画生成が VectorStore 等への書き込みを一切行わないこと）★先行・失敗を確認

### 実装

- [x] T004 [P] `src/import/csv.ts` を新規作成する: 引用符・カンマ・改行を含むフィールドに対応する最小 CSV パーサと、ヘッダが写像表の 35 カラムと一致することの照合（research D8。新規依存は入れない）
- [x] T005 `src/import/postsRow.ts` を新規作成する: posts 行の型（35 カラム名をキーとする文字列レコード）、006 写像表に基づく写像、除外と推定色の判定表（data-model.md。ワイン以外の 2 件は除外で確定、推定色 6 件は名前キー、判定表に無いスタイル「不明」は検証エラー）
- [x] T006 `src/import/importPlan.ts` を新規作成する: 計画生成の純粋処理（ID 導出 `vinica-` + sha256(投稿日時 + ワイン名) 先頭 32 hex、recordedAt の JST → UTC ISO 8601 変換、既存の `validateRecordInput` による検証・JSA 変換・未変換収集、対象・除外・エラー・未変換集計・推定色一覧を含む `ImportPlan` の生成、ID 重複の検出）。書き込みも認証情報も要らない形にする（research D3）
- [x] T007 全ゲート（`pnpm run check && pnpm test && pnpm run build`）が緑であることを確認する。T001〜T003 が緑になり、既存テストに回帰がないこと

**チェックポイント**: Phase 1 完了 = dry-run の中核である計画生成が決定的・テスト可能な純粋処理として存在し、既存挙動は不変

---

## Phase 2: 実行系（apply と冪等性・レポート）

**ゴール**: 計画を保存する実行系を用意する。既存 ID はスキップし（上書きしない）、観点の欠けだけ補完し、
新規分だけをバッチ保存する（US1 / US3 / US4 の既存記録保護、research D2・D6・D7）。

**独立したテスト**: フェイク VectorStore で、新規保存・既存 ID のスキップ・観点欠けの補完・
途中失敗後の再実行で不足分だけ入ること・検証エラーありの計画を apply が拒否することが検証できること
（quickstart 5、SC-003）。

**依存**: Phase 1 完了後に開始する。

### テスト（★先行）

- [x] T008 [US1] [US3] [US4] `tests/unit/importRunner.test.ts` を新規作成する（quickstart 5）: フェイク VectorStore（`tests/fixtures/vectorStore.ts` の拡張または同等のフェイク）で、新規保存が overall → 観点別の順で現行保存形どおりに行われること（表現が空の観点はスキップ）、既存 ID がスキップされ上書きされないこと、overall のみ存在し観点が欠ける記録は欠けた観点だけ補完されること、途中失敗後の再実行で不足分だけが保存され合計が対象件数になること、同じ入力の再実行で新規保存 0 件になること、検証エラーが 1 件でもある計画を apply が拒否し書き込まないこと、namespace ごとに 100 件単位でバッチ分割されること、429 / 5xx がバックオフ付きでリトライされ恒常的失敗では即時停止してそこまでのレポートが書き出されること、レポートの内訳（新規保存 / スキップ / 観点補完 / 除外 / エラー）と保存 ID 一覧が正しいこと ★先行・失敗を確認

### 実装

- [x] T009 `src/storage/vectorStore.ts` にバッチ upsert とバッチ削除を追加する（Phase 3 の取り消しでも使う）。既存の単件 upsert / fetch / query / scan のセマンティクスは変えない
- [x] T010 `src/import/report.ts` を新規作成する: レポート型（data-model.md の `ImportReport`。mode / executedAt / inputSha256 / counts / savedIds / skippedIds / excluded / errors / unconvertedSummary / unconvertedByRecord / inferredColors）と JSON 書き出し。認証情報をレポートに含めない（FR-010）
- [x] T011 [US1] [US3] [US4] `src/import/importRunner.ts` に apply 実行を実装する: 書き込み前の overall fetch による既存判定、既存 ID のスキップ、観点欠けの補完、新規分の namespace ごと 100 件単位バッチ upsert、429 / 5xx の指数バックオフ、恒常的失敗での即時停止とレポート書き出し、検証エラーありの計画の拒否。保存形は既存の `recordMapping` を再利用し、メタデータにインポート由来のキーを追加しない（由来判別は `vinica-` 接頭辞）
- [x] T012 全ゲート（`pnpm run check && pnpm test && pnpm run build`）が緑であることを確認する。既存テストに回帰がないこと（quickstart 7）

**チェックポイント**: Phase 2 完了 = 計画を冪等に保存でき、再実行・再開・既存記録保護がフェイクで検証済み

---

## Phase 3: probe と取り消し（実機確認の組み込み・US4）

**ゴール**: 本番書き込み前の実機確認（FR-011）と、インポート分だけの取り消し（US4）を用意する
（research D5・D7）。

**独立したテスト**: フェイク VectorStore で、probe 成功時に 1 件が残り apply でスキップされること、
probe 失敗時にその ID が全 namespace から消えること、rollback が `vinica-` 接頭辞の ID だけを
4 namespace 全てから削除し UUID の記録に触れないこと（quickstart 6、SC-004）。

**依存**: Phase 2 完了後に開始する（実行系とレポートが前提）。

### テスト（★先行）

- [x] T013 [US4] `tests/unit/importRunner.test.ts` に probe と rollback のケースを追加する（quickstart 6）: probe が品種を持つ先頭 1 件を保存し fetch / scan 両経路で `grapeVarieties` がオブジェクト配列のまま復元されることを確認すること、成功した 1 件が残り後続 apply でスキップされること、復元が一致しない場合にその ID が 4 namespace 全てから削除され失敗として報告されること、rollback がレポートの `savedIds` のうち `vinica-` 接頭辞の ID だけを 4 namespace 全てから削除し、接頭辞を持たない ID は警告して対象から外すこと（UUID の既存記録に触れないこと）、削除前に件数が提示されレポートが書き出されること ★先行・失敗を確認

### 実装

- [x] T014 [US4] `src/import/importRunner.ts` に probe 実行を実装する: 対象行のうち品種を持つ先頭 1 件の保存、結果整合性の遅延に備えたリトライ付きの fetch / scan 両経路の復元確認、成功時はその 1 件を残してレポート書き出し、失敗時はその ID を全 namespace から削除して停止（FR-011、research D5）
- [x] T015 [US4] `src/import/importRunner.ts` に rollback 実行を実装する: レポートの `savedIds` から `vinica-` 接頭辞の ID のみを 4 namespace 全てからバッチ削除する（T009 のバッチ削除を使う）。接頭辞を持たない ID は警告して除外する。レポートを失った場合の接頭辞走査による ID 再構成は手順として quickstart / ドキュメントに残す範囲とし、コード化はしない（原則 V）
- [x] T016 全ゲート（`pnpm run check && pnpm test && pnpm run build`）が緑であることを確認する

**チェックポイント**: Phase 3 完了 = 実機確認と取り消しの実行系がフェイクで検証済み。残るは CLI からの到達可能性

---

## Phase 4: CLI と仕上げ

**ゴール**: `pnpm run import:vinica` から dry-run（既定）/ `--probe` / `--apply` / `--rollback` を
実行できるようにし、contracts/import-cli.md の契約（前提条件・振る舞い・終了コード・セキュリティ）を満たす
（US2 の入口）。

**独立したテスト**: 認証情報なしで dry-run が実行でき対象 756 件・除外 7 件・検証エラー・未変換集計・
推定色 6 件が表示され書き込みが行われないこと、認証情報欠落時にフィールド名のみを示してエラー終了すること、
ヘッダ不一致で書き込まずにエラー終了すること。

**依存**: Phase 1〜3 完了後に開始する（dry-run 表示は Phase 1、probe / apply / rollback は Phase 2・3 が前提）。

### テスト（★先行）

- [ ] T017 [US2] CLI の引数解析と表示のテストを追加する（`tests/unit/importCli.test.ts` 等、入口の薄さを保てる単位で）: 既定が dry-run であること、`--probe` / `--apply` / `--rollback <レポート>` / `--report <path>` の解析、未知オプションと入力ファイル欠落のエラー、dry-run 表示に対象件数・除外行と理由・検証エラー・未変換集計・推定色一覧が含まれること、終了コード（成功 0、検証エラー・入力形式不正・認証情報欠落・probe 失敗・書き込み失敗は 1）が contracts どおりであること ★先行・失敗を確認

### 実装

- [ ] T018 `scripts/import-vinica.ts` を新規作成する: 引数解析と表示のみの薄い CLI（ロジックは `src/import/`）。既定 dry-run（書き込みなし、レポートは `--report` 指定時のみ計画を書き出す。認証情報がある場合は既存 ID と照合しスキップ見込み件数を追加表示）、`--probe` / `--apply` / `--rollback` は環境変数 `UPSTASH_VECTOR_REST_URL` / `UPSTASH_VECTOR_REST_TOKEN` を `loadConfig` 経由で読み、欠落時はフィールド名のみ示してエラー終了する（値は出力しない、FR-010）。入力 CSV の sha256 をレポートに記録する（research D8）
- [ ] T019 [P] `package.json` に `import:vinica` スクリプトを追加し、`tsconfig.json` の include に `scripts` を加え、`.gitignore` にレポートファイル（`import-report-*.json`）を追加する。サーバーのビルド成果物（`vp build`）に CLI が混入しないことを確認する
- [ ] T020 全ゲート（`pnpm run check && pnpm test && pnpm run build`）が緑であることを確認する。既存テスト全件緑とツール契約不変（quickstart 7）を含む

**チェックポイント**: Phase 4 完了 = CLI から全モードを実行でき、dry-run が本番結果を予告する。実機実行の準備が整う

---

## Phase 5: 実機実行と照合（オーナー実行）

**ゴール**: quickstart.md の実機確認手順どおりに dry-run → probe → apply → 検索取得 → 再実行確認を行い、
SC-001〜SC-005 を照合して結果を #123 に記録する。

**境界**: 本番書き込みはオーナーの手元実行が推奨（research D4）であり、実装 PR の範囲外。
本 Phase のタスクは手順の実施と記録であり、認証情報をリポジトリ・ログ・レポートに出さない（FR-010）。
レポートファイルはコミットしない。

**依存**: Phase 4 完了後。入力は posts スプレッドシートの CSV エクスポート（取得時点は入力ハッシュで固定）。

- [ ] T021 dry-run を実機で実行し、対象 756 件・除外 7 件（理由付き）・検証エラー 0 件・未変換集計（香りの未変換語、果実味の未変換）・推定色 6 件を確認する（SC-001）。検証エラーがあればデータまたは写像を直して再実行し、エラー 0 件になるまで apply に進まない
- [ ] T022 probe を実機で実行し、`grapeVarieties` の保存と fetch / scan 両経路での復元が成功することを確認する（SC-005、FR-011）。spec 006 の残件 T027 はこの確認をもって解消する
- [ ] T023 （条件付き）probe が失敗した場合のみ、spec 006 T028 の代替（`grapeVarieties` の JSON 文字列化）を実施する: `src/storage/recordMapping.ts` で JSON 文字列化して格納し、`src/search/searchWines.ts` の読み取り側でパースする（契約・型は変えない）。関連テストを代替方式に合わせて更新し、全ゲート緑と probe 再実行の成功を確認してから T024 へ進む。probe 成功時は実施しない
- [ ] T024 apply を実機で実行し、レポートの内訳で「入力 763 件 = 新規保存 + 除外 7 件 + エラー 0」（probe 分の 1 件はスキップとして数えられる）を確認する（SC-002 の件数面、FR-009）。途中失敗した場合は再実行して不足分だけが入ることを確認する
- [ ] T025 検索取得を確認する: エージェント経由で品種・評価下限・飲んだ場所の絞り込み検索と観点別意味検索を行い、履歴記録が返ること、代表記録の拡張項目と変換タグが写像どおりであること、インポート前からある既存記録も引き続き返ることを確認する（SC-002 / SC-004）
- [ ] T026 同じ入力で apply を再実行し、新規保存 0 件・スキップ = 対象 756 件になることを確認する（SC-003）。取り消し（rollback）は必要な場合のみ実行し、通常は実行しない（手順は quickstart.md 6）
- [ ] T027 ドキュメントと記録を追随させる: spec.md / plan.md / research.md / data-model.md / contracts/import-cli.md / quickstart.md のうち、ワイン以外の 2 件の未決・`--include-non-wine`・対象件数の両論併記に触れる記述を、対象 756 件・除外 7 件の確定形へ整理する。実行結果（件数内訳・照合結果・未変換集計・推定色）を #123 に記録し、SC-001〜SC-005 の最終照合結果を添える。README / ガイドに運用手順があれば追随させる

**完了の定義**（quickstart と一致）: Phase 1〜4 がすべて完了し、自動ゲートが緑であること、
Phase 5 の実機確認（dry-run / probe / apply / 検索取得 / 再実行）を通過すること、
成功基準 SC-001〜SC-005 を満たすこと。

---

## 要件カバレッジ

| 要件 | 対応タスク |
|---|---|
| FR-001 対象 756 件・除外理由の記録 | T002、T003、T005、T006、T021 |
| FR-002 写像は 006 写像表が正本 | T002、T005 |
| FR-003 推定色 6 件・ワイン以外 2 件の除外確定 | T002、T005、T021、T027 |
| FR-004 recordedAt は投稿日時・ツール契約に開かない | T003、T006 |
| FR-005 JSA 変換と未変換の記録 | T003、T006、T010、T021 |
| FR-006 dry-run（書き込みなし・事前確認必須） | T001〜T007、T017、T018、T021 |
| FR-007 冪等性・再開 | T003（ID 導出）、T008、T011、T024、T026 |
| FR-008 既存記録の保護・取り消し | T008、T011、T013、T015、T025 |
| FR-009 件数照合と検索取得 | T010、T021、T024、T025 |
| FR-010 認証情報の扱い・実行環境 | T017、T018、Phase 5 境界 |
| FR-011 grapeVarieties 実機確認（probe） | T013、T014、T022、T023（条件付き） |
| FR-012 ツール契約の変更なし | T011、T012、T020 |
| SC-001〜SC-005 | T021、T022、T024、T025、T026、T027（最終照合） |

## 依存関係と実行順序

- **Phase 1（計画生成）** → **Phase 2（apply・冪等性）** → **Phase 3（probe・取り消し）** →
  **Phase 4（CLI）** → **Phase 5（実機実行）**。Phase 2 と 3 は実行系（`importRunner.ts`）を
  共有するため逐次。Phase 4 の dry-run 表示だけなら Phase 1 完了後でも着手できるが、
  CLI の契約全体を一度に満たすため Phase 3 完了後にまとめる。
- **Phase 1**: テスト（T001〜T003 ★先行、[P] で並行可）→ 実装（T004 は [P] で並行可。
  T005 の写像・判定表が T006 の計画生成の前提）→ ゲート（T007）。
- **Phase 2**: テスト（T008 ★先行）→ 実装（T009 バッチ拡張と T010 レポートは T011 の前提。
  T009・T010 は別ファイルで並行可）→ ゲート（T012）。
- **Phase 3**: テスト（T013 ★先行）→ 実装（T014 probe、T015 rollback。同一ファイルのため逐次）→
  ゲート（T016）。
- **Phase 4**: テスト（T017 ★先行）→ 実装（T018 CLI、T019 設定追随は [P] で並行可）→ ゲート（T020）。
- **Phase 5**: T021 → T022 →（失敗時のみ T023）→ T024 → T025 → T026 → T027。
  実機実行はオーナー環境で行い、順序を入れ替えない（dry-run と probe を経ずに apply しない）。
- **ユーザーストーリーの対応**: US2 は Phase 1（計画生成）と Phase 4（CLI 入口）、
  US1 は Phase 2（保存）と Phase 5（実機の件数・検索確認）、US3 は Phase 2（冪等性）と
  Phase 5（再実行確認）、US4 は Phase 2（既存保護）と Phase 3（取り消し）。

### 並列化の機会

- T001 / T002 / T003（別テストファイル）は [P]。
- T004（csv.ts）は T005（postsRow.ts）と別ファイルで並行可。
- T009（vectorStore.ts）と T010（report.ts）は別ファイルで並行可。
- T019（package.json / tsconfig / .gitignore）は T018（CLI）と並行可。
- 同一ファイルを触るタスク（`src/import/importRunner.ts` の T011・T014・T015、
  `tests/unit/importRunner.test.ts` の T008・T013）は逐次。

## 実装戦略

### PR 分割の見通し

Phase ごとに独立にマージ可能な PR とする。

1. **PR 1（Phase 1: T001〜T007）**: CSV・写像と判定表・計画生成。書き込み経路なし、既存挙動不変。
2. **PR 2（Phase 2: T008〜T012）**: バッチ拡張・レポート・apply 実行系。ここまでで冪等な保存が
   フェイクで検証済みになる。
3. **PR 3（Phase 3: T013〜T016）**: probe と rollback。
4. **PR 4（Phase 4: T017〜T020）**: CLI と設定追随。ここまでで実機実行の準備が整う。
5. **Phase 5（T021〜T027）**: 実機実行と照合・記録。コード変更は条件付きの T023（006 T028 代替）と
   T027 のドキュメント整理のみで、必要になった場合に別 PR とする。

### TDD 規律（原則 II）

- 各 Phase の「★先行」テストを**まず書いて失敗させ**、それから実装で緑にする。
- 写像・判定表・ID 導出・recordedAt 変換の正しさは data-model.md との突合テスト
  （T002・T003）で機械担保し、実装側の表を写し間違えたらテストが落ちる形にする。
- 書き込み系（apply / probe / rollback）はフェイク VectorStore で自動テストし、
  実機確認は Phase 5 の手順に限定する。実データ posts.json はリポジトリに含めない。

## メモ

- 対象 756 件・除外 7 件はオーナー決定で確定済み。plan / contracts に残る両論併記と
  `--include-non-wine` の記述は T027 で確定形へ整理する（実装は確定形のみ）。
- 記録 ID の自然キー（投稿日時 + ワイン名）は実測で 763 件一意（research D1）。
  posts 側で投稿日時やワイン名を修正して再インポートすると別 ID になるため、
  冪等性は同一入力に対してのみ保証する。
- レポートはワイン名等の個人データを含むためコミットしない（`.gitignore` は T019）。
- 各タスク / 論理的なまとまりごとにコミットする。Phase をまたぐ変更を 1 コミットに混ぜない。
