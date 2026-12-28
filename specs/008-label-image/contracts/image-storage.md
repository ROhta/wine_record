# 契約: 画像ストレージの目標状態

憲章原則 VI に基づく目標状態の記録。宣言的管理は `iac/` の Terraform が
正本であり、本書はその意図と、Terraform の外にある約束（pathname 規則・
上限・環境変数）を記録する。判断根拠は research.md D4/D5/D9。

## Blob ストア

| 項目 | 目標状態 |
|---|---|
| access | private（作成後に変更不可） |
| region | iad1（関数リージョンに合わせる） |
| 管理 | Terraform `vercel_blob_store` |
| プロジェクト接続 | Terraform `vercel_blob_project_connection`、`auth_mode = "oidc"` |
| 接続環境 | Production のみ（Preview では画像機能無効） |
| 認証情報 | OIDC（`BLOB_STORE_ID` + 自動ローテーションの `VERCEL_OIDC_TOKEN`）。長期の `BLOB_READ_WRITE_TOKEN` は発行しない |

- ストア名は `wine-record-labels`（`iac/main.tf` の `vercel_blob_store.labels`）。
- spec 001 スパイクのストア `wine_record`（private、region `hnd1`、ファイル 0 件）が
  残っていることを 2026-12-28 の plan（data source `vercel_blob_stores`）で確認した。
  region が関数リージョン `iad1` と異なるため、本仕様では新規ストアを作成する宣言とした。
  オーナー判断で旧ストアは削除済み（2026-12-28、ファイル 0 件を再確認のうえ Terraform
  import 経由で destroy。旧接続の残存環境変数 `BLOB_STORE_ID` /
  `BLOB_WEBHOOK_PUBLIC_KEY` / `BLOB_READ_WRITE_TOKEN` も削除し、新ストア接続を
  apply 済み。tasks T022・T023 完了）。
- apply 後は `terraform plan` が差分なしになることを確認する。

## pathname と上限

| 項目 | 値 |
|---|---|
| pathname | `labels/<sha256 hex>.<jpg\|png\|webp>` |
| 許可形式 | image/jpeg / image/png / image/webp |
| 署名 URL 経路の上限 | 5 MiB、期限 5 分、put のみ、単一 pathname |
| base64 経路の上限 | デコード後 1 MiB（推奨 200 KiB 以下） |
| get_label_image 返却上限 | 2 MiB |
| 無料枠 | Hobby: ストレージ 1 GB、転送 10 GB/月、simple 10,000/月、advanced 2,000/月 |

## 環境変数

| 名前 | 必須 | 内容 |
|---|---|---|
| `BLOB_STORE_ID` | Production | 接続により自動設定。存在すれば画像機能有効 |
| `VERCEL_OIDC_TOKEN` | Production | Vercel が自動発行・ローテーション |
| `BLOB_READ_WRITE_TOKEN` | 任意 | ローカル開発用フォールバック。Production には置かない |
| `IMAGE_BASE_URL` | 任意 | 許可ベース URL の上書き。無ければ `OAUTH_AUDIENCE` オリジン + `/images` |
| `R2_PUBLIC_BASE_URL` | 廃止 | 設定されていれば削除する |

認証情報の値はリポジトリ・ログ・応答に出さない（FR-008）。

## 運用上の約束

- 孤立 blob の自動掃除はしない（research D7）。掃除が必要になったら
  `list` と overall の `imageUrl` 集合の突き合わせで未参照分を消す
  一度きりスクリプトを別途作る。
- 枠逼迫の監視は Vercel の上限接近メール通知に委ねる（research D4）。
  枠超過でアップロードが失敗しても記録は成立する（FR-006）。
