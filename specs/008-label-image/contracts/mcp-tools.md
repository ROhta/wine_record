# 契約: MCP ツールと HTTP ルート（008 変更点）

既存 4 ツールの契約は、任意入力の追加と任意出力フィールドの追加を除き
不変。本書は追加・変更点のみを定義する。判断根拠は research.md。

## get_upload_url（新規）

署名 URL を発行する。副作用は「アップロード許可の発行」のみで、画像の
保存自体はクライアントの PUT で行われる。

**入力**:

| 名前 | 型 | 必須 | 説明 |
|---|---|---|---|
| contentType | string | ✅ | image/jpeg / image/png / image/webp のいずれか |
| sha256 | string | ✅ | 画像バイト列の sha256（64 桁小文字 hex） |
| sizeBytes | number | ✅ | 画像サイズ。1 以上 5 MiB 以下 |

**出力（成功）**: structuredContent に以下。テキストにも同じ内容を表示する。

```json
{
  "uploadUrl": "https://<store>.private.blob.vercel-storage.com/labels/<sha256>.jpg?...",
  "imageUrl": "https://wine-record-rohta.vercel.app/images/<sha256>.jpg",
  "expiresAt": "2026-12-27T15:00:00.000Z",
  "maxSizeBytes": 5242880,
  "contentType": "image/jpeg",
  "alreadyUploaded": false
}
```

- 同一 pathname が既に存在する場合は `alreadyUploaded: true` とし、
  `uploadUrl` / `expiresAt` は含めない。クライアントは PUT を省略して
  `imageUrl` をそのまま記録に使う。
- `uploadUrl` への PUT は 5 分以内・1 回のみ有効（2 回目は上書き拒否）。
  Content-Type は申告した形式と一致させること。サイズ超過・形式不一致・
  期限切れは Blob が拒否する。
- ツール説明文には、sha256 の計算方法（例: `shasum -a 256`）と
  PUT の方法（例: `curl -X PUT -H "Content-Type: image/jpeg" --data-binary @label.jpg "<uploadUrl>"`）、
  圧縮推奨（長辺 1600px 程度）を明記する。

**エラー**: 入力検証エラーはフィールド別に返す。画像ストア未設定の環境では
その旨のエラーを返す。発行自体の失敗（Blob 障害）はエラーを返し、
記録フローは画像なしで続行できる。

## record_wine（変更）

**入力追加**:

| 名前 | 型 | 必須 | 説明 |
|---|---|---|---|
| imageBase64 | string | 任意 | ラベル画像の base64（接頭辞なし）。デコード後 1 MiB 以下、JPEG / PNG / WebP。長辺 1024px 程度・200 KiB 以下への圧縮を推奨 |

- `imageUrl` と `imageBase64` の同時指定は検証エラー。
- 処理順: 記録入力の検証 → 画像アップロード（既存 pathname なら省略）→
  記録保存。検証エラー時はアップロードも保存もしない。
- アップロード成功時は、導出した `imageUrl` を記録に入れて保存する。

**出力変更**: 成功応答は従来の `{wineId, recordedAt}` に、画像を保存した
場合のみ `imageUrl` を、アップロードに失敗して画像なしで保存した場合のみ
`imageWarning`（欠落理由の文字列）を追加する。画像なしの通常記録の応答は
従来と同一。

## preview_record（変更）

- 入力に `imageBase64` を追加（record_wine と同じ検証）。
- 表示: 画像行に「base64 添付（JPEG、123 KiB）。保存時にアップロードします」
  の形で形式とサイズのみを示す。base64 本体はテキストにも
  structuredContent にも含めない。
- `imageUrl` 指定時は従来どおり URL を表示する。

## get_label_image（新規）

保存済みラベル画像を取得する読み取り専用ツール。

**入力**:

| 名前 | 型 | 必須 | 説明 |
|---|---|---|---|
| imageUrl | string | ✅ | 記録の `imageUrl`（許可ベース検証を通るもの） |

**出力（成功）**: MCP image コンテンツ（base64 データ + mimeType）と、
structuredContent `{contentType, sizeBytes}`。

- 返却上限 2 MiB。超過時は、HTTP ルートでの取得を案内するエラーを返す。
- 画像が存在しない場合（未アップロード・孤立参照）は欠落エラーを返す。
- 許可ベース外の URL は検証エラー（外部 URL の取得には使えない）。

## GET /images/<sha256>.<ext>（新規 HTTP ルート）

- 認証: `/mcp` と同じ OAuth 検証。未認証は 401 + `WWW-Authenticate`。
  認証 OFF のローカル環境では検証なし（`/mcp` と同じ扱い）。
- 成功: 200、画像バイト列のストリーム。
  `Content-Type` は保存形式、`X-Content-Type-Options: nosniff`、
  `Cache-Control: private, no-store`。
- パス形が `<64 桁 hex>.<jpg|png|webp>` に合わない、または画像が
  存在しない場合は 404。
- レート制限は `/mcp` と同等に適用する。

## 後方互換

- 新規入力はすべて任意。画像パラメータなしの preview / record_wine /
  search_wines は従来と同一の結果になる（FR-007）。
- search_wines の結果に含まれる `imageUrl` の形は従来どおり文字列または
  未入力。値が入るようになるだけである。
