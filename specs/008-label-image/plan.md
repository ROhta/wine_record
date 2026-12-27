# 実装計画: ラベル画像の永続保存

**ブランチ**: `008-label-image-plan` | **日付**: 2026-12-27 | **仕様**: [spec.md](./spec.md)

**入力**: `/specs/008-label-image/spec.md` の機能仕様

## 概要

ラベル画像を Vercel Blob private ストアへ永続保存し、記録の `imageUrl` で
参照できるようにする。アップロードは 2 経路（署名 URL / base64）、閲覧は
認証付き HTTP ルートと MCP ツールの 2 経路。既存記録と既存ツール契約の
後方互換を保ち、新規入力はすべて任意とする。

技術的アプローチ（調査で確定。詳細は [research.md](./research.md)）:

- **署名 URL 経路（D1）**: `issueSignedToken` + `presignUrl` で単一
  pathname・`put` のみ・5 分期限の URL を発行する新ツール
  `get_upload_url`。サイズ上限 5 MiB と許可 contentType は署名に含め
  Blob 側で強制。サーバーはバイトを中継しない。
- **base64 経路（D2）**: `record_wine` / `preview_record` の任意入力
  `imageBase64`（デコード後 1 MiB 上限、マジックバイト判定）。
  記録検証 → アップロード → 記録保存の順で処理し、アップロード失敗時は
  画像なしで記録を成立させ欠落を通知する（FR-006）。
- **形式（D3）**: JPEG / PNG / WebP のみ。SVG・HEIC は許可しない。
- **pathname（D5）**: `labels/<sha256 hex>.<ext>` のコンテンツハッシュ。
  重複排除・冪等性・署名 URL の実質単一用途を同時に得る。
- **配信（D6）**: `GET /images/<sha256>.<ext>`（MCP と同じ OAuth 検証、
  private blob をストリーム配信）と、チャット内で表示できる
  `get_label_image` ツール（MCP image コンテンツ、返却上限 2 MiB）。
  `imageUrl` は配信ルートの絶対 URL。
- **インフラ（D9）**: private ストアとプロジェクト接続（OIDC、
  Production のみ）を Terraform で宣言管理する。Preview / ローカルでは
  画像機能を無効化し、記録自体は成立させる。
- **範囲外の確定**: 既存記録への後付け・差し替え（D8）、孤立 blob の
  自動掃除（D7）、サーバー側圧縮（D4）は本仕様に含めない。

## 技術コンテキスト

**言語/バージョン**: TypeScript（Node.js 26・ESM・`@tsconfig/strictest`）。既存スタックに準拠

**主要な依存**: 既存 + `@vercel/blob`（devDependencies から dependencies へ移動。
署名 URL は 2.4.0 以降、現行 `^3.0.1` で充足）。画像処理ライブラリは入れない

**ストレージ**: Vercel Blob private ストア（新規、Terraform 管理）。
記録側は Upstash Vector の現行構成のまま、`imageUrl` の値が入るようになるだけ

**テスト**: vitest（`vp test`）。画像入力検証・pathname 導出・ツール契約・
配信ルート認証をテスト先行で書く（quickstart.md）。Blob SDK は
`ImageStore` インターフェースの背後に置き、フェイクで置換する。
ゲートは `pnpm run check` / `pnpm test` / `pnpm run build`（Vite+）

**対象プラットフォーム**: Vercel（Production）。Preview では画像機能無効

**プロジェクト種別**: 既存 MCP サーバーへのツール 2 件追加 + HTTP ルート 1 件追加

**性能目標**: 配信はストリーム転送で、サーバーが画像全体をメモリに載せない
（base64 経路と `get_label_image` は上限内のためメモリ保持可）

**制約**: 署名 URL は短命・単一用途（憲章セキュリティ節）／認証情報は
環境変数のみ（FR-008）／preview に base64 をエコーバックしない（FR-007）／
既存記録・既存契約の後方互換（FR-007）

**規模/範囲**: 新規記録への画像添付のみ。既存 756 件への後付けは対象外（D8）

## 憲章チェック

*GATE: Phase 0 の調査前に通過しなければならない。Phase 1 の設計後に再チェックする。*

| 原則 | 評価 | 根拠 |
|---|---|---|
| I. MCP 契約の明確さ | ✅ 準拠 | 新ツール 2 件と新規入力は contracts/mcp-tools.md に入出力・副作用・上限を明示。既存ツールの変更は任意入力の追加と、欠落通知の任意フィールド追加のみ |
| II. テスト駆動 | ✅ **LIVE・厳守** | 画像検証・pathname・ツール・配信認証を先行テストとして名指し（quickstart.md）。Blob はフェイク ImageStore で置換し、実ストアなしで自動テスト可能にする |
| III. 厳格な型安全 | ✅ 準拠 | base64・contentType・sha256 は境界で検証してから内部型へ。Blob SDK の応答は ImageStore の戻り型で受ける。`any` 不使用 |
| IV. 意味的近さと構造的近さの分離 | ✅ 準拠 | 検索に変更なし。`imageUrl` はメタデータのまま、ベクトル化しない |
| V. 縦切り・YAGNI | ✅ 準拠 | 後付け・自動掃除・サーバー圧縮・ウィジェット経路は作らない（D4/D7/D8）。閲覧ツールは SC-001 達成に必須のため含める（D6） |
| VI. インフラのコード化（IaC） | ✅ 準拠 | Blob ストアとプロジェクト接続は Terraform リソースが存在するため宣言管理する（D9）。例外条項は使わない。目標状態は contracts/image-storage.md にも記録 |
| セキュリティ | ✅ 準拠 | 署名 URL は 5 分・単一 pathname・put のみ・サイズ/形式制約付き。配信は OAuth 境界の内側、nosniff 付き。SVG 不許可。認証情報は OIDC で長期トークンを持たない |

**設計後の再評価**: Phase 1 後も不変。逸脱なし。

## プロジェクト構成

### ドキュメント (この機能)

```text
specs/008-label-image/
├── spec.md              # 機能仕様（マージ済み）
├── plan.md              # このファイル
├── research.md          # Phase 0（D1〜D9: 署名 URL・base64・形式・上限・pathname・配信・掃除・後付け・IaC）
├── data-model.md        # Phase 1（画像参照・アップロード許可・入力検証・状態遷移）
├── quickstart.md        # Phase 1（自動テスト範囲と実機確認手順）
├── contracts/
│   ├── mcp-tools.md     # Phase 1（get_upload_url / get_label_image / record_wine・preview_record の変更点）
│   └── image-storage.md # Phase 1（pathname 規則・上限・Blob ストア目標状態・環境変数）
└── tasks.md             # Phase 2（/speckit-tasks）
```

### ソースコード (リポジトリルート)

```text
src/
├── config.ts                    # 変更: R2_PUBLIC_BASE_URL 廃止、IMAGE_BASE_URL 上書き、Blob 有効判定
├── domain/
│   └── imageInput.ts            # 新規: 形式判定（マジックバイト）・base64 検証・sha256・pathname 導出
├── storage/
│   └── imageStore.ts            # 新規: ImageStore インターフェース + @vercel/blob 実装（head/put/get/presign）
├── tools/
│   ├── getUploadUrl.ts          # 新規: 署名 URL 発行
│   ├── getLabelImage.ts         # 新規: 画像取得（MCP image コンテンツ用）
│   └── recordWine.ts            # 変更: imageBase64 のアップロードと欠落通知
└── server.ts                    # 変更: ツール登録、GET /images ルート、express.json 上限引き上げ

iac/
└── main.tf                      # 変更: vercel_blob_store + vercel_blob_project_connection

tests/
├── unit/imageInput.test.ts      # 新規: 形式判定・上限・pathname
├── contract/getUploadUrl.test.ts    # 新規
├── contract/getLabelImage.test.ts   # 新規
├── contract/recordWine.test.ts      # 変更: imageBase64 ケース追加
├── contract/previewRecord.test.ts   # 変更: 画像表示・エコーバック禁止
└── integration/imageRoute.test.ts   # 新規: 配信ルートの認証・404・ヘッダ
```

**構造の決定**: Blob SDK への依存は `src/storage/imageStore.ts` に閉じ、
ドメイン検証（形式・上限・pathname）は純粋処理として分離する。
ツールは既存の `createXxx(deps)` 形式に合わせ、フェイク注入でテストする。

## 実装段階の見通し（tasks フェーズで詳細化）

1. **基盤**: `imageInput`（検証・pathname）と `ImageStore`
   インターフェース + フェイク。config 変更。テスト先行。
2. **署名 URL 経路**: `get_upload_url` ツールと契約テスト。
3. **base64 経路**: `record_wine` / `preview_record` の拡張と欠落通知。
4. **配信**: `GET /images` ルートと `get_label_image` ツール。
5. **インフラと実機確認**: Terraform でストア作成・接続、apply 後の
   plan 差分なし確認、3 クライアントでの保存→取得確認（quickstart.md）。
   ドキュメント追随（docs/guide/mcp-tools.md、README、.env.example）。

各段階は独立にマージ可能。段階 5 の apply はオーナー確認を経る。

## 複雑さの追跡

逸脱なし。憲章の全原則に準拠する（上記チェック参照）。

## 未決事項（plan でも残すもの）

- Terraform の `vercel_blob_store` / `vercel_blob_project_connection` の
  正確な属性と生成環境変数名、既存スパイク用ストアの有無と import 判断
  （research D9）。実装フェーズで provider ドキュメントと plan 出力により確定する。
- 署名 URL 経路で申告ハッシュと実バイト列が一致しない場合の扱いは
  単一ユーザー前提で許容（research D5）。#122 で再検討。
- 既存記録への後付け・差し替えと vinica 履歴画像インポートは将来仕様
  （research D8）。
