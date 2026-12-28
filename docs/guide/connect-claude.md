# クライアントから使う（リモートコネクタ・OAuth 認証付き）

本番は **Vercel にホスト**（`https://wine-record-rohta.vercel.app/mcp`）し、**WorkOS AuthKit による OAuth 認証**付きで MCP クライアントから接続する（spec 005）。`/mcp` は Bearer トークン検証で保護され、未認証は `401 + WWW-Authenticate` を返す（公開だが authless ではない）。

接続に必要なのは MCP URL の登録とログイン・同意だけで、接続元ごとのアプリケーション登録や client_id / secret の手入力は不要。クライアントは Protected Resource Metadata（RFC 9728）から認可サーバーを発見し、CIMD（Client ID Metadata Document）または DCR（Dynamic Client Registration）で自動登録する。

## 接続手順

1. 下表のメニューから上記の本番 URL を登録する。
2. 表示される WorkOS AuthKit のログイン画面でログインし、同意する（認可フローは PKCE）。
3. 接続完了。client_id / secret 等の資格情報の手入力は不要。

| クライアント | 登録メニュー |
| --- | --- |
| claude.ai | 設定 → コネクタ → カスタムコネクタを追加（Advanced settings への入力も不要） |
| ChatGPT | 設定 → コネクタ（または MCP サーバー追加） |
| Muse | カスタム接続（DCR で自動登録される） |
| その他の CIMD / DCR 対応クライアント | リモート MCP サーバーとして登録 |

CIMD / DCR のどちらにも対応しないクライアントは、事前登録なしでは接続できない。

## アカウントについて

- アカウントは認可サーバー（WorkOS AuthKit）側で保持する。公開サインアップは無効化しており、登録は招待／管理者作成のみ。
- 将来別の認可サーバーへ乗り換える場合、プロフィール情報はエクスポートできる。パスワードハッシュはサポート依頼で取得できるが、**ソーシャルログインのみで登録したユーザーはパスワードハッシュが存在しないため、パスワード移行の対象外**になる（乗り換え時にパスワードの再設定やソーシャルログインの再連携が必要）。

## サーバー側の設定

- 認証を有効化するサーバー側 env: `OAUTH_ISSUER_BASE_URL` / `OAUTH_AUDIENCE`（両方設定で ON、両方未設定で OFF。片方のみはエラー）。
- 認可サーバーの目標状態の正本は [`specs/005-workos-auth-migration/contracts/workos-target-state.md`](../../specs/005-workos-auth-migration/contracts/workos-target-state.md)。

ローカル開発では `OAUTH_*` 未設定（認証 OFF）で動かし、`:3000` を [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) 等で公開して試すこともできる。インフラ（Vercel プロジェクト設定）は [`iac/`](../../iac/) で Terraform 管理。認可サーバー（WorkOS AuthKit）はダッシュボード管理。
