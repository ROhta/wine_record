# 実装計画: 認可サーバーの WorkOS AuthKit への移行

**ブランチ**: `005-workos-auth-migration` | **日付**: 2026-12-07 | **仕様**: [spec.md](./spec.md)

**入力**: `/specs/005-workos-auth-migration/spec.md` の機能仕様

## 概要

認可サーバーを Auth0（共有テナント bingo-next、DCR 無効・接続元ごとの手動登録が前提）から
WorkOS AuthKit（wine-record 専用環境、CIMD + DCR 有効）へ移行し、任意の MCP クライアントが
「URL 登録 → ログイン → 同意」だけで接続できるようにする。サーバー側の変更は最小で、
既存の検証器（`express-oauth2-jwt-bearer`）は汎用 OIDC のため実質そのまま流用し、
ベンダー固有名（環境変数・関数名・ドキュメント）を汎用名へ改めるのがコード変更の中心。

技術的アプローチ（調査で確定。詳細は [research.md](./research.md)）:

- **段階移行（FR-009）**: Phase A「環境変数の汎用化のみ（値は Auth0 のまま）」→ Phase B「WorkOS
  staging 環境 + Vercel プレビューで検証」→ Phase C「本番切り替え（Vercel 本番 env の値を
  WorkOS production issuer へ）」→ Phase D「Auth0 資産の撤去」。各段階が独立にマージ・検証でき、
  Phase C までは env の値を戻すだけでロールバックできる。
- **検証器の検証ロジックは不変**: `createAuth0Verifier` は `auth({issuerBaseURL, audience})` の
  薄いラッパで issuer 非依存。原則として関数名を `createOAuthVerifier` へ改名するのみで、
  検証ロジック・401 挙動・Protected Resource Metadata 生成は変更しない（FR-004/005/006・原則 I）。
  唯一の例外として、AuthKit の Discovery から JWKS を引けない場合に限り、`auth(...)` の設定に
  `jwksUri` を追加してよい（D3）。これは検証ロジックを変えない設定追加であり、採用した場合は
  JWKS の取得可否を quickstart 手順 0 で、実トークンの署名検証を Phase B のプレビュー検証で
  それぞれ確認する。
- **環境変数の汎用化（D2）**: `AUTH0_ISSUER_BASE_URL` / `AUTH0_AUDIENCE` →
  `OAUTH_ISSUER_BASE_URL` / `OAUTH_AUDIENCE`。後方互換エイリアスは置かない（単一ユーザー・
  段階移行で切替は原子的。YAGNI・原則 V）。
- **WorkOS 側設定はダッシュボード管理 + 目標状態の文書化（D1）**: CIMD / DCR の有効化と
  Resource Indicator 登録を宣言管理できる手段が存在しない（公式 Terraform プロバイダなし、
  コミュニティ製は対象外）ため、目標状態を [contracts/workos-target-state.md](./contracts/workos-target-state.md)
  に正本として記録し、認可サーバーメタデータの実測でドリフトを機械検出する。憲章 原則 VI は
  MINOR 改定で例外条項を追加する（D1・複雑さの追跡）。
- **プレビュー検証（D4）**: WorkOS staging 環境に、Vercel のブランチプレビュー安定ドメイン
  （`wine-record-git-005-workos-auth-migration-rohta.vercel.app`）を Resource Indicator として
  登録し、Preview 環境変数（当該ブランチ限定）で issuer / audience を staging に向ける。

## 技術コンテキスト

**言語/バージョン**: TypeScript（Node.js 24・ESM・`@tsconfig/strictest`）。既存スタックに準拠

**主要な依存**: `express-oauth2-jwt-bearer`（検証器・変更なし）、`zod`（env 検証）。新規依存なし

**ストレージ**: 変更なし（Upstash Vector・ワイン記録データは移行対象外。FR-007 / SC-004）

**テスト**: vitest。`tests/unit/authConfig.test.ts` の改名追随と、PRM 生成・401 ゲートの既存テストが
改名後も緑であること（原則 II）。実トークン検証は実機 quickstart で担保（002 と同方針）

**対象プラットフォーム**: リモート MCP サーバー（Vercel・Express + Streamable HTTP）+
認可サーバー WorkOS AuthKit（ホスト型・`https://<環境名>.authkit.app`）

**プロジェクト種別**: 既存サーバーの認可差し替え（`src/config.ts`・`src/auth/`・env・ドキュメント・iac）

**性能目標**: 該当なし（認証経路のレイテンシ特性は 002 から不変）

**制約**: MCP 契約不変（FR-007）／401 + `WWW-Authenticate` の境界不変（FR-006）／
独自ドメイン前提にしない（FR-008）／WorkOS 固有概念に依存しない（FR-012）／無料枠内（SC-005）

**規模/範囲**: 実質単一ユーザー。WorkOS production + staging の 2 環境、Resource Indicator は
本番 1 件（+ staging のプレビュー用 1 件）

## 憲章チェック

*GATE: Phase 0 の調査前に通過しなければならない。Phase 1 の設計後に再チェックする。*

| 原則 | 評価 | 根拠 |
|---|---|---|
| I. MCP 契約の明確さ | ✅ 準拠 | 4 ツールの入出力・副作用は不変（FR-007）。変わるのは認可サーバーの発見経路（PRM の `authorization_servers`）のみで、これは契約の内部差し替えにあたる |
| II. テスト駆動 | ✅ **LIVE・厳守** | 改名は既存テスト（authConfig・PRM・ゲート）を先に新名へ追随させて失敗を確認してから実装する。名指しのテスト: env 両方設定/両方未設定/片方のみ（新名）、PRM の authorization_servers が設定 issuer を指すこと |
| III. 厳格な型安全 | ✅ 準拠 | `Config.auth` の型は不変。env 検証は既存 zod スキーマのキー改名のみ。`any` 不使用 |
| IV. 意味的近さと構造的近さの分離 | 該当なし | 検索機能に変更なし |
| V. 縦切り・YAGNI | ✅ 準拠 | Phase A（改名のみ）単体で「ベンダー名に依存しない設定」という価値が成立しマージ可能。エイリアス互換・WorkOS SDK 導入・Organizations 活用などの投機的一般化は入れない |
| VI. インフラのコード化（IaC） | ⚠️ **例外として正当化**（複雑さの追跡に記録） | WorkOS の MCP 関連設定（CIMD/DCR・Resource Indicator）は宣言管理の手段が存在しない（D1）。目標状態を contracts に正本化し、メタデータ実測でドリフト検出する代替統制を置く。憲章は MINOR 改定（1.2.0）で例外条項を追加する。Auth0 撤去は従来どおり Terraform 経由 |
| セキュリティ | ✅ 準拠 | シークレットは env（既存方針）。WorkOS API キーはサーバー実行時に不要（検証は JWKS 公開鍵のみ）ため新規シークレットを本番 env に追加しない。パスワードハッシュ等の資格情報は WorkOS が保持し、リポジトリ・ログに出ない。サーバーが所有者判定をしない代わりに、公開サインアップを無効としユーザーは招待または管理者作成に限ることで登録経路を認可境界とする（FR-013 / D7） |

**設計後の再評価**: Phase 1 後も不変。原則 VI の例外は D1 の代替統制（目標状態の正本 + メタデータ実測）で
補い、憲章改定 PR を実装と同一 PR スタックに含める。

## プロジェクト構成

### ドキュメント (この機能)

```text
specs/005-workos-auth-migration/
├── plan.md              # このファイル
├── research.md          # Phase 0（D1〜D7: IaC の扱い・env 改名・検証器流用・プレビュー構成・切替順序・スコープ・サインアップ制限）
├── data-model.md        # Phase 1（設定エンティティ・WorkOS 環境構成・トークン/PRM の期待形）
├── quickstart.md        # Phase 1（WorkOS 設定手順と段階別の検証手順）
├── contracts/
│   └── workos-target-state.md   # Phase 1（WorkOS 設定の目標状態＝収束オラクル＋PRM/AS メタデータの期待値）
└── tasks.md             # Phase 2（/speckit-tasks）
```

### ソースコード (リポジトリルート)

```text
src/
├── config.ts                    # 変更: AUTH0_ISSUER_BASE_URL/AUTH0_AUDIENCE → OAUTH_ISSUER_BASE_URL/OAUTH_AUDIENCE（検証・型は不変）
└── auth/
    ├── tokenVerifier.ts         # 変更: createAuth0Verifier → createOAuthVerifier へ改名（実装不変）。コメントの Auth0 表記を汎用化
    ├── protectedResourceMetadata.ts  # 変更なし（コメントの Auth0 表記のみ汎用化を検討）
    └── wwwAuthenticate.ts       # 変更なし

tests/
└── unit/
    └── authConfig.test.ts       # 変更: 新 env 名へ追随（テスト先行・原則 II）

.env.example                     # 変更: 新 env 名と WorkOS 前提の説明に更新
docs/guide/
├── connect-claude.md            # 変更: env 名・接続手順を「任意のクライアント + WorkOS ログイン」に更新（FR-011）
└── getting-started.md           # 変更: AUTH0_* 言及があれば追随

iac/
├── auth0.tf                     # Phase D: wine-record 用 auth0_resource_server / auth0_client を撤去（prevent_destroy の解除を含む）
├── imports.tf                   # Phase D: 対象 import ブロックを撤去
└── README.md                    # 変更: Auth0 節を撤去済みに更新し、WorkOS は対象外（ダッシュボード管理）である旨を明記
```

**構造の決定**: 既存の「config（env 検証）→ auth（検証器・PRM）→ server（ゲート）」の依存注入構造を
そのまま使い、変更はキー名・関数名・文言に限定する。新規モジュールは作らない（原則 V）。

## 複雑さの追跡

| 違反 | なぜ必要か | より単純な代替案を却下した理由 |
|---|---|---|
| 原則 VI（IaC）: WorkOS の MCP 関連設定を Terraform で宣言管理しない | CIMD / DCR の有効化と Resource Indicator 登録を扱える Terraform プロバイダが存在しない。公式プロバイダはなく、コミュニティ製 `osodevops/workos` も対象は Organizations / Users / Roles 等で、MCP 設定は含まない。その実験的 AuthKit 設定リソースは未公開のダッシュボード GraphQL API 依存で対象項目も違う（D1） | 「ダッシュボードで設定して終わり」は 002 の再現不能問題を繰り返すため却下。目標状態を contracts に正本として記録し、AS メタデータの実測（`registration_endpoint` の存在・`client_id_metadata_document_supported`）でドリフトを機械検出する代替統制を必須とする。憲章 原則 VI に例外条項を追加する MINOR 改定（1.2.0）を本機能に含める |
