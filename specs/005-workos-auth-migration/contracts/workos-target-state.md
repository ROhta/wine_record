# コントラクト: WorkOS 設定の目標状態（収束オラクル）

WorkOS 側設定は Terraform で宣言管理できない（research.md D1）ため、本書を目標状態の正本とする。
設定・監査時は本書と実測（認可サーバーメタデータ + 実クライアント接続）を突き合わせる。
`<...>` は環境作成時に確定する値で、確定したら本書に実値を記録する（シークレットは記録しない）。

## 1. 環境

| 項目 | staging | production |
|---|---|---|
| 用途 | プレビュー検証 | 本番 |
| AuthKit ドメイン（issuer） | `https://stimulating-swan-70-staging.authkit.app` | `https://paradisiacal-canvas-40.authkit.app` |
| 独自ドメイン | 使わない（FR-008） | 使わない（FR-008） |
| 課金 | 無料枠内（SC-005） | 無料枠内（SC-005） |

2026-12-27 実測: WorkOS プロジェクト「rohta's Project」に Production / Staging の 2 環境があり、
AuthKit ドメインは上表の実値。両環境とも Hosted UI 有効、公開サインアップ（Sign-up）も現時点では
有効（§3 の目標は無効。FR-013 の無効化は Phase B で実施する）。
両環境とも `/.well-known/oauth-authorization-server` と `/.well-known/openid-configuration` が
200 を返し、`issuer` は各ドメイン、`jwks_uri` は `https://<ドメイン>/oauth2/jwks`、
JWKS は 200 で `keys` 1 件。`registration_endpoint` は現時点で存在しない
（CIMD / DCR 未有効化のため想定どおり。§4 の期待値は Phase B 設定後に満たす）。

## 2. Connect → Configuration（MCP Auth）

両環境共通:

| 設定 | 目標値 | 根拠 |
|---|---|---|
| Registration mechanisms: Client ID Metadata Document | **有効** | FR-002 |
| Registration mechanisms: Dynamic Client Registration | **有効** | FR-002 |
| MCP Resource Indicators | 下表のリテラルを登録 | FR-003 |
| デフォルト Resource Indicator | 下表の値を「Set as default」 | FR-003（`resource` 省略クライアント対策） |

| 環境 | 登録する Resource Indicator | デフォルト |
|---|---|---|
| staging | `https://wine-record-git-005-workos-auth-migration-rohta.vercel.app/mcp` | 同左 |
| production | `https://wine-record-rohta.vercel.app/mcp` | 同左 |

- ワイルドカード Resource Indicator は使わない（research.md D4）。
- 手動作成する Connect アプリケーション（OAuth / M2M）は作らない（接続は CIMD / DCR のみ）。

## 3. AuthKit（ログイン・アカウント）

両環境共通:

| 設定 | 目標値 | 根拠 |
|---|---|---|
| 認証方法 | メールアドレス + パスワードを有効化 | FR-008 |
| サインアップ | **無効**（公開登録の窓を作らない）。オーナーを含む全ユーザーは招待 / 管理者作成のみ。公開登録で初期登録した場合のみ、無効化後に Users 一覧を確認し未承認アカウントを削除する | FR-001 / FR-013（サーバーは所有者判定をしないため、登録の制限が認可境界の一部） |
| Organizations | 使わない・作成しない | FR-012(b) |
| ユーザー属性 | メールアドレス・氏名のみ。カスタム属性を追加しない | FR-012(c) |
| Enterprise SSO / Directory Sync | 使わない（有料機能） | 前提（無料枠） |

## 4. 認可サーバーメタデータの期待値（機械チェック可能）

`GET https://<環境名>.authkit.app/.well-known/oauth-authorization-server` について:

| キー | 期待 |
|---|---|
| `issuer` | `https://<環境名>.authkit.app` |
| `authorization_endpoint` | `<issuer>/oauth2/authorize` |
| `token_endpoint` | `<issuer>/oauth2/token` |
| `registration_endpoint` | `<issuer>/oauth2/register` が**存在する**（DCR 有効の証跡） |
| `client_id_metadata_document_supported` | `true`（CIMD 有効の証跡） |
| `code_challenge_methods_supported` | `S256` を含む |
| `grant_types_supported` | `authorization_code` と `refresh_token` を含む |

## 5. サーバー側メタデータの期待値

`GET https://wine-record-rohta.vercel.app/.well-known/oauth-protected-resource`（本番切替後）:

```json
{
  "resource": "https://wine-record-rohta.vercel.app/mcp",
  "authorization_servers": ["https://paradisiacal-canvas-40.authkit.app"],
  "scopes_supported": [],
  "resource_name": "wine-record"
}
```

未認証の `POST /mcp` は `401` + `WWW-Authenticate: Bearer resource_metadata="https://wine-record-rohta.vercel.app/.well-known/oauth-protected-resource"` を返す（FR-006・002 から不変）。

## 6. 合格条件（このコントラクトの「グリーン」）

- §4 のメタデータ期待値を staging / production の両環境で実測確認できる。
- §5 の PRM が production issuer を指し、未認証アクセスが 401 + 案内を返す。
- 実クライアント（Claude / ChatGPT / DCR のみ対応クライアント / Muse）で
  「URL 登録 → ログイン → 同意」だけで接続でき、トークンの `aud` が §2 の値と一致する。
