# セキュリティポリシー

wine_record は、ラベル写真からワインを記録するリモート MCP サーバーです（Node/TypeScript・Express + Streamable HTTP・Vercel ホスト・WorkOS AuthKit OAuth・Upstash Vector）。本書は、このリポジトリで実施しているセキュリティ対策の**索引**です。

## 脆弱性の報告

- このリポジトリは **GitHub Private Vulnerability Reporting** を有効にしています。脆弱性は **Security タブ →「Report a vulnerability」** から非公開で報告してください。
- 本リポジトリは public です。**脆弱性の詳細を公開 Issue・PR・ディスカッションに書かないでください。**
- 個人プロジェクトのため、対応はベストエフォートです。再現手順・影響範囲・該当箇所を添えていただけると助かります。

## 対象範囲

- 本番の公開エンドポイントは Vercel 上の `/mcp` と、ラベル画像の認証付き配信ルート `GET /images/<sha256>.<ext>` です。どちらも authless ではなく、OAuth で保護されています。リリースタグによるバージョン管理はしておらず、常に**最新の `main`** がサポート対象です。
- スコープ: 認証・認可、入力検証、シークレットの取り扱い、依存サプライチェーン、CI、インフラ（IaC）。

---

## 実施しているセキュリティ対策

### 1. 認証・認可（アプリ層 OAuth）

- `/mcp` は **WorkOS AuthKit の OAuth 2.0** で保護しています。Bearer アクセストークン（JWT）を `express-oauth2-jwt-bearer` で検証し、未認証・無効なトークンは処理へ進ませず `401`（`WWW-Authenticate` ヘッダ付き）で遮断します（fail-closed）。
- **RFC 9728**（Protected Resource Metadata）と **RFC 8707**（`resource` パラメータ）に対応し、claude.ai のリモートコネクタが HTTPS のみで接続できます。
- 認証ゲートが有効になるのは、`OAUTH_ISSUER_BASE_URL` と `OAUTH_AUDIENCE` の**両方を設定したとき**だけです（ローカル開発では無効）。
- 認可サーバー（WorkOS AuthKit）の設定はダッシュボード管理で、目標状態を `specs/005-workos-auth-migration/contracts/workos-target-state.md` に正本化し、メタデータ実測でドリフトを検知します。公開サインアップは無効化し、登録は招待／管理者作成のみに制限しています。

### 2. 入力検証・最小副作用

- 入力検証は **`validateRecordInput` に集約**しています（`name` は必須、`color` は必須だが `style` 指定時は省略可で style から導出、`*Terms` は当該 color の JSA 語彙にある値のみ、検証は `zod` スキーマ）。語彙にない値はサーバー側で拒否します。
- `record_wine` の `imageUrl` は、許可ベース URL（自前の認証付き配信ルート `/images`）配下の https のみを受理します（fail-closed）。
- ラベル画像（spec 008）は **Vercel Blob（private）** に保存し、公開 URL では取得できません。閲覧は認証付き配信ルート `GET /images/<sha256>.<ext>` か `get_label_image` 経由のみです。アップロードは、対象 pathname・形式・サイズに限定した短命（5 分）の署名付き URL への PUT、または `record_wine` の base64 入力（サーバーが Blob へ put）で行います。本番の Blob 接続は OIDC（`BLOB_STORE_ID`）で、長期トークンは発行されません。
- 書き込みを行うのは、明示的な承認を経て呼ぶ `record_wine`（Upstash Vector への upsert と、base64 画像の Blob への put）だけです。`preview_record`・`get_jsa_taxonomy`・`search_wines`・`get_label_image` は読み取り専用、`get_upload_url` は署名付き URL の発行のみで、それ自体は書き込みません（実際の書き込みはその URL への PUT）。

### 3. HTTP 層

- [Helmet](https://helmetjs.github.io/) でセキュアヘッダを既定で付与します（`app.use(helmet())`）。
- **レート制限**: `/mcp` と `GET /images/:file` に `express-rate-limit` で **100 リクエスト / 15 分**（IP 単位・インスタンス単位。共有ストアを使わないためカウンターはインスタンス間で共有されず、本番全体の上限ではない）を適用しています。
- 通信は HTTPS（Vercel）で、サーバーはステートレス（Streamable HTTP）です。

### 4. シークレット・資格情報の管理

- シークレット（Upstash トークンなど）は環境変数で管理します。値はログやエラーに出力せず、出すのはフィールド名のみです。
- `.env` は gitignore の対象です（コミットするのはテンプレートの `.env.example` のみ）。`*.tfvars` も gitignore します。
- Terraform 実行用の資格情報（`VERCEL_API_TOKEN`）は **HCP workspace の sensitive 環境変数**として管理します。**値をリポジトリ・tfvars・チャットに貼らないでください。**
- Upstash の接続情報は **Vercel の Upstash 統合が所有**します（トークンの自動ローテーションを壊さないよう、Terraform では管理しません）。
- リポジトリに機密値の literal を置きません（`git grep` で 0 件）。

### 5. シークレット漏洩の防止（GitHub）

- **Secret scanning** と **Push protection** を有効にしています（秘密を含む push をコミット時にブロックします）。
- **Dependabot alerts** と **Dependabot security updates** を有効にしています（既知の脆弱性に対して自動で修正 PR が作られます）。

### 6. 依存サプライチェーン

- **Dependabot version updates**（[`.github/dependabot.yml`](dependabot.yml)）で npm・GitHub Actions・Terraform の 3 エコシステムを更新します。グループ化（1 エコシステム = 1 PR）・`cooldown`（新リリースを一定期間待つ）・`labels: dependencies` を設定しています。
- **GitHub Actions は commit SHA で固定**します（リポジトリポリシー `sha_pinning_required`）。Dependabot は SHA とバージョンコメントを合わせて更新するため、pin の形式は保たれます。
- **pnpm** と `pnpm-lock.yaml` により、lockfile ベースで再現性のあるインストールを行います。
- **厳格な型付け**（`@tsconfig/strictest` + Vite+ の型チェック）により、型レベルの誤りを CI で検出します。

### 7. CI・変更管理

- **CI**（[`.github/workflows/ci.yml`](workflows/ci.yml)）は `permissions: contents: read`（最小権限）で動作し、`concurrency` で古いジョブをキャンセルしつつ、品質ゲート（`check`（format・lint・型チェック）・`test`・`build`）を push と PR で実行します。
- **pre-commit フック**（Vite+ の `.vite-hooks/` + `vp staged`）が、コミット時に `vp lint --fix` と `vp fmt` を適用します。
- **`main` は ruleset「default」（active）で保護**しています: `deletion`（削除禁止）・`non_fast_forward`（force push 禁止）・`required_linear_history`・`required_signatures`（署名済みコミット必須）・`pull_request`（PR 必須、squash のみ、レビュースレッド解決必須）・`code_quality`（warnings）・`copilot_code_review`。

### 8. インフラ（IaC）

- Vercel のプロジェクト設定を **Terraform で宣言的に管理**します（`iac/`）。State は **HCP Terraform（リモート・暗号化）** に置き、ローカルの state（`*.tfstate`）は gitignore します（認可サーバーは Terraform 管理外。上記 1 を参照）。
- **ドリフト検知**として、`terraform plan` を常に「0 changes」に保つことで、コンソールでの黙示的な手動変更を検知します（憲章 原則 VI）。
- Vercel エッジ層の Deployment Protection は**意図的に無効**（`none`）にし、保護の責務をアプリ層の OAuth に一本化しています（二重ゲートを避けるため）。

---

## 現状の制約・今後の強化候補

正直に記すため、**まだ強制（enforce）できていない／整備中**の項目を明記します。

- ruleset「default」に **必須ステータスチェックは含まれていません**（CI は実行されますが、通過がマージ条件として強制されてはいません）。
- **SAST は未整備**です。リポジトリ内に Semgrep などの設定ファイルや CI への配線はありません（Semgrep Guardian 連携はプラットフォーム側で別途動く可能性はありますが、リポジトリにコミットされた静的解析の構成は持ちません）。
- Secret scanning の **validity checks / non-provider patterns は無効**です（必要に応じて有効化を検討します）。

---

最終更新の日時は git 履歴を参照してください。本書の内容に誤りや齟齬を見つけた場合も、上記「脆弱性の報告」または通常の Issue / PR でお知らせください。
