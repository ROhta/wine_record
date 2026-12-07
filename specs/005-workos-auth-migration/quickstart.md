# クイックスタート / 検証ガイド: 認可サーバーの WorkOS AuthKit への移行

段階移行（research.md D5）の実施手順と検証。目標状態は
[contracts/workos-target-state.md](./contracts/workos-target-state.md)、設計は
[plan.md](./plan.md) / [research.md](./research.md)。
WorkOS 側の操作は公式ガイド（AuthKit MCP: https://workos.com/docs/authkit/mcp ）に基づく。

## 手順 0. 前提確認（Discovery / JWKS の実測・D3）

WorkOS アカウント作成後、staging 環境の AuthKit ドメインで次を確認する。
この段階では CIMD / DCR は未有効化のため、確認対象は Discovery と JWKS のみとする
（`registration_endpoint` 等の登録機能の確認は Phase B の有効化後に行う）:

```sh
curl -s https://<staging名>.authkit.app/.well-known/oauth-authorization-server | jq .
curl -s https://<staging名>.authkit.app/.well-known/openid-configuration | jq .
curl -s https://<staging名>.authkit.app/oauth2/jwks | jq .
```

- openid-configuration の `jwks_uri` が `https://<staging名>.authkit.app/oauth2/jwks` を指し、
  その URL から実際に JWKS（200 応答・`keys` が空でない）が取得できること。
- `express-oauth2-jwt-bearer` が issuer の Discovery から JWKS を引ける見込みであること。
  引けない場合は実装フェーズで、Discovery を使わない構成（`issuerBaseURL` を外し、`issuer` と
  `jwksUri` を明示指定する）へ切り替える（research.md D3 / plan.md）。なお JWKS の URL 自体に
  到達できない場合は明示指定でも解決しないため、その場合は移行を止めて原因を解消する。
  実トークンの署名検証まで通す確認は Phase B のプレビュー検証（E2E）で行う。

## Phase A. 環境変数の汎用化のみ（値は Auth0 のまま）

0. **【必須・実施順序】env を先に設定する**: 改名コードの push / マージは Vercel の自動デプロイを
   起こす。新しい変数が未設定のデプロイでは `config.auth` が `null` になり、`/mcp` の認証ゲートが
   無効化されてしまう（無認証で通る）。そのため、コードに触る前に Vercel の Production / Preview
   へ新名（`OAUTH_ISSUER_BASE_URL` / `OAUTH_AUDIENCE`、値は Auth0 の issuer / audience のまま）を
   追加しておくこと。ローカルの `.env` の旧変数 2 つも新名へ書き換えること。旧名のみを設定した
   まま改名後のコードを動かすと `config.auth` が `null` になり `/mcp` の認証ゲートが無効化される
   （D2 は旧名へのフォールバックを設けない）。
1. **テスト先行（原則 II）**: `tests/unit/authConfig.test.ts` を新名
   （`OAUTH_ISSUER_BASE_URL` / `OAUTH_AUDIENCE`）へ書き換え、失敗を確認する。
2. `src/config.ts` のスキーマ・superRefine・写像、`src/auth/tokenVerifier.ts` の
   `createOAuthVerifier` への改名、`.env.example`、`docs/guide/connect-claude.md` を追随させる。
3. 全ゲート緑:

```sh
npm run typecheck && npm run lint && npm run format:check && npm run test && npm run build
```

4. 旧名（`AUTH0_ISSUER_BASE_URL` / `AUTH0_AUDIENCE`）の削除は**環境ごと**に行う。対象環境に
   改名コードがデプロイされ、手順 5 の検証（401 + PRM）がその環境で確認できてから、その環境の
   旧名だけを削除する（Preview のデプロイ完了をもって Production の旧名を消さない。両環境の
   デプロイ時期はズレうる）。
5. **検証**（環境ごと）: 未認証の `POST /mcp` が 401 を返すこと（認証ゲートが有効なままであること）。
   claude.ai の既存接続が従来どおり使えること（挙動不変の確認）。PRM の
   `authorization_servers` が Auth0 issuer のままであること。

## Phase B. WorkOS 並行セットアップ + プレビュー検証

### WorkOS 側設定（staging / production 両環境・contracts が正本）

1. WorkOS ダッシュボードで環境を開く（staging から）。
2. **Connect → Configuration** を開き、MCP Auth の **Manage** から Registration mechanisms の
   **Client ID Metadata Document** と **Dynamic Client Registration** の両方を有効化する。
3. 同じ Configuration の **MCP resource indicators** で **Edit MCP resources** を開き、
   環境ごとの URL（contracts §2）を追加する。
4. 追加した Resource Indicator の「…」メニューから **Set as default** を選ぶ。
5. AuthKit の認証方法で **メールアドレス + パスワード** を有効化する。オーナーのアカウントは
   **公開サインアップを使わず、ダッシュボードから管理者作成する**（FR-013 / D7。公開登録の
   窓自体を作らない）。サインアップは無効のままにする（production も同様）。オーナー以外の
   ユーザーを追加する場合は、招待または管理者作成に限る（FR-013）。
6. （やむを得ず公開サインアップで初期登録した場合のみ）サインアップを無効化したうえで、
   ダッシュボードの **Users 一覧を確認し、未承認のアカウントだけを削除する**。招待または
   管理者作成による承認済み利用者は残す。あわせて未登録のメールアドレスでサインアップ
   できないことを確認する。
7. 手順 0 の curl を両環境で再実行し、`registration_endpoint` を含め contracts §4 と
   一致することを記録する（登録機能の確認はこの有効化後が初回）。

### プレビュー側設定

1. Vercel の Preview 環境変数（ブランチ `005-workos-auth-migration` 限定）に
   `OAUTH_ISSUER_BASE_URL` = staging issuer、`OAUTH_AUDIENCE` =
   `https://wine-record-git-005-workos-auth-migration-rohta.vercel.app/mcp` を設定する。
2. 対象ブランチのプレビューを再デプロイする。

### プレビュー検証（受け入れ）

1. プレビューの `/.well-known/oauth-protected-resource` が staging issuer を指すこと。
2. 未認証 `POST /mcp` が 401 + `WWW-Authenticate` を返すこと。
3. MCP Inspector（DCR）でプレビュー URL に接続 → ログイン/同意 → ツール一覧が取れること。
   取得したトークンの `aud` がプレビュー URL と一致すること（デコードして確認）。
4. **`resource` パラメータを省略するクライアントの経路**でも接続でき、発行トークンの `aud` が
   プレビュー URL と一致すること（Resource Indicator のデフォルト指定が効いていることの検証・FR-003）。
5. 4 ツール（preview_record / record_wine / get_jsa_taxonomy / search_wines）が実行できること。
6. トークン無し・不正・期限切れの 3 ケースが拒否されること（US2）。

## Phase C. 本番切り替え

0. **切替前のスナップショット**: 既存接続（Auth0）で保存済みワイン記録の `overall`
   メタデータ全件を取得し、ファイルに保存する（SC-004 の照合用）。`search_wines` の返却範囲は
   名称・生産者・産地・ヴィンテージ・色・画像 URL の表示項目のみで、外観・香り・味わいの用語や
   インポーター、購入店舗を含まないため、内容の一致確認には使えない。全メタデータは Upstash
   Vector の `overall` namespace から REST API で取得する（`UPSTASH_VECTOR_REST_URL` /
   `UPSTASH_VECTOR_REST_TOKEN` は本番の値を使う）:

   ```sh
   set -eu
   cursor=0
   : > overall-before.jsonl.tmp
   pages=0
   while :; do
     page=$(curl -fsS -X POST "$UPSTASH_VECTOR_REST_URL/range/overall" \
       -H "Authorization: Bearer $UPSTASH_VECTOR_REST_TOKEN" \
       -H "Content-Type: application/json" \
       -d "{\"cursor\":\"$cursor\",\"limit\":100,\"includeMetadata\":true}")
     echo "$page" | jq -e '.result.vectors | type == "array"' >/dev/null || { echo "スナップショット取得に失敗しました（応答が不正です: vectors が配列ではありません）" >&2; exit 1; }
     echo "$page" | jq -e '.result.nextCursor | type == "string"' >/dev/null || { echo "スナップショット取得に失敗しました（応答が不正です: nextCursor が文字列ではありません）" >&2; exit 1; }
     echo "$page" | jq -c '.result.vectors[]' >> overall-before.jsonl.tmp || { echo "スナップショット取得に失敗しました" >&2; exit 1; }
     pages=$((pages + 1))
     cursor=$(echo "$page" | jq -r '.result.nextCursor')
     [ -z "$cursor" ] && break
   done
   if [ "$pages" -eq 0 ] || [ ! -s overall-before.jsonl.tmp ]; then
     echo "スナップショットが空です（取得失敗か記録 0 件）。記録が 0 件であることを別途確認してください" >&2
     exit 1
   fi
   mv overall-before.jsonl.tmp overall-before.jsonl
   ```

   - 取得に失敗した場合はその場で停止し、空または途中までのファイルを有効なスナップショット
     として残さないこと（`curl -fsS` で HTTP エラーを検出し、`jq` の失敗でも停止する）。
     `nextCursor` は仕様上必須の文字列で、空文字列の場合のみ取得完了とする（欠落は不正応答
     として停止する）。切替後の `overall-after.jsonl` も同じ方法（ファイル名だけ置き換え）で取得する。

   - 比較項目は `overall` メタデータの全フィールド（名称・生産者・産地・ヴィンテージ・色・
     画像 URL・インポーター・購入店舗・外観/香り/味わいの用語・recordedAt）とし、切替後に同じ
     方法で取得した `overall-after.jsonl` と `wineId` ごとに比較する:

     ```sh
     diff <(jq -s -S 'sort_by(.id)' overall-before.jsonl) <(jq -s -S 'sort_by(.id)' overall-after.jsonl)
     ```

     切替後の検証で `record_wine` を実行して作成したレコード（手順 4 参照）1 件の追加を除き、
     件数と内容の両方が一致すること（SC-004・データ損失 0 件）。
   - 補助として `search_wines` でも件数を確認する: 色（記録に存在する色すべて）を条件に色別に
     検索し、各検索で `limit` に総数を十分上回る値（例: 1000、上限なし）を指定する。色別件数の
     合計を総数とし、切替前後で一致すること。ただし手順 3 の `record_wine` 実行や通常利用で
     追加した記録済み `wineId` のうち色が設定されたものは、切替後の合計から差し引いたうえで
     比較する（追加した記録の色は `record_wine` 実行時の入力、または `search_wines` の返却
     結果に含まれる `wineId` で確認する）。`search_wines` は条件なしの要求を拒否し、
     件数上限の既定値は 10 件である。
1. Vercel Production の `OAUTH_ISSUER_BASE_URL` を production issuer に変更する
   （`OAUTH_AUDIENCE` は不変）。再デプロイ。
2. 本番 PRM が production issuer を指すこと、未認証が 401 になることを確認（contracts §5）。
3. 実クライアントで再接続を検証する（SC-001 / SC-002）:
   - Claude（CIMD）: URL 登録 → ログイン → 同意のみで接続できること。
   - ChatGPT: 同上。
   - DCR のみ対応クライアント（例: MCP Inspector / mcp-remote）: 動的登録で接続できること。
   - Muse カスタム接続: 資格情報の手入力なしで接続できること。
   - 4 ツール（preview_record / record_wine / get_jsa_taxonomy / search_wines）がすべて
     実行できること、旧 Auth0 発行トークンが拒否されること（SC-003）。`record_wine` で
     作成したレコードの `wineId` を控えておく（手順 4 の照合で差分として許容するため）。
4. 手順 0 のスナップショット（`overall` メタデータ全件）と切替後を `wineId` ごとに照合する
   （SC-004）。diff の差分が、手順 3 で `record_wine` を実行して作成したレコードの `wineId`
   の追加のみであることを確認する。手順 0 から照合までの間に通常利用による書き込みがあった
   場合は、その `wineId` も同様に控え、差分に含まれることを確認する。それ以外の差分があれば
   データ不整合として調査する。
5. WorkOS ダッシュボードの Users → Export CSV でプロフィールが取得できることを確認する
   （SC-006 の実地確認。パスワードハッシュはサポート依頼経路の存在を公式ドキュメントで再確認）。
6. **ロールバック**: 問題があれば Production の `OAUTH_ISSUER_BASE_URL` を Auth0 issuer に
   戻して再デプロイする（Auth0 は Phase D まで温存）。ロールバックは Phase D の撤去開始前まで
   可能であり、撤去後に Auth0 資産を削除してしまうと issuer の復元だけでは復旧できないため、
   撤去前の安定稼働確認（Phase D 手順 1）を必ず行うこと。その後、各クライアントで Auth0 への
   **再接続**を行い、ツールが実行できることを確認する（Phase C で再接続したクライアントは
   WorkOS のトークンを保持しており、issuer を戻すと 401 で拒否されるため、再接続が必須）。
   - 改名前のコード（`AUTH0_ISSUER_BASE_URL` / `AUTH0_AUDIENCE` を読む版）へ再デプロイする
     場合は、その前に当該環境の旧変数 2 つを Auth0 の値で復元すること。旧変数は Phase A 手順 4
     で環境ごとに削除済みのため、未設定のまま旧コードをデプロイすると `config.auth` が `null`
     になり `/mcp` の認証ゲートが無効化される。再デプロイ後は未認証の `POST /mcp` が 401 を
     返すことを確認する。

## Phase D. Auth0 撤去（FR-010）

1. 本番が WorkOS で安定していることを確認する（切替後の実利用で問題がないこと）。
2. `iac/auth0.tf` から `auth0_resource_server.wine_record_api` の `lifecycle.prevent_destroy` を
   外し、wine-record 用の `auth0_resource_server` / `auth0_client` と `iac/imports.tf` の
   対応 import ブロックを削除して `terraform plan` / `apply` する。
   - 対象は wine-record 専用資産のみ。共有テナント自体・他プロジェクトの資産・Terraform
     実行用 M2M アプリには触れない。
3. `iac/README.md` の Auth0 節を「撤去済み・WorkOS はダッシュボード管理（contracts 参照）」に更新。
4. `docs/guide/` を最終形（WorkOS 前提の接続手順）に更新（FR-011）。
5. **検証**: Auth0 側に wine-record 用 API / アプリケーションが残っていないこと、
   他プロジェクト（bingo_next）の認証が従来どおりであること。

## 完了の定義

- Phase A〜D がすべて完了し、contracts §6 の合格条件を満たす。
- 自動ゲート（typecheck / lint / format / test / build）が緑。
- 運用コストが無料枠内（SC-005: WorkOS の請求が発生していないこと）。
