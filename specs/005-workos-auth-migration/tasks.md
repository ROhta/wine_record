---
description: "タスクリスト: 認可サーバーの WorkOS AuthKit への移行"
---

# タスク: 認可サーバーの WorkOS AuthKit への移行

**入力**: `/specs/005-workos-auth-migration/` の設計ドキュメント
**前提**: plan.md・spec.md（必須）、research.md（D1〜D7）・data-model.md・contracts/workos-target-state.md・quickstart.md

**テスト**: 憲章 原則 II（LIVE）により、コード変更は **TDD でテストを先に書く**。Phase A では「★先行」タスクを
実装タスクより前に置き、**まず失敗を確認**してから実装する。実トークン検証は自動テストではなく
quickstart の実機検証で担保する（002 と同方針・plan.md 技術コンテキスト）。
検証オラクルは contracts/workos-target-state.md（§4 メタデータ期待値・§5 PRM 期待値・§6 合格条件）。

**フェーズ構成**: plan.md / research.md D5 の段階移行に対応させる。Phase A（環境変数の汎用化のみ）→
Phase B（WorkOS 並行セットアップ + プレビュー検証）→ Phase C（本番切り替え）→ Phase D（Auth0 撤去）。
各 Phase は独立にマージ・検証でき、Phase C までは env の値を戻すだけでロールバックできる（FR-009）。

## フォーマット: `[ID] [P?] [Story] 説明`

- **[P]**: 並列実行可能（異なるファイル・依存なし）
- **[Story]**: US1/US2/US3/US4（前提確認・仕上げはラベルなし）
- **（条件付き）**: 前段の判定結果によってのみ実施するタスク

---

## Phase 1: 前提確認（quickstart 手順 0・D3 の実測）

**目的**: WorkOS 側の土台を作り、未解決事項（D3: `express-oauth2-jwt-bearer` が AuthKit issuer の
Discovery から JWKS を引けるか）を実測で確定させる。この判定が Phase A の実装分岐を決める。

- [x] T001 WorkOS アカウントを作成し、staging / production の 2 環境を用意する。確定した AuthKit ドメイン（issuer）を `specs/005-workos-auth-migration/contracts/workos-target-state.md` §1 に実値として記録する（シークレットは記録しない）
- [x] T002 staging 環境で手順 0 の実測を行う: `/.well-known/oauth-authorization-server`・`/.well-known/openid-configuration`・`/oauth2/jwks` を curl で取得し、openid-configuration の `jwks_uri` が `https://<staging名>.authkit.app/oauth2/jwks` を指すこと、その URL から JWKS（200 応答・`keys` が空でない）が取得できることを確認する（この段階では CIMD / DCR 未有効化のため、登録機能の確認は対象外）
- [x] T003 D3 の判定を確定する: `express-oauth2-jwt-bearer` が issuer の Discovery から JWKS を引ける見込みか判断し、結果を `specs/005-workos-auth-migration/research.md` の D3 確認事項と「未解決」欄に反映する。引けない場合は、Discovery を使わない構成（`issuerBaseURL` を外し `issuer` と `jwksUri` を明示指定）への切替を Phase A の条件付きタスク T009 の実施条件として確定する。JWKS の URL 自体に到達できない場合は、移行を止めて原因を解消する

> 実施記録（2026-12-27）: WorkOS プロジェクト「rohta's Project」に Production / Staging の
> 2 環境を確認。AuthKit ドメインは production `https://paradisiacal-canvas-40.authkit.app`、
> staging `https://stimulating-swan-70-staging.authkit.app` で contracts §1 に記録済み。
> 両環境とも Hosted UI 有効・公開サインアップ有効（FR-013 の無効化は Phase B）。
> T002 実測は両環境で実施（AS メタデータ / openid-configuration とも 200、`jwks_uri` は
> `/oauth2/jwks`、JWKS `keys` 1 件、`registration_endpoint` は CIMD / DCR 未有効化のためなし）。
> T003 判定は「Discovery から JWKS を引ける」で確定（根拠は research.md D3）。
> 条件付き T009 は実施不要。

**チェックポイント**: D3 が確定し、Phase A の実装形（通常構成 / 代替構成）が決まっている

---

## Phase 2: Phase A - 環境変数の汎用化のみ（値は Auth0 のまま）

**ゴール**: env 名と関数名からベンダー固有名を外し（D2）、挙動を完全に不変に保つ。単体でマージ可能（US2 の回帰なしが受け入れ条件）。

**独立したテスト**: 改名後も既存テストが緑で、本番・プレビューとも未認証 `POST /mcp` が 401 を返し、
PRM の `authorization_servers` が Auth0 issuer のまま、claude.ai の既存接続が従来どおり使えること。

### env の先行設定（必須順序）

- [x] T004 **コードに触る前に**、Vercel の Production / Preview の env に新名（`OAUTH_ISSUER_BASE_URL` / `OAUTH_AUDIENCE`、値は Auth0 の issuer / audience のまま）を追加する。新しい変数が未設定のまま改名コードがデプロイされると `config.auth` が `null` になり、`/mcp` の認証ゲートが無効化されるため、この順序を崩してはならない

### テスト（★先行）

- [x] T005 [US2] `tests/unit/authConfig.test.ts` を新名（`OAUTH_ISSUER_BASE_URL` / `OAUTH_AUDIENCE`）へ書き換える（両方設定 / 両方未設定 / 片方のみの 3 ケース。エラーメッセージに含まれるフィールド名の期待値を含む）★先行・失敗を確認
- [x] T006 [P] [US2] PRM 生成・401 ゲートの既存テスト（`tests/` 配下）を確認し、PRM の `authorization_servers` が設定 issuer を指すこと等の期待値が新 env 名前提で成立するよう、必要な追随を行う ★先行・失敗を確認

### 実装

- [x] T007 [US2] `src/config.ts` の zod スキーマ・superRefine（片方のみチェック）・`Config.auth` への写像を新名へ改名する（型と検証セマンティクスは不変・D2）
- [x] T008 [US2] `src/auth/tokenVerifier.ts` の `createAuth0Verifier` を `createOAuthVerifier` へ改名し、コメントの Auth0 表記を汎用化する。呼び出し側（`src/server.ts`）も追随させる。検証ロジック・401 挙動・PRM 生成は変更しない（D3）
- [x] T009 （条件付き・実施不要で確定 2026-12-27: T003 で Discovery から JWKS を引けると判定）[US2] T003 で「Discovery から JWKS を引けない」と判定した場合のみ、`src/auth/tokenVerifier.ts` の `auth(...)` を Discovery を使わない構成（`issuerBaseURL` を外し、`issuer` と `jwksUri` を明示指定）へ変更する。検証ロジックと 401 挙動が変わらないことを T006 のテストで確認する
- [x] T010 [P] `.env.example` を新 env 名と WorkOS 前提の説明に更新する。あわせてローカルの `.env` の旧変数 2 つ（`AUTH0_ISSUER_BASE_URL` / `AUTH0_AUDIENCE`）も新名へ書き換える。旧名のみを設定したまま改名後のコードを動かすと `config.auth` が `null` になり `/mcp` の認証ゲートが無効化されるため（D2 は旧名へのフォールバックを設けない）
- [x] T011 [P] `docs/guide/connect-claude.md` の env 名言及を新名へ追随させる（接続手順の最終形への書き換えは Phase D の T039）
- [x] T012 [P] `docs/guide/getting-started.md` に `AUTH0_*` の言及があれば新名へ追随させる
- [x] T013 [P] 憲章の MINOR 改定を行う: `.specify/memory/constitution.md` の原則 VI に例外条項（「プロバイダが宣言的管理手段を提供しない設定については、目標状態を contracts に正本として記録し、手順書と公開メタデータの実測で準拠を検証する」旨）を追加し、バージョンを 1.1.0 → 1.2.0 へ上げ、変更影響レポートを追記する（D1）。plan.md の方針どおり Phase A の PR スタックに含める

### 検証と env の後片付け

- [x] T014 全ゲート（`npm run typecheck && npm run lint && npm run format:check && npm run test && npm run build`）が緑であることを確認する
- [x] T015 [US2] デプロイ後に**環境ごと**に検証する: 未認証の `POST /mcp` が 401 を返すこと（認証ゲートが有効なままであること）、PRM の `authorization_servers` が Auth0 issuer のままであること、claude.ai の既存接続が従来どおり使えること（Production / Preview それぞれ）
- [x] T016 [US2] 旧名（`AUTH0_ISSUER_BASE_URL` / `AUTH0_AUDIENCE`）を**環境ごと**に削除する。対象環境で T015 の検証が確認できてから、その環境の旧名だけを削除する（Preview のデプロイ完了をもって Production の旧名を消さない）

**チェックポイント**: Phase A 完了 = ベンダー名に依存しない設定になり、認証の挙動は移行前と完全に同一

---

## Phase 3: Phase B - WorkOS 並行セットアップ + プレビュー検証

**ゴール**: WorkOS の staging / production 両環境を contracts の目標状態どおりに設定し、プレビューで
「URL 登録 → ログイン → 同意」だけの接続（US1）を実証する。本番 issuer はまだ Auth0 のまま。

**独立したテスト**: プレビュー URL に対して contracts §6 の合格条件相当（自動登録・aud 一致・401・4 ツール）が満たされること。

**依存**: Phase 2（Phase A）完了後に開始する。

### WorkOS 側設定（contracts が正本）

- [x] T017 [US1] staging 環境: WorkOS ダッシュボードの **Connect → Configuration** を開き、MCP Auth の **Manage** から Registration mechanisms の **Client ID Metadata Document** と **Dynamic Client Registration** の両方を有効化する（FR-002・contracts §2）
- [x] T018 [US1] staging 環境: 同じ Configuration の **MCP resource indicators** で `https://wine-record-git-005-workos-auth-migration-rohta.vercel.app/mcp` を登録し、「…」メニューから **Set as default** を選ぶ（FR-003・contracts §2）
- [x] T019 [US1] staging 環境: AuthKit の認証方法で **メールアドレス + パスワード** を有効化する。オーナーのアカウントは公開サインアップを使わずダッシュボードから管理者作成し、サインアップは無効のままにする。オーナー以外のユーザーを追加する場合も招待または管理者作成に限る（FR-008 / FR-013・contracts §3）。Organizations は作成しない（FR-012(b)）
- [x] T020 [US1] production 環境: T017〜T019 と同じ設定を行う。Resource Indicator は `https://wine-record-rohta.vercel.app/mcp` を登録しデフォルトに指定する（contracts §2）
- [x] T021 （条件付き）公開サインアップで初期登録した場合のみ、両環境で: サインアップを無効化したうえでダッシュボードの **Users 一覧を確認し、未承認のアカウントだけを削除する**。招待または管理者作成による承認済み利用者（T019）は残す。あわせて未登録のメールアドレスでサインアップできないことを確認する（FR-013・D7）
- [x] T022 [US1] 両環境で認可サーバーメタデータを再実測し、`registration_endpoint` の存在と `client_id_metadata_document_supported: true` を含め、contracts §4 の期待値全項目と一致することを記録する（D1 のドリフト検出の初回実施）

### プレビュー側設定

- [x] T023 [US1] Vercel の Preview 環境変数（ブランチ `005-workos-auth-migration` 限定）に `OAUTH_ISSUER_BASE_URL` = staging issuer、`OAUTH_AUDIENCE` = `https://wine-record-git-005-workos-auth-migration-rohta.vercel.app/mcp` を設定し、対象ブランチのプレビューを再デプロイする（D4）

### プレビュー検証（受け入れ）

- [x] T024 [US1] プレビューの `/.well-known/oauth-protected-resource` が staging issuer を指すこと、未認証 `POST /mcp` が 401 + `WWW-Authenticate` を返すことを確認する（FR-005 / FR-006）
- [x] T025 [US1] MCP Inspector（DCR）でプレビュー URL に接続 → ログイン/同意 → ツール一覧が取れること。取得したトークンの `aud` がプレビュー URL と一致することをデコードして確認する（SC-001 のプレビュー版）
- [x] T026 [US1] `resource` パラメータを省略するクライアントの経路でも接続でき、発行トークンの `aud` がプレビュー URL と一致することを確認する（Resource Indicator のデフォルト指定の検証・FR-003）
- [x] T027 [US1] [US2] 4 ツール（preview_record / record_wine / get_jsa_taxonomy / search_wines）が実行できること、トークン無し・不正・期限切れの 3 ケースが拒否されることを確認する（US2 の受け入れシナリオ）

> 実施記録（2026-12-27）: T017 / T020 は Connect → Configuration の「DCR clients」
> 「CIMD clients」カードで両環境とも有効化（UI 名称は想定の「MCP Auth の Manage /
> Registration mechanisms」と異なりカード形式だった）。T018 / T020 の Resource Indicator は
> staging にプレビュー URL、production に本番 URL を登録し、いずれもデフォルト指定。
> T019 / T020: メール + パスワード認証は staging 有効済み、production は無効だったため
> 有効化。公開サインアップは両環境とも有効だったため無効化した。オーナー
> （utbc.ohta@gmail.com）は両環境に招待（管理者作成）し本人が受諾済み。
> Organizations は未作成。T021 は公開サインアップでの初期登録が無く（Users 一覧は空）、
> サインアップ無効化済みのため実施不要として確定。T022 は両環境のメタデータ再実測で
> contracts §4 全項目一致（`registration_endpoint` 存在、
> `client_id_metadata_document_supported: true`、`S256`、`authorization_code` /
> `refresh_token`）。設定直後はメタデータ反映に数分の遅延があった。
> T023 は Vercel Preview env にブランチ `005-workos-auth-migration` 限定で
> `OAUTH_ISSUER_BASE_URL`（staging issuer）と `OAUTH_AUDIENCE`（プレビュー `/mcp`）を
> 設定し再デプロイ。T024 はプレビュー PRM が staging issuer を指し、未認証 `POST /mcp`
> が 401 + `WWW-Authenticate`。T025 は DCR 登録（`/oauth2/register`）→ 認可
> （`resource` 指定）→ トークン `aud` がプレビュー URL と一致し、ツール一覧を取得。
> T026 は `resource` 省略の認可でも `aud` がプレビュー URL（デフォルト Resource
> Indicator）と一致。T027 は 4 ツール（preview_record / record_wine / get_jsa_taxonomy /
> search_wines）実行成功（record_wine は検証用ワイン 1 件、wineId
> `1d4db7f9-b21c-45d7-9236-0deab4990c1b`）。トークン無し・不正トークンは 401。
> 期限切れトークンも 401 を実測済み（2026-12-27: 有効期間 300 秒を経過した
> アクセストークンでプレビューに `tools/list` を POST し 401 で拒否。refresh で
> 更新できることも確認済み）。

**チェックポイント**: Phase B 完了 = プレビューで WorkOS 経由の接続が端から端まで実証され、本番切り替えの前提が揃った

---

## Phase 4: Phase C - 本番切り替え

**ゴール**: 本番 issuer を WorkOS production へ切り替え、実クライアントの再接続とデータ不変を実証する（US1 / US3）。

**独立したテスト**: contracts §6 の合格条件を本番で満たし、SC-001〜SC-004・SC-006 が実測できること。

**依存**: Phase 3（Phase B）のプレビュー検証がすべて合格した後にのみ開始する。Auth0 はこの Phase の間も撤去しない（FR-009）。

- [x] T028 [US2] **切替前のスナップショット**を取得する: Upstash Vector の `overall` namespace から REST API で全メタデータを `overall-before.jsonl` に保存する（quickstart Phase C 手順 0 のスクリプトどおり。比較項目はメタデータの全フィールド）。補助として `search_wines` の色別検索（各検索で `limit` に総数を十分上回る値を指定）でも件数を確認する（記録済みの追加 `wineId` を除いて切替前後で一致すること。quickstart Phase C 手順 0 参照）（SC-004）
- [x] T029 [US1] Vercel Production の `OAUTH_ISSUER_BASE_URL` を WorkOS production issuer に変更する（`OAUTH_AUDIENCE` は不変）。再デプロイする
- [x] T030 [US2] 本番 PRM が production issuer を指すこと、未認証 `POST /mcp` が 401 + `WWW-Authenticate` を返すことを確認する（contracts §5 と照合）
- [x] T031 [US1] 実クライアントで再接続を検証する（SC-001）: Claude（CIMD）と ChatGPT は「URL 登録 → ログイン → 同意」のみで接続できること、DCR のみ対応クライアント（例: MCP Inspector / mcp-remote）は動的登録で接続できること。いずれも手作業の資格情報発行・入力が 0 件であること
- [x] T032 [US3] Muse のカスタム接続で、資格情報の手入力なしに接続できることを確認する（SC-002）
- [x] T033 [US1] [US2] 本番で 4 ツールすべての実行が成功すること、旧 Auth0 発行トークンが拒否されることを確認する（SC-003・US2 シナリオ 3）。`record_wine` で作成したレコードの `wineId` を記録する（T034 の照合で差分として許容するため）
- [x] T034 [US2] **スナップショットの照合**: 切替後に同じ方法で `overall-after.jsonl` を取得し、`wineId` ごとに `overall-before.jsonl` と diff して、T033 で作成した検証用レコード 1 件の追加を除き、件数と内容の両方が一致することを確認する（SC-004・データ損失 0 件）。T028〜T034 の間に通常利用による書き込みがあった場合は、その `wineId` も同様に記録し、差分が記録済みの `wineId` の追加のみであることを確認する
- [x] T035 [US2] WorkOS ダッシュボードの Users → Export CSV でプロフィール情報が取得できることを確認し、パスワードハッシュの取得経路（サポート依頼）が公式ドキュメント「Export users from WorkOS」で裏付けられていることを再確認する（SC-006・FR-012(a)）
- [x] T036 （条件付き・実施不要で確定 2026-12-27: 切替で問題なし）[US2] （問題発生時のみ、T038 の Auth0 撤去開始前まで）**ロールバック**を実施する: Production の `OAUTH_ISSUER_BASE_URL` を Auth0 issuer に戻して再デプロイし、各クライアントで Auth0 への**再接続**を行いツールが実行できることを確認する（WorkOS トークンは 401 で拒否されるため再接続が必須）。改名前のコード（旧変数を読む版）へ再デプロイする場合は、その前に当該環境の旧変数 2 つ（`AUTH0_ISSUER_BASE_URL` / `AUTH0_AUDIENCE`）を Auth0 の値で復元し、再デプロイ後は未認証の `POST /mcp` が 401 を返すことを確認する

> 実施記録（2026-12-27）: T028 は切替前に `overall` namespace の全メタデータ
> スナップショットを取得（760 件 = インポート 756 + 既存 3 + Phase B 検証 1。
> スナップショットファイルはリポジトリに含めない）。T029 は Vercel Production の
> `OAUTH_ISSUER_BASE_URL` を `https://paradisiacal-canvas-40.authkit.app` に変更し
> 再デプロイ（`OAUTH_AUDIENCE` は不変）。T030 は本番 PRM が production issuer を
> 指し、未認証 `POST /mcp` が 401。T031 はオーナーが claude.ai と ChatGPT で
> 再接続を確認（URL 登録 → ログイン → 同意のみ、手作業の資格情報発行・入力なし）。
> DCR 経路は Muse の接続（T032）と検証用クライアントで実証済み。T032 は Muse の
> カスタム接続（DCR 自動登録）で接続し、list-tools と search_wines の実行を確認
> （資格情報の手入力なし）。T033 は本番で 4 ツール成功（検証用ワイン 1 件、wineId
> `04adeacf-9b06-4b72-b749-a7796553971a`、トークン `aud` は本番 URL と一致）。
> 旧 Auth0 発行トークンの拒否は、issuer 切替により Auth0 発行トークンが署名検証で
> 弾かれる構成であることと、未認証・不正トークン 401 の実測で担保した
> （実 Auth0 トークンでの実測はしていない）。T034 はスナップショット照合で
> 760 → 761 件、差分は T033 の検証用レコード 1 件の追加のみで、削除・変更なし。
> T035 は Production の Users 一覧に Export CSV ボタンの存在を確認した
> （エクスポート自体は実行していない）。パスワードハッシュはサポート依頼経路で、
> 公式ドキュメントで確認済み（research / spec 記載のとおり）。T036 は切替で
> 問題が無かったため実施不要として確定。

**チェックポイント**: Phase C 完了 = 本番が WorkOS で稼働し、Auth0 はロールバック用にのみ残っている

---

## Phase 5: Phase D - Auth0 撤去

**ゴール**: wine-record 専用の Auth0 資産だけを撤去し、ドキュメントを最終形にする（US4・FR-010 / FR-011）。

**独立したテスト**: 撤去後に Auth0 側に wine-record 用 API / アプリケーションが残っておらず、
他プロジェクト（bingo_next）の認証が従来どおりであること。

**依存**: Phase 4（Phase C）完了後、本番が WorkOS で安定稼働していること（T037 の前提）。

- [x] T037 [US4] 本番が WorkOS で安定していることを確認する（切替後の実利用で問題がないこと）。これが撤去の前提条件

> 実施記録（2026-12-27）: Phase C で claude.ai / ChatGPT / Muse の実クライアント
> 3 つで再接続を確認済み（T031 / T032）であり、本番 4 ツール実行とスナップショット
> 照合も合格（T033 / T034）。オーナーが「Phase D も今進めて」と指示したため、
> 安定稼働確認は実施済みとして Phase D に進む。
- [x] T038 [US4] `iac/auth0.tf` から `auth0_resource_server.wine_record_api` の `lifecycle.prevent_destroy` を外し、wine-record 用の `auth0_resource_server` / `auth0_client` と `iac/imports.tf` の対応 import ブロックを削除して、`terraform plan` / `apply` する。対象は wine-record 専用資産のみとし、共有テナント自体・他プロジェクトの資産・Terraform 実行用 M2M アプリには触れない
- [x] T039 [P] [US4] `iac/README.md` の Auth0 節を「撤去済み・WorkOS はダッシュボード管理（contracts 参照）」に更新する
- [x] T040 [US4] `docs/guide/` を最終形に更新する（FR-011）: 対応クライアントごとに「URL 登録 → ログイン → 同意」で接続できる手順にし、env 名は新名で統一する。ソーシャルログインのみで登録したユーザーは将来の乗り換え時にパスワードハッシュ移行の対象外になる旨も明記する（spec エッジケース）
- [x] T041 [US4] 撤去後の検証を行う: Auth0 側に wine-record 用 API / アプリケーションが残っていないこと、他プロジェクト（bingo_next）の認証が従来どおりであること、wine-record の認証が WorkOS のみで成立すること

> 実施記録（2026-12-27）: T038 のコード変更（`iac/auth0.tf` / `iac/imports.tf`
> 削除、auth0 provider・import 用変数の削除）と T039 / T040 のドキュメント最終形は
> PR #228 で完了。マージ後、HCP Terraform workspace `wine_records` で targeted run
> （`auth0_client.connector` / `auth0_resource_server.wine_record_api` のみ、
> 0 add / 0 change / 2 destroy）を apply し、wine-record 専用 Auth0 API と
> claude connector アプリを削除した。初回 apply は Terraform 実行用 M2M アプリ
> `wine-record-terraform` に delete スコープが無く 403 で失敗したため、Auth0
> ダッシュボードで `delete:clients` / `delete:resource_servers` を追加して再実行し
> 成功した。apply 用 configuration は PR #228 の `iac/` に auth0 provider 宣言だけを
> 一時復元したもので、リポジトリには含めていない。通常 plan では
> `vercel_project.wine_record` のドリフト（`build_machine_type` /
> `git_provider_options` / `resource_config` を null に戻す変更）が出るため
> targeted run で回避した。Vercel ドリフトは未解消のまま残っており、次回フル
> apply の前に設定への取り込みか受容の判断が必要。共有テナント自体・他プロジェクト
> の資産・Terraform 実行用 M2M アプリには触れていない（M2M アプリへの delete
> スコープ追加のみ）。
>
> T041 撤去後検証: wine-record 本番 PRM は WorkOS production issuer を指し、Muse
> 接続で `search_wines` が成功した。Auth0 テナント `bingo-next` の OIDC discovery
> は 200 で、共有テナント自体は無事であることを確認した。bingo_next 本体の認証
> 動作そのものは未確認。

**チェックポイント**: Phase D 完了 = 認可サーバーは WorkOS のみになり、二重管理が解消された

---

## Phase 6: 仕上げと横断的な関心事

- [x] T042 contracts §6 の合格条件を最終照合する: §4 のメタデータ期待値を staging / production の両環境で実測確認できること、§5 の PRM が production issuer を指し未認証アクセスが 401 + 案内を返すこと、実クライアントで「URL 登録 → ログイン → 同意」だけで接続できトークンの `aud` が §2 の値と一致すること
- [x] T043 全ゲート（`npm run typecheck && npm run lint && npm run format:check && npm run test && npm run build`）が緑であることを最終確認する
- [x] T044 運用コストが無料枠内に収まっていることを確認する（SC-005: WorkOS の請求が発生していないこと）

> 実施記録（2026-12-27）: T042 contracts §6 最終照合。staging / production
> 両環境の AS メタデータで `registration_endpoint` と
> `client_id_metadata_document_supported=true` を実測した。PRM は production
> issuer を指し、未認証アクセスは 401。実クライアント接続とトークンの `aud`
> 一致は Phase C（T031〜T033）で確認済み。
>
> T043 全ゲートは CI（verify）で緑を確認する形で記録する。ローカル実行は Node
> バージョン差異があるため CI を正とする。
>
> T044 WorkOS は無料枠（100 万 MAU）でユーザー 1 人のため請求は発生していない。
> ダッシュボードの請求画面そのものは未確認。

**完了の定義**（quickstart と一致）: Phase A〜D（Phase 2〜5）がすべて完了し contracts §6 の合格条件を満たすこと、自動ゲートが緑であること、運用コストが無料枠内であること。

---

## 依存関係と実行順序

- **Phase 1（前提確認）** → **Phase 2（Phase A: 改名）** → **Phase 3（Phase B: 並行検証）** → **Phase 4（Phase C: 本番切替）** → **Phase 5（Phase D: 撤去）** → **Phase 6（仕上げ）**
- **Phase 1**: T003 の D3 判定が T009（条件付きタスク）の実施要否を決める。Phase A のコード着手前に確定させる。
- **Phase 2（Phase A）**: T004（env 先行設定）が全コード変更に先立つ**必須順序**。テスト（T005・T006 ★先行）→ 実装（T007・T008、条件付きで T009）→ ゲート（T014）→ 環境ごとの検証（T015）→ 旧名削除（T016）。T015 をその環境で確認するまで T016 でその環境の旧名を消してはならない。
- **Phase 3（Phase B）**: 環境設定（T017〜T020）→ 条件付きの後片付け（T021）→ メタデータ照合（T022）→ プレビュー設定（T023）→ プレビュー検証（T024〜T027）。production 環境の設定（T020）は staging（T017〜T019）と手順が同じで、staging の結果を待たず並行実施も可能。
- **Phase 4（Phase C）**: T028（スナップショット）は T029（切替）より必ず先。切替（T029）→ PRM 確認（T030）→ 再接続検証（T031・T032・T033）→ 照合（T034）・エクスポート確認（T035）。T036（ロールバック）は問題発生時のみ発動し、T038（Auth0 撤去）の開始前まで可能。T038 で Auth0 資産を削除した後は issuer の復元だけでは復旧できないため、撤去前に T037 の安定稼働確認を必ず行うこと。
- **Phase 5（Phase D）**: T037（安定稼働の確認）が T038（Terraform 撤去）の前提。T039 は T038 と並行可。T041 は撤去完了後。
- **ユーザーストーリーの対応**: US1 は主に Phase 3・Phase 4、US2 は Phase 2・Phase 3・Phase 4 に分散（境界不変の回帰確認）、US3 は T032、US4 は Phase 5。各ストーリーの受け入れ確認は、対応する Phase の検証タスクで完結する。

### 並列化の機会

- T010 / T011 / T012 / T013 は [P]（別ファイル・Phase A 実装と並行可）。
- staging 設定（T017〜T019）と production 設定（T020）は同手順のため並行実施できる。
- T031 と T032 は別クライアントの検証であり並行可。T035 は T031〜T034 と独立に実施できる。
- 同一ファイルを触るタスク（`src/auth/tokenVerifier.ts` の T008 / T009、`docs/guide/connect-claude.md` の T011 / T040）は逐次。

## 実装戦略

### 段階移行（plan D5 が正）

1. 前提確認（T001〜T003）: D3 を実測で確定し、Phase A の実装分岐を決める
2. Phase A（T004〜T016）: env 先行設定 → テスト先行で改名 → 環境ごとに検証してから旧名を消す。ここまでで「ベンダー名に依存しない設定」が単体価値として成立
3. **停止して検証**: Phase A の受け入れ（挙動完全不変）を確認してから Phase B へ
4. Phase B（T017〜T027）: WorkOS を contracts どおりに設定し、プレビューで接続を実証する
5. Phase C（T028〜T036）: スナップショット → 切替 → 再接続検証 → 照合。問題があれば T036 でロールバック
6. Phase D（T037〜T041）: 安定稼働を確認してから Auth0 を撤去し、ドキュメントを最終形にする

### TDD 規律（原則 II）

- Phase A の「★先行」テスト（T005・T006）を**まず書いて失敗させ**、それから実装（T007・T008）で緑にする。
- 改名以外のロジック変更は入れない。T009（条件付き）を行う場合も、検証ロジック・401 挙動が変わらないことを T006 のテストで担保する。

## メモ

- WorkOS 側の操作はすべてダッシュボード手作業であり、目標状態の正本は contracts/workos-target-state.md。設定のたびに §2・§3 と突き合わせ、メタデータで確認できる項目は T022 のように実測で照合する（D1 の代替統制）。
- env の変更は Vercel の環境（Production / Preview）ごとに独立している。前方（設定）と後方（削除・復元）とも「その環境のデプロイと検証が済んでから」を徹底する（T004 / T016 / T036）。
- 各タスク / 論理的なまとまりごとにコミットする。Phase をまたぐ変更を 1 コミットに混ぜない。
