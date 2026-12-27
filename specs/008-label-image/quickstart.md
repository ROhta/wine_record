# Quickstart: ラベル画像の永続保存の検証手順

実装完了後に、受け入れシナリオ（spec US1〜US5）と成功基準（SC-001〜SC-005）を
確認する手順。自動テストで担保する範囲と、実機で確認する範囲を分ける。

## 自動テスト（原則 II: テスト先行）

Blob SDK はフェイク `ImageStore` で置換し、実ストアなしで実行する。

1. **画像入力検証**: JPEG / PNG / WebP のマジックバイト判定、非画像・
   切り詰めデータの拒否、不正 base64 の拒否、1 MiB 超過の拒否、
   sha256 と pathname の導出（同一バイト列 → 同一 pathname）。
2. **get_upload_url 契約**: 正常発行（期限・上限・形式が署名条件に
   渡ること）、既存 pathname では `alreadyUploaded` で URL を発行しない
   こと、不正な contentType / sha256 / sizeBytes の拒否、ストア未設定
   時のエラー。
3. **record_wine の画像経路**: base64 付き保存で `imageUrl` が記録に
   入ること、既存 pathname ではアップロードを省略すること、
   アップロード失敗時に記録が保存され `imageWarning` が返ること
   （US4）、検証エラー時にアップロードしないこと、`imageUrl` と
   `imageBase64` 同時指定の拒否、画像なし保存の応答が従来と同一なこと。
4. **preview_record**: base64 指定時に形式とサイズのみ表示され、
   base64 本体がテキスト・structuredContent のどちらにも含まれないこと。
5. **get_label_image 契約**: 正常取得（mimeType・サイズ）、2 MiB 超過の
   エラー、存在しない画像の欠落エラー、許可ベース外 URL の拒否。
6. **配信ルート**: 未認証 401、認証付き 200 とヘッダ
   （Content-Type / nosniff / Cache-Control）、存在しない画像 404、
   パス形不正 404。
7. **設定**: `IMAGE_BASE_URL` 上書き、audience からの導出、どちらも
   無い場合に `imageUrl` を受理しないこと、Blob 有効判定。
8. **回帰**: 既存テスト全件が緑であること。画像パラメータなしの
   preview / record / search が従来どおりであること（SC-004）。

## 実機確認（Production）

前提: Terraform apply で private ストア作成と Production 接続が完了し、
`terraform plan` が差分なしであること。再デプロイ後に確認する。

1. **署名 URL 経路（Muse）**: ラベル写真の sha256 とサイズを計算し
   `get_upload_url` → `curl -X PUT` でアップロード → 返された
   `imageUrl` 付きで記録を保存 → 検索結果の `imageUrl` から
   `get_label_image` で取得し、バイト一致を確認する（US1、SC-001）。
   同じ画像で再度 `get_upload_url` すると `alreadyUploaded` になること、
   期限切れ URL への PUT が拒否されることも確認する（SC-003）。
2. **base64 経路（claude.ai / ChatGPT）**: 各チャットから圧縮済み
   ラベル画像付きで記録を保存し、検索と `get_label_image` で画像が
   表示できることを確認する（US2、SC-001）。上限超過の画像では
   圧縮案内が返り、基本記録が成立することを確認する（SC-003）。
3. **認証境界**: 認証なしで `GET /images/...` が 401 になること、
   private blob の直接 URL（署名なし）が取得できないことを確認する
   （US3、SC-002）。
4. **後方互換**: 画像なしの既存記録が従来どおり検索でき、`imageUrl` が
   未入力で返ることを確認する（US5、SC-004）。
5. **枠の確認**: Vercel ダッシュボードで Blob 使用量を確認し、
   保存サイズ上限と合わせて枠を圧迫しない見通しを記録する（SC-005）。

## 孤立 blob の掃除（必要になった場合のみ）

自動掃除は実装しない（research D7）。掃除する場合は、`list` で
`labels/` 配下を列挙し、overall namespace の全 `imageUrl` から導出した
pathname 集合と突き合わせて、未参照分だけを削除する一度きりスクリプトを
別途作る。削除前に件数と合計サイズを提示して確認を取ること。
