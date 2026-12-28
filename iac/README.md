# iac/ — Vercel を Terraform で管理（HCP backend）

wine-record の Vercel プロジェクト設定を宣言的に管理する。Terraform の管理対象は
Vercel プロジェクトと、ラベル画像用 Blob ストア（spec 008）。State は HCP Terraform（リモート・暗号化。workspace `wine_records`）。
認可サーバーは WorkOS AuthKit でダッシュボード管理し、Terraform では管理しない
（本ファイル末尾の「認可サーバー（WorkOS AuthKit）」を参照）。

目的: Cloudflare ホスティングから Vercel に移行し、Blob / Upstash と合わせて Vercel に一元管理する。
`record-wine` の MCP サーバー（Express + Streamable HTTP）を Vercel でホストする。

## 管理対象

| リソース | 内容 |
| --- | --- |
| `vercel_project.wine_record` | プロジェクト設定。git 接続（main=本番 / その他=preview）、`framework=node`、`node_version=26.x`、**Deployment Protection 無効化（`vercel_authentication.deployment_type = "none"`）** |
| `vercel_blob_store.labels` | ラベル画像用 private Blob ストア `wine-record-labels`（region `iad1`、spec 008） |
| `vercel_blob_project_connection.labels` | ストアとプロジェクトの接続。Production のみ、`auth_mode = "oidc"`（`BLOB_STORE_ID` が生成され、長期トークンは発行されない） |

### 管理しないもの（意図的）

- **`UPSTASH_*` 環境変数**: Vercel の Upstash 統合がオーナー。統合のトークン自動ローテーションを
  壊さないため Terraform では管理しない。
- **認可サーバー（WorkOS AuthKit）**: ダッシュボード管理。目標状態の正本は
  `specs/005-workos-auth-migration/contracts/workos-target-state.md`。
- **デプロイ成果物**: git push による自動デプロイに委ねる（`terraform apply` でデプロイはしない）。

## セキュリティ（保護はアプリ層 OAuth に移行）

`vercel_authentication = none` により Vercel エッジ層の Deployment Protection（SSO）は無効。
保護の責務は **アプリ層 OAuth（WorkOS AuthKit・spec 005）** に移行済み:

- `/mcp` は Bearer アクセストークン検証で保護され、未認証は `401 + WWW-Authenticate` を返す。
- MCP クライアントはプレーン HTTPS で `/mcp` に到達し、Protected Resource Metadata
  （RFC 9728）から認可サーバーを発見して、CIMD / DCR による自動登録と OAuth フロー
  （PKCE）でトークンを取得して接続する。接続元ごとの手動アプリケーション登録は不要。

→ `/mcp` は「**OAuth で保護された公開エンドポイント**」であり、authless ではない。
詳細は `specs/005-workos-auth-migration/`（contracts/workos-target-state.md が目標状態の正本）。

## 前提（初回のみ・手動）

1. **HCP Terraform の organization / workspace を作成**
   - organization 名は `iac/versions.tf` の `cloud.organization` と一致させること（既定 `rohta`）。
   - workspace 名 `wine_records`、Execution Mode は `Remote` 推奨。
2. **Vercel API トークンを HCP workspace に登録**
   - HCP workspace の Variables に **環境変数（Environment variable）**として
     `VERCEL_API_TOKEN`（**sensitive**）を設定。値は Vercel ダッシュボードの Account Settings → Tokens で発行。
   - ※リポジトリやチャットにトークンを貼らないこと。
3. **CLI 認証**
   ```sh
   terraform login            # app.terraform.io のトークンを取得
   ```

## 初回適用（既存プロジェクトの取り込み）

プロジェクトは手動作成済みのため、**create ではなく import** する。

```sh
cd iac
terraform init

# 既存プロジェクトを import（team_id/project_id）
terraform import vercel_project.wine_record team_YR2EVOhud8379Uz429mo0SDG/prj_a1grVcVSZU8K0OGwTi2eNOb8YpkA

# 差分を確認（設定は現状一致のため、実質変更なし=import のみのはず）
terraform plan

# 問題なければ適用（state への取り込みのみ。保護設定など現状は変えない）
terraform apply
```

`terraform plan` で意図しない差分（自動検出される build_command / install_command 等）が出た場合は、
既存設定に合わせて `main.tf` に明示するか、差分を受容できるか確認してから `apply` すること。

## 日常運用

```sh
cd iac
terraform plan     # 差分確認
terraform apply    # 設定変更を反映
```

アプリのコード変更は git push による自動デプロイで反映される（Terraform は介在しない）。

---

# 認可サーバー（WorkOS AuthKit・ダッシュボード管理）

旧認可サーバー（Auth0）の wine-record 専用資産は撤去済み（spec 005 Phase D）。
現在の認可サーバーは **WorkOS AuthKit** で、設定はダッシュボード管理とし Terraform では
管理しない。目標状態の正本は
[`specs/005-workos-auth-migration/contracts/workos-target-state.md`](../specs/005-workos-auth-migration/contracts/workos-target-state.md)
であり、設定変更時は同ファイルと突き合わせ、メタデータ（`/.well-known/oauth-authorization-server`
等）の実測でドリフトを検知する。

要点（詳細は contracts 参照）:

- staging / production の 2 環境。CIMD / DCR を有効化し、MCP クライアントは
  「URL 登録 → ログイン → 同意」だけで接続できる。
- Resource Indicator に正規 MCP URL を登録し、デフォルトに設定する
  （トークンの `aud` が MCP URL と一致する条件）。
- 公開サインアップは無効。アカウント登録は招待／管理者作成のみ
  （サーバーは所有者判定をしないため、登録経路の制限が認可境界の一部）。
- サーバー側 env は `OAUTH_ISSUER_BASE_URL` / `OAUTH_AUDIENCE`（Vercel の環境ごとに設定。
  Terraform 管理外）。
