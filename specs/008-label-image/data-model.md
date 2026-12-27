# データモデル: ラベル画像の永続保存

記録エンティティ（WineRecord）自体は不変で、`imageUrl` に値が入るように
なるだけ。本書は画像側の概念と検証規則を定義する。判断の根拠は
research.md の D1〜D9。

## ラベル画像（LabelImage）

private Blob ストア上の 1 オブジェクト。

| 属性 | 値 |
|---|---|
| pathname | `labels/<sha256 hex>.<ext>`（D5）。ext は jpg / png / webp |
| contentType | image/jpeg / image/png / image/webp のいずれか |
| size | 署名 URL 経路 5 MiB 以下、base64 経路 1 MiB 以下（D4） |
| access | private（公開 URL では取得不可） |

- 同一バイト列は同一 pathname になり、複数記録で共有されうる。
- 記録との紐づけは記録側の `imageUrl` のみ。画像側に記録への参照は持たない。
- 削除・差し替えの操作は本仕様に無い（D8）。

## 画像参照（imageUrl）

記録に保存される絶対 URL。形は `<配信オリジン>/images/<sha256 hex>.<ext>`。

- 配信オリジンは既定で `OAUTH_AUDIENCE` のオリジン、`IMAGE_BASE_URL`
  環境変数で上書き可能（D6）。
- 既存の許可ベース URL 検証（https・ホスト完全一致・パス境界）を
  そのまま通す。許可ベースは `<配信オリジン>/images`。
- pathname への逆変換は、許可ベース検証を通った URL のパス末尾
  `<sha256>.<ext>` から `labels/<sha256>.<ext>` を組み立てる。
  形が合わないものは配信・取得の対象にしない（404 / 検証エラー）。

## アップロード許可（UploadGrant）

`get_upload_url` が返す一時的な許可。サーバー側に状態は保持しない
（署名自体が許可を表す）。

| 属性 | 値 |
|---|---|
| uploadUrl | 署名 URL（put のみ、単一 pathname、5 分期限） |
| imageUrl | アップロード後に記録へ入れる画像参照 |
| expiresAt | 署名 URL の期限（ISO 8601） |
| maxSizeBytes | 5 MiB（署名に含まれる上限） |
| contentType | 申告され許可された形式 |
| alreadyUploaded | 既に同一 pathname が存在する場合 true。このとき uploadUrl は返さない |

入力は `contentType`（3 形式のいずれか）、`sha256`（64 桁小文字 hex）、
`sizeBytes`（1 以上 5 MiB 以下）。いずれか不正なら発行しない。

## base64 画像入力（imageBase64）

`record_wine` / `preview_record` の任意入力。

- data URL 接頭辞なしの base64 文字列。不正な base64 は検証エラー。
- デコード後 1 MiB 以下。超過は検証エラーとし、上限と圧縮の案内を返す。
- 形式はマジックバイトで判定（D3）。非画像・判定不能は検証エラー。
- `imageUrl` と同時指定された場合は検証エラー。
- preview 応答には形式とバイト数のみ表示し、base64 本体を含めない。
- record 時は検証通過後にアップロードする。既に同一 pathname があれば
  アップロードを省略する。アップロード失敗時は画像なしで記録を保存し、
  応答に `imageWarning`（欠落理由）を含める。

## 状態遷移

```text
（画像なし）
  ├─ get_upload_url → PUT 成功 ──→ blob 存在 ── record_wine(imageUrl) ──→ 記録に紐づけ済み
  │                      └ PUT 失敗/期限切れ → blob なし（再発行で再試行）
  ├─ record_wine(imageBase64) ──→ アップロード成功 → 記録に紐づけ済み
  │                              └ 失敗 → 記録のみ保存 + imageWarning
  └─ record_wine（画像なし）──→ 従来どおり

blob 存在だが記録未紐づけ = 孤立 blob（自動掃除なし、D7）
記録に紐づけ済み → 削除・差し替えの遷移は本仕様に無い（D8）
```

発行だけしてアップロードされなかった `imageUrl` を記録に入れた場合、
記録は成立し、配信・取得時に欠落（404 / エラー）として扱う。記録自体は
壊れない（spec エッジケース）。

## 設定（Config）への追加

| 項目 | 内容 |
|---|---|
| `imageBaseUrl` | 許可ベース URL。`IMAGE_BASE_URL` 上書き、無ければ audience オリジン + `/images`、どちらも無ければ空文字（従来どおり全拒否） |
| `blobEnabled` | `BLOB_STORE_ID` または `BLOB_READ_WRITE_TOKEN` があれば true。false の環境では画像ツールが未設定エラーを返し、base64 付き記録は欠落通知付きで成立する |
| 廃止 | `R2_PUBLIC_BASE_URL`（D6） |
