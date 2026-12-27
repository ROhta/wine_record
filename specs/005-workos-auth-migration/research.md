# Phase 0 調査: 認可サーバーの WorkOS AuthKit への移行

一次情報は spec.md、002 の research/data-model（検証器と PRM の設計）、003 の iac 構成、
現行コード（`src/config.ts`、`src/auth/`、`iac/`）、WorkOS 公式ドキュメント
（AuthKit MCP ガイド https://workos.com/docs/authkit/mcp 、2026-12-07 取得）。

## D1. WorkOS 設定の IaC の扱い（原則 VI との整合）

- **Decision**: WorkOS 側の MCP 関連設定（CIMD 有効化・DCR 有効化・Resource Indicator 登録と
  デフォルト指定）は **Terraform で宣言管理しない**。代わりに:
  1. 目標状態を [contracts/workos-target-state.md](./contracts/workos-target-state.md) に正本として記録する
     （003 の `auth0-target-state.md` と同じ「収束オラクル」方式）。
  2. 設定手順を quickstart に手順書として固定する。
  3. ドリフトは認可サーバーメタデータの実測で機械検出する（`/.well-known/oauth-authorization-server`
     に `registration_endpoint` があり、`client_id_metadata_document_supported: true` であること。
     Resource Indicator の登録状態はメタデータに出ないため、実クライアント接続テストで担保する）。
  4. 憲章 原則 VI に例外条項を追加する MINOR 改定（1.1.0 → 1.2.0）を本機能の変更に含める:
     「プロバイダが宣言的管理手段を提供しない設定については、目標状態を contracts に正本として
     記録し、手順書と公開メタデータの実測で準拠を検証する」旨を追記する。
- **Rationale**: 宣言管理の手段が物理的に存在しない。2026-12-07 時点の確認:
  - WorkOS **公式**の Terraform プロバイダは存在しない（Terraform Registry・WorkOS 公式
    ドキュメントのいずれでも確認できなかった）。
  - コミュニティ製 `osodevops/workos`（Registry 公開・v1 系）は存在するが、対象は
    Organizations / Users / Organization Memberships / Roles / Permissions / Redirect URI /
    Connect アプリ等であり、**Connect → Configuration の MCP 設定（CIMD・DCR・Resource
    Indicator）を扱うリソースはない**。
  - 同プロバイダの `workos_authkit_configuration` は redirect/logout URI・CORS・initiate-login
    URL・signup 可否等が対象で MCP 設定は含まず、しかも未公開のダッシュボード GraphQL API
    （"account plane"）に依存する Experimental 扱いで、チーム単位の有効化と短命な CLI OAuth
    トークンが必要（CI での継続運用に適さない）。
  - 憲章 原則 VI 自身が「コンソールでの手動変更は例外（…プロバイダ制約）に限り」と認めており、
    本件はプロバイダ制約に該当する。ただし 002 の教訓（手動設定が再現・監査不能だった）から、
    例外には上記 1〜3 の代替統制を必須とする。
- **Alternatives considered**:
  - コミュニティ製プロバイダの部分的採用（Users 等だけ Terraform 化）→ 本機能で必要な設定は
    1 つもカバーできず、依存と運用だけが増えるため却下。将来プロバイダが MCP 設定を扱うように
    なったら再評価する（trigger: 公式プロバイダの公開、またはコミュニティ製への MCP 設定
    リソース追加）。
  - WorkOS 管理 API で設定をスクリプト化 → CIMD/DCR・Resource Indicator を操作する公開 API が
    確認できないため不可（未確認ではなく「公式ドキュメントに該当 API の記載なし」を確認済み）。

## D2. 環境変数の汎用化（FR-004）

- **Decision**: `AUTH0_ISSUER_BASE_URL` → **`OAUTH_ISSUER_BASE_URL`**、
  `AUTH0_AUDIENCE` → **`OAUTH_AUDIENCE`** に改名する。後方互換エイリアス（旧名フォールバック）
  は設けない。変更対象は実地確認で確定:
  - `src/config.ts`（zod スキーマ・superRefine の片方のみチェック・`Config.auth` への写像）
  - `tests/unit/authConfig.test.ts`（エラーメッセージに含まれるフィールド名の期待値を含む）
  - `.env.example`（説明文も WorkOS 前提に更新）
  - `docs/guide/connect-claude.md`（env 名の言及あり）
  - Vercel の環境変数（Production / Preview。本番値は Phase A では Auth0 のまま据え置き）
  - `iac/auth0.tf` 内のコメント（`AUTH0_AUDIENCE` への言及。Phase D でファイル自体を撤去）
- **Rationale**: `Config.auth` の内部表現（`{issuerBaseUrl, audience}`）は既に汎用であり、
  改名は境界（env 名）だけの問題。エイリアスを残すと「どちらの名前が正か」が曖昧になり、
  原則 VI の趣旨（設定の単一の真実源）に反する。利用者が単一で、切替は Vercel env の
  変更として原子的に行えるため互換層は不要（原則 V）。
- **Alternatives considered**:
  - `WORKOS_ISSUER_URL` 等のベンダー名 → FR-004「ベンダー固有の名前に依存しない」に反するため却下。
  - 旧名との併読（どちらか設定されていればよい）→ 上記の理由で却下。

## D3. トークン検証器の流用

- **Decision**: `express-oauth2-jwt-bearer` の `auth({issuerBaseURL, audience})` をそのまま使う。
  `createAuth0Verifier` は `createOAuthVerifier` へ改名し、コメントのベンダー表記を汎用化する。
  検証対象（署名・iss・aud・exp）と失敗時の分類（missing / invalid）は変更しない。
- **Rationale**: 現行実装は issuer を引数で受ける汎用 OIDC 検証であり、002 の時点で
  「トランスポート層の関心」として分離されている。WorkOS AuthKit の公式 MCP ガイドも、
  リソースサーバー側の責務を「JWKS による署名検証 + iss/aud 照合 + 401 に
  `resource_metadata` を返すこと」と定義しており、現行の `tokenVerifier` /
  `wwwAuthenticate` / `protectedResourceMetadata` の構成と一致する。
- **確認事項（2026-12-27 実測で確定）**: AuthKit の issuer が
  `express-oauth2-jwt-bearer` の要求する OIDC Discovery（`/.well-known/openid-configuration`）と
  JWKS を返すこと。判定は「引ける」で確定し、Discovery を使わない代替構成
  （`issuer` + `jwksUri` の明示指定、tasks T009）は実施不要。根拠:
  - 両環境（production `https://paradisiacal-canvas-40.authkit.app`、
    staging `https://stimulating-swan-70-staging.authkit.app`）とも
    `/.well-known/oauth-authorization-server` / `/.well-known/openid-configuration` が 200、
    `issuer` は各ドメイン、`jwks_uri` は `https://<ドメイン>/oauth2/jwks`、
    JWKS は 200 で `keys` 1 件（`registration_endpoint` は CIMD / DCR 未有効化のため現時点でなし）。
  - ライブラリ（`express-oauth2-jwt-bearer` 1.11 系）の Discovery 実装は
    `/.well-known/openid-configuration` を先に試し、次に
    `/.well-known/oauth-authorization-server` を試して、取得したメタデータの `jwks_uri` から
    JWKS を引く（`dist/index.js` の `discover` / `discovery`）。
  - ローカル最小検証: staging issuer を指した `auth({issuerBaseURL, audience})` に、
    iss / aud / exp の形は正しいが署名が不正なトークンを送ると、Discovery エラーではなく
    401 `InvalidTokenError`（"no applicable key found in the JSON Web Key Set"）になった。
    Discovery と JWKS の取得を通過し、署名検証まで到達していることの証跡。
    実トークンでの署名検証は Phase B のプレビュー検証で担保する。

## D4. プレビュー検証の構成（FR-009）

- **Decision**: WorkOS は **staging / production の 2 環境**を使い分ける。
  - staging: Vercel のブランチプレビュー（対象ブランチ `005-workos-auth-migration` の安定
    ドメイン `https://wine-record-git-005-workos-auth-migration-rohta.vercel.app`）と対にする。
    staging 側の Resource Indicator にはこのプレビュー URL の `/mcp` を登録し、デフォルトに指定。
  - Vercel の Preview 環境変数（当該ブランチ限定）で `OAUTH_ISSUER_BASE_URL` = staging issuer、
    `OAUTH_AUDIENCE` = プレビュー URL の `/mcp` を設定する。
  - production: Resource Indicator は本番 URL `https://wine-record-rohta.vercel.app/mcp` のみを
    登録しデフォルト指定。本番 env の切替は Phase C で行う。
- **Rationale**: Vercel プレビューのデプロイ毎 URL（ハッシュ入り）は audience が固定できないため、
  ブランチに紐づく安定ドメインを使う。WorkOS 公式ガイドは Resource Indicator のホスト名
  ワイルドカード（Vercel プレビュー向けパターン）も提供するが、ワイルドカードはデフォルト指定
  できず、audience の検証値も concrete URL になるため、本用途（単一ブランチの検証）では
  リテラル登録が単純で確実。
- **Alternatives considered**:
  - ローカル + cloudflared トンネル（002 の connect-claude.md の方式）→ トンネル URL が毎回
    変わり Resource Indicator の再登録が要るため、反復検証にはブランチプレビューを正とする。
    一次切り分けには併用可。

## D5. 切り替え順序とロールバック

- **Decision**: 4 段階に分けてマージする。
  - **Phase A（改名のみ）**: コード・テスト・ドキュメントの env 名と関数名を汎用化。Vercel 本番
    env は「新名 + Auth0 の値」で再設定し、旧名を削除。挙動は完全に不変。
  - **Phase B（並行セットアップ + プレビュー検証）**: WorkOS staging / production の両環境を
    contracts の目標状態どおりに設定。プレビューで D4 の検証（自動登録・aud 一致・401・4 ツール）。
  - **Phase C（本番切り替え）**: Vercel Production の `OAUTH_ISSUER_BASE_URL` を WorkOS
    production issuer へ変更（audience は不変）。実クライアント（Claude / ChatGPT / Muse /
    DCR のみ対応クライアント）で再接続を検証。問題があれば env を Auth0 値に戻してロールバック。
  - **Phase D（Auth0 撤去）**: 安定稼働を確認後、`iac/` から auth0 リソースを撤去して apply
    （`auth0_resource_server` の `prevent_destroy` を先に外すこと。共有テナントと他プロジェクトの
    資産・Terraform 実行用 M2M アプリには触れない）。ドキュメントを最終形に更新。
- **Rationale**: FR-009 の「並行セットアップ → プレビュー検証 → 本番切替」を満たし、各段階の
  差分が小さくレビュー可能（原則 V）。issuer の切替点は env 1 件に集約され、ロールバックが
  コード変更を伴わない。
- **注意**: Phase C 以降、Auth0 発行の既存トークンと各クライアントの接続は無効になる
  （spec 前提で許容済み。全クライアント再接続が必要）。

## D6. スコープと PRM の扱い

- **Decision**: Protected Resource Metadata の `scopes_supported` は現行どおり空配列とし、
  サーバー側の変更は `authorization_servers` の値（= 設定 issuer）だけが追随する現行実装を維持する。
- **Rationale**: AuthKit の AS メタデータは `openid / profile / email / offline_access` を広告し、
  スコープの要求はクライアントと AS の間で行われる。現行サーバーはスコープで認可判定をして
  おらず（検証は iss/aud/署名/exp）、002 から不変。リフレッシュトークンは AS の
  `grant_types_supported`（authorization_code / refresh_token）と `offline_access` スコープで
  クライアント側が扱う。
- **Alternatives considered**: `scopes_supported` に openid 等を列挙 → サーバーの認可セマンティクス
  変更になり本移行の範囲を超えるため却下。

## D7. サインアップの制限（登録 = 認可境界）

- **Decision**: AuthKit の公開サインアップは無効を原則とし、オーナーのアカウントも
  ダッシュボードから管理者作成する。新規ユーザーの追加は招待または管理者による作成に限る
  （FR-013）。やむを得ず公開サインアップで初期登録した場合は、無効化後に Users 一覧を確認し、
  未承認のアカウントを削除する（登録の窓が開いている間に第三者が先に登録すると、無効化後も
  そのアカウントが残り続けるため）。
- **Rationale**: サーバーはトークンの有効性（iss / aud / 署名 / exp）のみを検証し、スコープによる
  認可判定も記録の所有者判定（`sub` 照合）も行わない（D6）。この設計では「アカウントを取得できる者」
  がそのまま「全記録にアクセスできる者」になるため、登録経路の制限が実質的な認可境界になる。
  実質単一ユーザーの本サービスでは、登録をオーナーに限定するのが最も小さい統制である
  （PR #187 レビュー指摘への対応として追加）。
- **Alternatives considered**: `sub` と記録の所有者を照合する方式 → 記録モデル（004 のデータ構造）に
  所有者フィールドがなく、マルチユーザー化そのものが本移行の範囲を超えるため却下。
  将来マルチユーザー化する場合は、その機能の spec で所有者判定を要件化する。

## 未解決（NEEDS CLARIFICATION）

- なし。D3 の Discovery 可否は 2026-12-27 の実測で「引ける」と確定し（上記 D3）、
  AuthKit ドメインの実値は contracts §1 に記録済み。
