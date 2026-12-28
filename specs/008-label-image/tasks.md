---
description: "タスクリスト: ラベル画像の永続保存"
---

# タスク: ラベル画像の永続保存

**入力**: `/specs/008-label-image/` の設計ドキュメント
**前提**: plan.md・spec.md（必須）、research.md（D1〜D9）・data-model.md・contracts/mcp-tools.md・
contracts/image-storage.md・quickstart.md（spec は PR #231、plan は PR #232 でマージ済み、イシュー #7）

**設計判断の反映**: plan の決定をそのままタスク化し、再決定はしない。署名 URL は
`issueSignedToken` + `presignUrl`（単一 pathname・put のみ・5 分・5 MiB・許可 contentType は
署名に含め Blob 側で強制、research D1）、base64 は `imageBase64` 任意入力（デコード後 1 MiB、
マジックバイト判定、D2/D3）、pathname は `labels/<sha256 hex>.<ext>`（D5）、配信は
`GET /images/<sha256>.<ext>` と `get_label_image` ツール（返却上限 2 MiB、D6）、
`R2_PUBLIC_BASE_URL` 廃止と許可ベースの audience オリジン導出（D6）、孤立 blob の自動掃除なし（D7）、
既存記録への後付け・差し替えは対象外（D8）、Blob ストアとプロジェクト接続は Terraform 宣言管理
（OIDC、Production のみ、D9）。

**テスト**: 憲章 原則 II（LIVE）により、コード変更は **TDD でテストを先に書く**。各 Phase では
「★先行」タスクを実装タスクより前に置き、**まず失敗を確認**してから実装する。検証オラクルは
data-model.md（検証規則・pathname・状態遷移）と contracts/mcp-tools.md（ツール入出力・エラー・
後方互換）。Blob SDK は `ImageStore` インターフェースの背後に置き、フェイクで置換して実ストアなしで
自動テストする。自動テストの範囲は quickstart.md 1〜8 に対応させる。実機確認は Phase 5 で行う。

**フェーズ構成**: plan.md「実装段階の見通し」に対応させる。Phase 1（基盤: 画像入力検証・
ImageStore・config）→ Phase 2（署名 URL 経路: `get_upload_url`）→ Phase 3（base64 経路:
`record_wine` / `preview_record` 拡張と欠落通知）→ Phase 4（配信: `GET /images` ルートと
`get_label_image`）→ Phase 5（インフラと実機確認・ドキュメント）。
各 Phase は独立にマージ可能で、Phase 1 完了時点で「検証とストレージ抽象が存在し既存挙動不変」、
Phase 4 完了時点で「Preview / ローカル（画像機能無効）でも全ツールが契約どおり動き、Production
接続だけが残る」状態になる。

**境界（本タスクリストの対象外）**:

- **Terraform apply と本番ストア作成は実装 PR の範囲外**。Phase 5 はその手順と照合・記録を定める
  もので、apply はオーナー確認を経てから実行する（plan.md「段階 5 の apply はオーナー確認を経る」）。
- vinica 履歴画像の後付けインポートと既存記録への画像の後付け・差し替えは将来仕様（FR-010、D8）。
  pathname と `imageUrl` は wineId に依存しない形を維持し、接続を妨げない。
- ウィジェット（Duet 等）からのファイル選択アップロードは将来拡張（FR-010）。署名 URL 発行と
  配信の分離を保つ。
- サーバー側の圧縮・縮小（D4）、孤立 blob の自動掃除（D7）、記録・画像の削除は実装しない。
- 複数アカウント対応（#122）の所有者分離は対象外。署名 URL 経路で申告ハッシュと実バイト列が
  一致しない場合の扱いは単一ユーザー前提で許容し、#122 で再検討する（D5）。
- マスタ DB 化（#198）とは切り離す。

**イシュー #7 の旧タスク一覧との対応**:

| #7 旧タスク | 本タスクリストでの対応 |
|---|---|
| T032 get_upload_url 契約テスト | T008（Phase 2 ★先行） |
| T033 画像永続化の結合テスト | T012（Phase 3 ★先行）+ Phase 5 実機確認 T024〜T026 |
| T034 オブジェクトストレージ・ラッパ（R2 既定） | T005（Vercel Blob private に変更済み、research D1/D9） |
| T035 get_upload_url ツール | T009 |
| T036 record_wine の imageUrl 検証強化 | T006（許可ベース導出）+ T012 / T014（同時指定拒否・検証順序）。検証自体は実装済みで、許可ベースの付け替えが残作業 |
| T037 確認ウィジェットにファイル選択→直接アップロード | 対象外（FR-010、将来拡張） |
| T038 画像保存失敗時のフォールバック | T012 / T014（US4、FR-006） |
| T039 get_upload_url をサーバー登録 | T010（`get_label_image` 登録は T020） |

## フォーマット: `[ID] [P?] [Story] 説明`

- **[P]**: 並列実行可能（異なるファイル・依存なし）
- **[Story]**: US1/US2/US3/US4/US5（基盤・仕上げはラベルなし）
- **（条件付き）**: 前段の判定結果によってのみ実施するタスク

---

## Phase 1: 基盤（画像入力検証・ImageStore・config）

**ゴール**: 画像の形式判定・上限検証・sha256 / pathname 導出という純粋処理と、Blob SDK を
閉じ込める `ImageStore` インターフェース + フェイク、config の付け替えを用意する
（research D3/D5/D6/D9）。単体でマージ可能（既存挙動不変が受け入れ条件。ただし
`R2_PUBLIC_BASE_URL` の廃止により、許可ベースは audience オリジン導出に切り替わる）。

**独立したテスト**: JPEG / PNG / WebP のマジックバイト判定と非画像・切り詰めの拒否、不正 base64 と
1 MiB 超過の拒否、同一バイト列 → 同一 pathname、`IMAGE_BASE_URL` 上書きと audience 導出、
どちらも無い環境で `imageUrl` を受理しないこと、Blob 有効判定（quickstart 1・7）。

### テスト（★先行）

- [x] T001 [P] [US2] `tests/unit/imageInput.test.ts` を新規作成する（quickstart 1）: JPEG / PNG / WebP のマジックバイト判定、非画像・切り詰めデータ・SVG / HEIC 相当バイト列の拒否、不正 base64 の拒否、デコード後 1 MiB 超過の拒否（上限と圧縮案内を含むエラー）、sha256 と pathname 導出（同一バイト列 → 同一 `labels/<sha256>.<ext>`、形式ごとの拡張子）、`get_upload_url` 入力検証（contentType 3 形式以外・sha256 64 桁小文字 hex 以外・sizeBytes 1 未満 / 5 MiB 超過の拒否）、`imageUrl` から pathname への逆変換（形が合わないものは対象外）★先行・失敗を確認
- [x] T002 [P] [US5] config のテストを追加する（quickstart 7、既存の config テストがあればそこへ、無ければ新規）: `IMAGE_BASE_URL` 上書きが優先されること、無ければ `OAUTH_AUDIENCE` オリジン + `/images` が許可ベースになること、どちらも無い環境では許可ベースが空でどの `imageUrl` も受理しないこと、`BLOB_STORE_ID` または `BLOB_READ_WRITE_TOKEN` の有無で `blobEnabled` が決まること、`R2_PUBLIC_BASE_URL` を読まないこと ★先行・失敗を確認

### 実装

- [x] T003 [P] `src/domain/imageInput.ts` を新規作成する: 許可形式（JPEG / PNG / WebP）と拡張子・contentType の対応表、マジックバイト判定、base64 検証（接頭辞なし・不正拒否・デコード後 1 MiB 上限）、sha256 計算と pathname 導出、`get_upload_url` 入力検証、`imageUrl` → pathname 逆変換。上限値（署名 URL 5 MiB / base64 1 MiB / 返却 2 MiB）は定数として一箇所に置く（data-model.md、research D3/D4/D5）
- [x] T004 [P] `tests/fixtures/imageStore.ts` にフェイク `ImageStore` を用意する: head / put / get / presign の振る舞いをメモリ上で再現し、存在確認・保存・取得・署名条件の記録と、障害の模擬（put / presign の失敗注入）ができる形にする。Phase 2〜4 の契約・結合テストはこのフェイクを使う
- [x] T005 `src/storage/imageStore.ts` を新規作成する: `ImageStore` インターフェース（head / put / get（ストリーム）/ presign）と `@vercel/blob` 実装（`issueSignedToken` + `presignUrl` で単一 pathname・put のみ・5 分・`maximumSizeInBytes` 5 MiB・`allowedContentTypes` 申告 1 形式・`allowOverwrite: false`、`get(pathname, {access: 'private'})`）。SDK 応答は戻り型で受け、`any` を使わない。認証情報は環境変数経由のみで、ログ・応答に出さない（FR-008）。`@vercel/blob` を devDependencies から dependencies へ移動する（D9）
- [x] T006 `src/config.ts` を変更する: `R2_PUBLIC_BASE_URL` を廃止し、`imageBaseUrl`（`IMAGE_BASE_URL` 上書き → audience オリジン + `/images` → 空文字）と `blobEnabled`（`BLOB_STORE_ID` / `BLOB_READ_WRITE_TOKEN` の有無）を追加する（data-model.md「設定（Config）への追加」、D6/D9）。`.env.example` の該当記述も追随させる
- [x] T007 全ゲート（`pnpm run check && pnpm test && pnpm run build`）が緑であることを確認する。T001・T002 が緑になり、既存テストに回帰がないこと（quickstart 8）

**チェックポイント**: Phase 1 完了 = 画像検証の純粋処理とストレージ抽象が決定的・テスト可能な形で存在し、既存ツール契約は不変

---

## Phase 2: 署名 URL 経路（get_upload_url・US1）

**ゴール**: 認証済みクライアントへ短命・単一用途の署名 URL を発行する `get_upload_url` を追加する
（US1、FR-001/FR-002、research D1/D5）。サーバーは画像バイトを中継しない。

**独立したテスト**: フェイク `ImageStore` で、正常発行時に期限・上限・形式が署名条件に渡ること、
既存 pathname では `alreadyUploaded: true` で URL を発行しないこと、不正入力の拒否、ストア未設定時の
エラー（quickstart 2）。

**依存**: Phase 1 完了後に開始する（検証と `ImageStore` が前提）。

### テスト（★先行）

- [x] T008 [US1] `tests/contract/getUploadUrl.test.ts` を新規作成する（quickstart 2）: 正常発行（`uploadUrl` / `imageUrl` / `expiresAt` / `maxSizeBytes` / `contentType` / `alreadyUploaded: false` が返り、署名条件が単一 pathname・put のみ・5 分・5 MiB・申告形式のみであること）、既存 pathname では `alreadyUploaded: true` で `uploadUrl` / `expiresAt` を含めないこと、不正な contentType / sha256 / sizeBytes のフィールド別拒否、ストア未設定（`blobEnabled` false）時のエラー、発行失敗時のエラー（記録フローは画像なしで続行できる旨）★先行・失敗を確認

### 実装

- [x] T009 [US1] `src/tools/getUploadUrl.ts` を新規作成する: 入力検証（T003）→ `head` で存在確認 → 既存なら `alreadyUploaded` 応答、無ければ presign して `imageUrl`（許可ベース + `<sha256>.<ext>`）とともに返す（contracts/mcp-tools.md）。ツール説明文に sha256 の計算方法（`shasum -a 256`）、PUT の方法（`curl -X PUT` の例）、圧縮推奨（長辺 1600px 程度）、5 分・1 回のみ有効であることを明記する
- [x] T010 [US1] `src/server.ts` に `get_upload_url` を登録する。認証は既存ツールと同じ境界。ツール一覧・説明文の整合（既存 4 ツールの契約不変）を確認する
- [x] T011 全ゲート（`pnpm run check && pnpm test && pnpm run build`）が緑であることを確認する。既存テストに回帰がないこと（quickstart 8）

**チェックポイント**: Phase 2 完了 = 署名 URL の発行契約がフェイクで検証済み。PUT 自体は Blob 側の強制に委ね、実機確認は Phase 5

---

## Phase 3: base64 経路（record_wine / preview_record 拡張・US2/US4/US5）

**ゴール**: `record_wine` / `preview_record` に任意入力 `imageBase64` を追加し、検証 → アップロード →
記録保存の順で処理する。アップロード失敗時は画像なしで記録を成立させ `imageWarning` で欠落を
通知する（US2 / US4、FR-003/FR-006、research D2）。preview に base64 をエコーバックしない（FR-007）。

**独立したテスト**: フェイク `ImageStore` で、base64 付き保存で `imageUrl` が記録に入ること、
既存 pathname ではアップロードを省略すること、アップロード失敗時に記録が保存され `imageWarning` が
返ること、検証エラー時にアップロードしないこと、`imageUrl` と `imageBase64` 同時指定の拒否、
画像なし保存の応答が従来と同一なこと、preview が形式とサイズのみ表示し base64 本体を含まないこと
（quickstart 3・4）。

**依存**: Phase 1 完了後に開始する（Phase 2 とは別ファイル中心のため並行可。ただし
`src/server.ts` の登録・スキーマ変更が競合する場合は逐次）。

### テスト（★先行）

- [x] T012 [US2] [US4] [US5] `tests/contract/recordWine.test.ts` に `imageBase64` ケースを追加する（quickstart 3）: 正常保存（導出 `imageUrl` が記録に入り応答にも含まれること）、既存 pathname でのアップロード省略、アップロード失敗時の記録成立 + `imageWarning`（画像なし通常記録には出ないこと）、記録検証エラー時にアップロードも保存もしないこと（孤立 blob を作らない）、サイズ超過・非画像・不正 base64 の検証エラー（上限と圧縮案内を含むこと）、`imageUrl` と `imageBase64` 同時指定の拒否、ストア未設定時に欠落通知付きで記録が成立すること、画像パラメータなしの応答が従来の `{wineId, recordedAt}` と同一なこと ★先行・失敗を確認
- [x] T013 [P] [US2] [US5] `tests/contract/previewRecord.test.ts` に画像ケースを追加する（quickstart 4）: `imageBase64` 指定時に形式とバイト数のみ表示され、base64 本体がテキスト・structuredContent のどちらにも含まれないこと、検証（サイズ・形式・同時指定）が record と同一経路で効くこと、`imageUrl` 指定時は従来どおり URL が表示されること、画像なし preview が従来と同一なこと ★先行・失敗を確認

### 実装

- [x] T014 [US2] [US4] `src/tools/recordWine.ts` を変更する: `imageBase64` の検証（T003）→ アップロード（既存 pathname なら省略）→ 導出 `imageUrl` を入れて記録保存。アップロード失敗時は画像なしで保存し `imageWarning` を返す。成功応答は従来形に、画像保存時のみ `imageUrl`、欠落時のみ `imageWarning` を追加する（contracts/mcp-tools.md）。preview 側の表示変更（形式・サイズのみ）もここで合わせる
- [x] T015 [US2] `src/server.ts` の `record_wine` / `preview_record` 入力スキーマに `imageBase64` を追加し、説明文に上限 1 MiB・推奨 200 KiB 以下 / 長辺 1024px 程度・JPEG / PNG / WebP のみ（HEIC は JPEG へ変換）・`imageUrl` と同時指定不可を明記する（FR-003）。あわせて `express.json()` の上限を `/mcp` 用に 100 KB → 2 MB へ引き上げる（research D2）
- [x] T016 全ゲート（`pnpm run check && pnpm test && pnpm run build`）が緑であることを確認する。既存テストに回帰がないこと（quickstart 8、SC-004 の自動テスト分）

**チェックポイント**: Phase 3 完了 = base64 経路とフォールバックがフェイクで検証済み。画像なしの既存フローは不変

---

## Phase 4: 配信（GET /images ルートと get_label_image・US3）

**ゴール**: 保存した画像を認可境界の内側でのみ閲覧できる 2 経路を用意する（US3、FR-004、
research D6）。HTTP ルートはストリーム配信、MCP ツールはチャット内表示用。

**独立したテスト**: 配信ルートの未認証 401、認証付き 200 とヘッダ（Content-Type / nosniff /
Cache-Control）、存在しない画像とパス形不正の 404。`get_label_image` の正常取得（mimeType・サイズ）、
2 MiB 超過のエラー、欠落エラー、許可ベース外 URL の拒否（quickstart 5・6）。

**依存**: Phase 1 完了後に開始する（Phase 2・3 と並行可。`src/server.ts` の変更が競合する場合は逐次）。

### テスト（★先行）

- [x] T017 [P] [US3] `tests/integration/imageRoute.test.ts` を新規作成する（quickstart 6）: 未認証 401 + `WWW-Authenticate`、認証付き 200 でバイト一致とヘッダ（`Content-Type` は保存形式、`X-Content-Type-Options: nosniff`、`Cache-Control: private, no-store`）、存在しない画像 404、パス形不正（64 桁 hex + jpg/png/webp 以外）404、認証 OFF のローカル環境では `/mcp` と同じ扱いであること ★先行・失敗を確認
- [x] T018 [P] [US3] `tests/contract/getLabelImage.test.ts` を新規作成する（quickstart 5）: 正常取得（MCP image コンテンツの base64 + mimeType、structuredContent `{contentType, sizeBytes}`）、2 MiB 超過時に HTTP ルートでの取得を案内するエラー、存在しない画像の欠落エラー、許可ベース外 URL（外部 URL・http・ホスト前方一致を装った URL）の検証エラー ★先行・失敗を確認

### 実装

- [x] T019 [US3] `src/tools/getLabelImage.ts` を新規作成する: `imageUrl` の許可ベース検証（FR-005）→ pathname 逆変換（T003）→ `ImageStore.get` で取得し、2 MiB 上限内で MCP image コンテンツとして返す。超過・欠落・許可ベース外は contracts/mcp-tools.md どおりのエラーにする。読み取り専用であることを説明文に明記する
- [x] T020 [US3] `src/server.ts` に `GET /images/<sha256>.<ext>` ルートと `get_label_image` ツール登録を追加する。ルート認証は `/mcp` と同じ OAuth 検証、レート制限も同等に適用する。配信はストリーム転送とし、画像全体をメモリに載せない（plan 性能目標）
- [x] T021 全ゲート（`pnpm run check && pnpm test && pnpm run build`）が緑であることを確認する。既存テストに回帰がないこと（quickstart 8）

**チェックポイント**: Phase 4 完了 = アップロード両経路と閲覧両経路がフェイクで検証済み。残るは Production ストア接続と実機確認

---

## Phase 5: インフラと実機確認・ドキュメント

**ゴール**: Terraform で private ストアと Production 接続を宣言し、apply 後に 3 クライアントで
保存 → 取得 → バイト一致を確認して SC-001〜SC-005 を照合する（quickstart 実機確認 1〜5）。

**境界**: Terraform apply はオーナー確認を経てから実行する。本番への書き込み（検証用記録の保存）を
含むため、実施範囲をオーナーと確認してから進める。認証情報はリポジトリ・ログ・応答に出さない
（FR-008）。

**依存**: Phase 1〜4 完了後。T022 のコード化は Phase 1 完了後でも着手できるが、apply と実機確認は
全 Phase のマージと再デプロイ後。

- [x] T022 `iac/main.tf` に `vercel_blob_store`（private、region `iad1`、ストア名は候補 `wine-record-labels`）と `vercel_blob_project_connection`（`auth_mode = "oidc"`、Production のみ）を追加する。正確な属性名と生成環境変数名は provider ドキュメントで確認し、plan 出力で差分が想定どおり（ストア作成 + 接続のみ、既存リソースに差分なし）であることを確認する（research D9、contracts/image-storage.md）。**apply はオーナー確認後**
- [x] T023 （条件付き）spec 001 スパイクで作成した Blob ストアが残っている場合のみ、import するか新規作成するかを plan 結果とオーナー確認で決め、結果を contracts/image-storage.md へ追記する。残っていなければ実施しない
- [x] T024 apply 後の確認: `terraform plan` が差分なしであること、Production に `BLOB_STORE_ID` が設定され画像機能が有効になること、Preview では画像機能が無効（ツールが未設定エラーを返し、base64 付き記録は欠落通知付きで成立）であること、再デプロイ後に未認証 `POST /mcp` 401 と PRM が従来どおりであることを確認する。`R2_PUBLIC_BASE_URL` が Vercel 側に設定されていれば削除する（contracts/image-storage.md）
- [x] T025 実機確認（署名 URL 経路・Muse）: ラベル写真の sha256 とサイズを計算し `get_upload_url` → `curl -X PUT` でアップロード → 返された `imageUrl` 付きで記録を保存 → 検索結果の `imageUrl` から `get_label_image` と `GET /images`（認証付き）の両方で取得しバイト一致を確認する。同じ画像で再度 `get_upload_url` すると `alreadyUploaded` になること、期限切れ URL への PUT と 2 回目の PUT が拒否されることを確認する（US1 / US3、SC-001 / SC-003、quickstart 実機 1）
- [ ] T026 実機確認（base64 経路・claude.ai / ChatGPT）: 各チャットから圧縮済みラベル画像付きで記録を保存し、検索と `get_label_image` で画像が表示できることを確認する。上限超過の画像では圧縮案内が返り基本記録が成立することを確認する（US2 / US4、SC-001 / SC-003、quickstart 実機 2）。クライアント側の操作が必要な箇所はオーナーに依頼する。**未実施で確定**（2026-12-28 オーナー決定。理由と代替検証は Phase 5 実施記録参照）
- [x] T027 実機確認（認証境界・後方互換・枠）: 認証なしで `GET /images/...` が 401 になること、private blob の直接 URL（署名なし）が取得できないこと（SC-002）、画像なしの既存記録が従来どおり検索でき `imageUrl` が未入力で返ること（SC-004）、Vercel ダッシュボードで Blob 使用量を確認し上限と合わせて枠を圧迫しない見通しを記録すること（SC-005）（quickstart 実機 3〜5）
- [x] T028 ドキュメントと記録を追随させる: `docs/guide/mcp-tools.md` に新ツール 2 件と `imageBase64`・欠落通知・上限を反映し、README のツール一覧と `.env.example` を最終形にする。spec.md の未決事項が plan の決定で解消済みであることを明記し、SC-001〜SC-005 の最終照合結果を #7 に記録してクローズ判断をオーナーに仰ぐ

**完了の定義**（quickstart と一致）: Phase 1〜4 がすべて完了し自動ゲートが緑であること、
Phase 5 の実機確認（3 クライアントの保存 → 取得 → バイト一致、認証境界、後方互換、枠確認）を
通過すること、成功基準 SC-001〜SC-005 を満たすこと。
ただし T026（claude.ai / ChatGPT 実機）は未実施で確定し、SC-001 は部分達成として
#7 をクローズする（2026-12-28 オーナー決定、理由は Phase 5 実施記録参照）。

---

## 要件カバレッジ

| 要件 | 対応タスク |
|---|---|
| FR-001 署名 URL 発行（短命・単一用途・contentType 検証） | T001、T005、T008、T009、T025 |
| FR-002 private ストア保存・サーバー非中継・imageUrl 紐づけ | T005、T009、T022、T025 |
| FR-003 base64 受け取り（上限・形式検証・説明文明記） | T001、T003、T012、T014、T015、T026 |
| FR-004 認証付きルート経由のみの配信 | T017、T018、T019、T020、T027 |
| FR-005 imageUrl 許可ベース検証の維持 | T002、T006、T012、T018 |
| FR-006 失敗時も記録成立 + 欠落通知 | T012、T014、T024、T026 |
| FR-007 後方互換・preview 一致・base64 非エコーバック | T012、T013、T014、T016、T027 |
| FR-008 認証情報の扱い・インフラのコード化 | T005、T006、T022、T024、Phase 5 境界 |
| FR-009 サイズ上限と無料枠への配慮 | T003、T009、T015、T027 |
| FR-010 後付け・ウィジェット対象外、接続を妨げない形 | 境界、T003（pathname が wineId 非依存） |
| SC-001 3 クライアントで保存 → 取得 → バイト一致 | T025、T026、T028（最終照合） |
| SC-002 認証なし取得不可 | T017、T027 |
| SC-003 上限超過・非画像・期限切れの拒否と欠落通知 | T001、T008、T012、T025、T026 |
| SC-004 後方互換 | T012、T013、T016、T027 |
| SC-005 上限と無料枠の見通し | T003、T027、T028 |

---

## 依存関係と実行順序

- **Phase 1（基盤）** → **Phase 2（署名 URL）** / **Phase 3（base64）** / **Phase 4（配信）** →
  **Phase 5（インフラ・実機）**。Phase 2〜4 は Phase 1 の検証・`ImageStore`・フェイクが前提で、
  相互には独立（`src/server.ts` を触る T010 / T015 / T020 が競合する場合は逐次にマージする）。
- **Phase 1**: テスト（T001・T002 ★先行、[P] で並行可）→ 実装（T003・T004 は [P] で並行可。
  T005 は T003 の型と T004 のフェイク形が前提、T006 は独立）→ ゲート（T007）。
- **Phase 2**: テスト（T008 ★先行）→ 実装（T009 → T010 登録）→ ゲート（T011）。
- **Phase 3**: テスト（T012・T013 ★先行、別ファイルで並行可）→ 実装（T014 → T015 スキーマと
  json 上限）→ ゲート（T016）。
- **Phase 4**: テスト（T017・T018 ★先行、[P] で並行可）→ 実装（T019 → T020 ルートと登録）→
  ゲート（T021）。
- **Phase 5**: T022（コード化と plan 確認）→（該当時のみ T023）→ apply（オーナー確認）→ T024 →
  T025 → T026 → T027 → T028。apply と実機確認の順序を入れ替えない（ストア接続前に実機確認しない）。
- **ユーザーストーリーの対応**: US1 は Phase 2 と Phase 5（T025）、US2 は Phase 3 と Phase 5（T026）、
  US3 は Phase 4 と Phase 5（T025 / T027）、US4 は Phase 3（T012 / T014）と Phase 5（T026）、
  US5 は Phase 1（T002）・Phase 3（T012 / T013）と Phase 5（T027）。

### 並列化の機会

- T001 / T002（別テストファイル）は [P]。T003（imageInput）と T004（フェイク）も別ファイルで並行可。
- T012 / T013（recordWine / previewRecord の契約テスト）は別ファイルで並行可。
- T017 / T018（配信ルート結合テスト / getLabelImage 契約テスト）は [P]。
- Phase 2・3・4 自体も、Phase 1 完了後は別 worktree で並行実装できる（`src/server.ts` の
  競合はマージ時に解消する）。
- 同一ファイルを触るタスク（`src/server.ts` の T010・T015・T020、`src/tools/recordWine.ts` 周辺の
  T012・T014）は逐次。

## 実装戦略

### PR 分割の見通し

Phase ごとに独立にマージ可能な PR とする。

1. **PR 1（Phase 1: T001〜T007）**: 画像検証・`ImageStore`・config 付け替え。既存契約不変。
2. **PR 2（Phase 2: T008〜T011）**: `get_upload_url`。Preview では未設定エラーを返すため、
   ストア接続前でも安全にマージできる。
3. **PR 3（Phase 3: T012〜T016）**: `imageBase64` と欠落通知。ストア未設定環境では欠落通知付きで
   記録が成立するため、接続前でも安全にマージできる。
4. **PR 4（Phase 4: T017〜T021）**: 配信ルートと `get_label_image`。
5. **Phase 5（T022〜T028）**: Terraform コード化は独立 PR とし、apply はオーナー確認後。
   実機確認とドキュメント整理は結果を #7 に記録する PR（または記録のみ）とする。

### TDD 規律（原則 II）

- 各 Phase の「★先行」テストを**まず書いて失敗させ**、それから実装で緑にする。
- 検証規則・pathname・上限の正しさは data-model.md / contracts との突合テスト（T001・T008・
  T012・T017・T018）で機械担保し、実装側の定数を写し間違えたらテストが落ちる形にする。
- Blob への書き込み・署名・取得はフェイク `ImageStore` で自動テストし、実ストア確認は
  Phase 5 の手順に限定する。実画像・認証情報をリポジトリに含めない。

## メモ

- 上限値（署名 URL 5 MiB / base64 1 MiB / 返却 2 MiB）と許可形式は plan で確定済み。
  実装時に変える場合は plan / contracts の更新を先に行う。
- 検証用に保存した記録・画像は本番データに残る。Phase 5 の実機確認で作る記録は、
  検証用であることが分かる名前を使い、結果を #7 に記録する。
- 各タスク / 論理的なまとまりごとにコミットする。Phase をまたぐ変更を 1 コミットに混ぜない。

## Phase 5 実施記録（2026-12-28）

- T024: HCP plan-only run `run-xbzzCFsdAwrMfGNS` で差分なし（0 add / 0 change / 0 destroy）。
  Production デプロイ後に 6 ツール（`get_upload_url` / `get_label_image` 含む）を確認し、
  未認証 `POST /mcp` 401 と PRM（WorkOS issuer）が従来どおりであることを確認。
  Preview は Blob 接続が Production のみであることを Terraform 宣言で担保。
  `R2_PUBLIC_BASE_URL` はコードから参照されなくなった。
  追記（2026-12-28、レビュー指摘対応）: HCP plan-only run `run-4dPSSC3cicM1Lo5U` で
  data source（`vercel_project` / `vercel_blob_stores`）を読み、Vercel 側の実状態を実測した。
  `R2_PUBLIC_BASE_URL` はプロジェクトの環境変数に存在せず、削除不要だった。
  `BLOB_STORE_ID` の対象は `production` のみで、Preview には生成されていない。
  Preview デプロイメント（PR #242）の PRM は旧 Auth0 issuer を指しており、
  Preview の認可が旧 Auth0 のままのためツール実行レベルの未設定エラー確認はできない。
  ただし `BLOB_STORE_ID` が Preview に無いことと、ストア未接続環境では
  `get_upload_url` が未設定エラー・base64 付き記録が欠落通知付き成立になることは
  自動テストで担保済みであり、この組み合わせで T024 の Preview 無効を確認したものとする。
- T025: 署名 URL 経路で PUT 200 → 検証用記録 `72ac19ca-cc64-4b90-81b0-83055272ccdf` 保存 →
  検索・`get_label_image`・認証付き `GET /images` の全経路でバイト一致。
  再発行は `alreadyUploaded: true`、2 回目 PUT は 400 で拒否。期限切れ PUT 拒否も確認。
- base64 経路（Muse 接続）: 検証用記録 `028ca912-25ac-4930-8ec5-280316dd07d3` に
  `imageUrl` が付き保存成功。上限超過（1.27 MB）では圧縮案内付き検証エラー。
  ただしデコード後約 1.5 MiB 超では JSON 上限 2 MB に先に当たり HTTP 413 となり案内が出ない。
- T026: 未実施で確定（2026-12-28 オーナー決定）。カスタムコネクタが許可された
  claude.ai / ChatGPT アカウントが無く、両クライアントでの実機確認は実施できない。
  代替検証として base64 経路自体は Muse 接続で確認済み（上記 base64 経路の記録:
  `imageUrl` 付き保存成功、上限超過 1.27 MB で圧縮案内付き検証エラー）。
  SC-001 は Muse（署名 URL 経路）のバイト一致と base64 経路の保存成功までを
  確認した部分達成として、#7 をクローズする。
- T027: 認証なし `GET /images` 401、private blob 直接 URL 403、画像なし既存記録は
  `imageUrl: null` で従来どおり検索可能。
  追記（2026-12-28、レビュー指摘対応）: 上記 HCP plan-only run の
  `vercel_blob_stores` data source でストア実状態を実測した。ストアは
  `wine-record-labels`（private、`iad1`、available）のみで、ファイル 4 件・
  16,712 バイト。無料枠 1 GB に対し約 0.002% で、通常利用で枠を圧迫しない見通し。
