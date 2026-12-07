# データモデル: 認可サーバーの WorkOS AuthKit への移行

本機能は新規の永続データを生まない。定義するのは (1) サーバーの認証設定エンティティ
（env → `Config.auth`）、(2) WorkOS 側の環境構成、(3) 移行後も不変であるべきトークンと
Protected Resource Metadata の期待形。ワイン記録データ（Upstash Vector）は対象外（FR-007）。

## 設定: Config.auth（検証・正規化後）

env から `loadConfig` が生成する型付き設定。**型と意味は 002 から不変**で、変わるのは env 名のみ（D2）。

| env（新名） | 型 | 説明 | 検証 |
|---|---|---|---|
| `OAUTH_ISSUER_BASE_URL` | `string`（URL） | 認可サーバーの issuer ベース URL。移行後は WorkOS AuthKit の `https://<環境名>.authkit.app` | `OAUTH_AUDIENCE` と両方設定で認証 ON / 両方未設定で OFF。片方のみはエラー（欠落フィールド名のみを返す） |
| `OAUTH_AUDIENCE` | `string`（URL） | トークンの `aud` に要求する値 = 正規 MCP URL `https://wine-record-rohta.vercel.app/mcp`（プレビュー検証時のみプレビュー URL） | 同上 |

- 内部表現: `auth: {issuerBaseUrl: string; audience: string} | null`（`null` = 認証 OFF、ローカル/テスト）。
- 旧名 `AUTH0_ISSUER_BASE_URL` / `AUTH0_AUDIENCE` は廃止（エイリアスなし・D2）。

## WorkOS 環境構成

| 環境 | 用途 | AuthKit ドメイン（issuer） | Resource Indicator |
|---|---|---|---|
| staging | プレビュー検証 | `https://<staging名>.authkit.app`（作成時に確定し contracts に記録） | `https://wine-record-git-005-workos-auth-migration-rohta.vercel.app/mcp`（デフォルト指定） |
| production | 本番 | `https://<production名>.authkit.app`（同上） | `https://wine-record-rohta.vercel.app/mcp`（デフォルト指定） |

各環境で有効化するもの（目標状態の詳細は contracts）:

| 設定 | 値 | 根拠 |
|---|---|---|
| Client ID Metadata Document (CIMD) | 有効 | FR-002。MCP 仕様の推奨方式 |
| Dynamic Client Registration (DCR) | 有効 | FR-002。CIMD 未対応クライアント（Muse 等）の後方互換 |
| 認証方法 | メールアドレス + パスワード（最低限） | FR-008。ソーシャルは任意（FR-012 の注記: ハッシュ移行対象外） |
| Organizations | 使わない | FR-012(b)。認可判定を WorkOS 固有概念に依存させない |

## ユーザーアカウント（WorkOS が保持）

| 属性 | 説明 |
|---|---|
| メールアドレス | ログイン ID。標準属性のみ（FR-012(c)） |
| 氏名（first/last name） | 任意。標準属性 |
| メール確認状態 | AuthKit が管理 |
| パスワードハッシュ | WorkOS が保管（bcrypt）。サーバーは一切触れない。エクスポートは公式手順で可能（FR-012(a)・SC-006） |

## アクセストークン（期待形・不変条件）

検証器が受理するトークンの条件。002 から不変で、発行者が Auth0 から WorkOS に変わるだけ。

| クレーム | 期待値 |
|---|---|
| `iss` | `OAUTH_ISSUER_BASE_URL` と完全一致（WorkOS production issuer） |
| `aud` | `OAUTH_AUDIENCE` と完全一致（Resource Indicator のデフォルト指定により、`resource` 省略クライアントでもこの値になる・FR-003） |
| 署名 | issuer の JWKS で検証可能な署名（RS256 系） |
| `exp` | 有効期限内 |
| `sub` | ユーザー主体。サーバーは記録の所有者判定には使わない（現行どおり）。代わりに登録自体をオーナーに限定する（FR-013 / research.md D7） |

上記を満たさないトークン（旧 Auth0 発行分を含む）は 401 で拒否する（FR-006・US2 シナリオ3）。

## Protected Resource Metadata（期待形）

`GET /.well-known/oauth-protected-resource` の応答。`buildProtectedResourceMetadata` の
生成規則は不変で、値だけが移行に追随する。

| フィールド | 移行後の値 |
|---|---|
| `resource` | `OAUTH_AUDIENCE`（= 正規 MCP URL） |
| `authorization_servers` | `[OAUTH_ISSUER_BASE_URL]`（WorkOS production issuer） |
| `scopes_supported` | `[]`（現行どおり・D6） |
| `resource_name` | `"wine-record"`（不変） |

## 状態遷移（移行フェーズ）

| フェーズ | 本番 issuer | 本番 env | Auth0 資産 |
|---|---|---|---|
| A. 改名のみ | Auth0 | 新名 + Auth0 の値 | 稼働（正） |
| B. 並行検証 | Auth0（本番）/ WorkOS staging（プレビューのみ） | 本番は A のまま、Preview（対象ブランチ）に staging 値を追加 | 稼働（正） |
| C. 本番切替 | WorkOS production | Production の issuer を WorkOS 値へ | 稼働（ロールバック用に温存） |
| D. 撤去 | WorkOS production | C のまま | wine-record 用のみ撤去（FR-010） |
