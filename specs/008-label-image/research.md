# 調査: ラベル画像の永続保存

spec.md の未決事項と、Vercel Blob の現行仕様（2026-12-27 公式ドキュメント・
changelog で確認）に基づく設計判断。保存先 Vercel Blob private と配信方式の
大枠は spec 001 research.md R3 の決定を正本とし、本書では再決定しない。

## D1. 署名 URL 方式の実現方法

**決定**: `@vercel/blob` の `issueSignedToken` + `presignUrl` で、単一
pathname・`put` 操作のみ・有効期限 5 分の署名 URL を発行する
（`get_upload_url` ツール）。制約として `maximumSizeInBytes`（5 MiB）と
`allowedContentTypes`（申告された 1 形式のみ）を署名に含め、Blob 側で
強制させる。サーバーは画像バイトを中継しない（FR-002）。

**根拠**: Vercel Blob の Signed URLs は 2026-06 に GA しており、操作
（put / get / head / delete）・pathname・期限（最大 7 日）を絞った URL を
発行できる。`put` URL は multipart にも対応し、ブラウザやシェルから
直接 PUT できる。署名にはサイズ上限と許可 contentType の制約を含められ、
超過・不一致は Blob 側で拒否される。OIDC 認証と併用でき、長期トークンを
クライアントへ渡さない。

- 出典: https://vercel.com/changelog/signed-urls-are-now-available-for-vercel-blob
  （2026-06-02 公開、2026-12-16 更新）
- 出典: https://vercel.com/changelog/vercel-private-blob-is-now-generally-available
  （2026-06-30 公開。private ストア・Signed URLs・OIDC の GA）

**単一用途の担保**: pathname はコンテンツハッシュで決定的に決まる（D5）ため、
同じ画像への再 PUT は上書きになる。`allowOverwrite: false`（既定）で
発行すれば、アップロード済み pathname への 2 回目の PUT は拒否され、
実質単一用途になる。発行前に `head` で存在確認し、既にあれば URL を
発行せず「アップロード済み」として `imageUrl` だけを返す（重複排除と
単一用途を同時に満たす）。期限切れ URL への PUT は Blob が拒否する。

**代替案**:

- client upload token 方式（`handleUpload` / `upload`）: ブラウザ向けの
  旧来方式で、クライアントが SDK のプロトコルを話す必要がある。
  シェルから `curl -X PUT` できる署名 URL のほうがエージェント向きで、
  将来のウィジェット（Duet 等）からも `fetch` PUT で使えるため却下。
  なお `handleUpload` は `BLOB_READ_WRITE_TOKEN` が必須で OIDC が使えない
  点でも不利（presigned 版 `handleUploadPresigned` は署名 URL 方式の
  ラッパであり、本設計と等価）。
- 自サーバーのアップロード受け口 + 短命トークン: サーバーがバイトを
  中継することになり FR-002 に反する。Vercel Functions のリクエスト
  ボディ上限 4.5 MB にも当たるため却下。署名 URL が公式に存在する以上
  不要。

**注意**: `allowedContentTypes` が検査するのはクライアントが申告する
Content-Type であり、バイト列そのものではない。マジックバイト検証は
サーバーを経由する base64 経路でのみ可能（D3）。署名 URL 経路では、
配信時に `X-Content-Type-Options: nosniff` を付け、保存形式を
JPEG / PNG / WebP に限定することで実害を抑える（単一ユーザー・
認証済みクライアントのみが発行を受けられる）。

## D2. base64 経路の形と上限

**決定**: `record_wine` / `preview_record` に任意入力 `imageBase64`
（data URL 接頭辞なしの生 base64 文字列）を追加する。デコード後
1 MiB を上限とし、形式はマジックバイトで判定する（申告 contentType は
受け取らない）。ツール説明文には「長辺 1024px 程度・200 KiB 以下への
圧縮を推奨、上限 1 MiB」と明記する（FR-003）。`imageUrl` と
`imageBase64` の同時指定は検証エラーとする（どちらを正とするか曖昧なため）。

**根拠**:

- モデルが base64 を出力する経路では、実用上限はトークン消費と出力
  上限で決まる。200 KiB の画像でも base64 は約 27 万文字になるため、
  推奨値を小さく示し、上限は余裕を持って 1 MiB とする。
- サーバー側の制約: Vercel Functions のリクエストボディ上限は 4.5 MB。
  base64 化で約 1.37 倍になるため、1 MiB の画像（約 1.4 MB の JSON）は
  十分収まる。現行 `express.json()` は既定 100 KB 上限のため、
  `/mcp` 用に 2 MB へ引き上げる必要がある（実装タスクに含める）。
- preview では base64 をエコーバックせず、判定形式とバイト数のみを
  表示する（FR-007）。検証（サイズ・形式）は preview と record で
  同一経路を通す。
- record 時は記録入力の検証を先に通し、その後にアップロードし、
  最後に記録を保存する。アップロード失敗時は画像なしで記録を保存し、
  応答に欠落通知を含める（FR-006）。記録検証で落ちた場合は
  アップロードしない（孤立 blob を作らない）。

**代替案**: 専用ツール `upload_label_image` を分ける案は、呼び出しが
2 段階になり「保存失敗でも記録成立」の制御がクライアント任せになるため
却下。記録と同一呼び出しに含めるほうが US4 をサーバー側で担保できる。

## D3. 許可形式と検証

**決定**: JPEG / PNG / WebP の 3 形式のみ。拡張子は jpg / png / webp。
SVG はスクリプト実行の恐れがあるため許可しない。HEIC はブラウザ表示
互換性が低いため許可せず、クライアント側で JPEG へ変換する前提を
ツール説明文に書く。

- base64 経路: マジックバイト（JPEG `FF D8 FF`、PNG `89 50 4E 47`、
  WebP `RIFF....WEBP`）で判定し、不一致・非画像は拒否する。
- 署名 URL 経路: 発行時に contentType を 3 形式に限定し、署名の
  `allowedContentTypes` で Blob 側に強制させる（D1 の注意参照）。

## D4. サイズ上限と無料枠

**決定**:

| 経路 | 上限 | 備考 |
|---|---|---|
| 署名 URL | 5 MiB | 原寸写真（数 MB）をそのまま保存できる。圧縮推奨は説明文で案内 |
| base64 | 1 MiB（デコード後） | 推奨 200 KiB 以下・長辺 1024px 程度（D2） |

保存時の圧縮・縮小はサーバーでは行わない。画像処理ライブラリの追加は
依存と実行時間のコストに見合わず、クライアント（シェル持ちエージェントや
モデル側）での圧縮が前提として成立するため（原則 V）。

**無料枠の見通し**（Hobby: ストレージ 1 GB、転送 10 GB/月、simple
operations 10,000/月、advanced operations 2,000/月。超過時は課金されず
30 日間 Blob が使えなくなる）:

- 出典: https://vercel.com/storage/blob （2026-12-27 閲覧）
- 既存記録 756 件に仮に全件平均 500 KiB の画像が付いても約 370 MiB で
  枠の 4 割弱。新規記録は週数件規模のため、通常利用で枠を圧迫しない
  （SC-005）。
- 操作回数: アップロード 1 件あたり advanced operation は put 1 回
  （+ head 1 回は simple）。月 2,000 回の枠に対して十分小さい。
- 枠逼迫時の振る舞い: アップロードごとの使用量照会は行わない
  （照会自体が操作回数を消費し、単一ユーザーでは Vercel の上限接近
  メール通知で足りる）。枠超過で put が失敗した場合は FR-006 の
  フォールバック（記録成立 + 欠落通知）に落ちる。

## D5. pathname と重複排除

**決定**: pathname は `labels/<sha256 hex>.<ext>` のコンテンツハッシュ
形式とする。

- base64 経路: サーバーがデコードしたバイト列から sha256 を計算する。
- 署名 URL 経路: `get_upload_url` の入力に `sha256`（64 桁 hex）と
  `contentType`、`sizeBytes` を必須とし、pathname をサーバーが組み立てる。
  クライアント申告の pathname は受け付けない（任意パスへの書き込み防止）。
- 発行・保存前に `head` で存在確認し、既にあれば再アップロードしない
  （同一画像を複数記録で共有できる）。

**根拠**: 重複排除・冪等性・単一用途（D1）が 1 つの仕組みで得られる。
wineId に依存しないため、将来の後付けインポート（FR-010）でも同じ
pathname 規則を使える。

**注意**: 署名 URL 経路では申告ハッシュと実バイト列の一致をサーバーが
検証できない。単一ユーザー・認証済みクライアント前提では実害が小さい
（自分の画像参照を自分で壊すだけ）。複数アカウント対応（#122）で
所有者分離を入れる際に再検討する。

## D6. 配信経路と閲覧方法

**決定**: 2 経路を用意する。

1. **HTTP ルート** `GET /images/<sha256>.<ext>`: MCP と同じ OAuth
   検証を通し、`get(pathname, {access: 'private'})` のストリームを
   `Content-Type`（保存形式）+ `X-Content-Type-Options: nosniff` +
   `Cache-Control: private, no-store` で返す。存在しない画像は 404。
   `imageUrl` にはこのルートの絶対 URL を入れる。
2. **MCP ツール** `get_label_image`: `imageUrl` を入力に取り、検証後に
   画像を MCP の image コンテンツ（base64 + mimeType）で返す。
   claude.ai / ChatGPT のチャット内でそのまま表示できる閲覧経路。

**根拠**: HTTP ルートだけでは、ブラウザで `imageUrl` を開いても
Bearer トークンが無く 401 になり、チャットクライアントからも認証付き
取得ができない。SC-001（3 クライアントで保存→取得→バイト一致）を
満たすには、認可境界の内側で画像を返すツールが要る。逆に HTTP ルートは
spec FR-004 の「認証付きルート経由の配信」と、シェル持ちエージェントが
トークンを持って取得する経路として残す。

- `get_label_image` の返却上限は 2 MiB とする。それを超える画像
  （署名 URL 経路の原寸保存）は HTTP ルートでの取得を案内するエラーを
  返す。ツール応答の base64 化で約 1.37 倍になるため。
- `imageUrl` の許可ベース URL は、配信ルートのオリジン + `/images`。
  既定は `OAUTH_AUDIENCE`（`https://<host>/mcp`）のオリジンから導出し、
  環境変数 `IMAGE_BASE_URL` で上書き可能とする。既存の
  `R2_PUBLIC_BASE_URL` は廃止する（R2 前提の残骸であり、設定されていれば
  移行時に削除する）。許可ベースが決まらない環境（認証 OFF かつ
  上書きなし）では従来どおりどの `imageUrl` も受理しない。

## D7. 孤立 blob の掃除

**決定**: 自動掃除は実装しない。孤立 blob は「アップロードしたが記録に
紐づかなかった画像」であり、コンテンツハッシュ pathname（D5）のため
同じ画像の再試行で増殖しない。1 件最大 5 MiB で、無料枠への影響は
限定的（D4）。

- TTL（`ttlDays`）をアップロード時に付け、記録保存時に解除する案は、
  解除漏れで正規の画像が消える事故と操作回数の増加を招くため却下。
- 掃除が必要になったら、`list` で `labels/` 配下を列挙し、overall の
  `imageUrl` 集合と突き合わせて未参照分を削除する一度きりスクリプトを
  別途作る（本仕様の範囲外。手順の骨子は quickstart.md に残す）。

## D8. 既存記録への後付け・差し替え

**決定**: 本仕様では新規記録時のみとし、既存記録への後付け・差し替えは
含めない。

**根拠**: 現行 `record_wine` は常に新規 UUID を発行して保存するだけで、
既存記録の更新手段が無い（`src/tools/recordWine.ts`）。後付けには
更新ツールの新設（対象特定、部分更新の意味論、観点別 namespace との
整合）が要り、それは vinica 履歴画像の後付けインポート（FR-010 で
対象外）と一体で設計すべき範囲である。pathname と `imageUrl` は
wineId に依存しない形（D5、D6）にしてあるため、将来の更新ツールから
そのまま使える。

## D9. Blob ストアと環境変数の管理（原則 VI）

**決定**: Terraform で宣言管理する。vercel provider（現行ロック
5.34.0）には `vercel_blob_store` と `vercel_blob_project_connection`
リソースがあり、private ストア作成とプロジェクト接続（`auth_mode = "oidc"`、
対象環境の指定）までコード化できる。

- `iac/` に private ストア（region は関数リージョンに合わせ `iad1`）と
  プロジェクト接続を追加する。接続対象は Production のみとし、Preview
  では画像機能を無効化する（プレビューが本番ストアへ書くのを防ぐ）。
  Preview / ローカルで画像機能が使えない場合は、ツールが
  「画像ストア未設定」を返し、記録自体は FR-006 の規則で成立させる。
- 認証は OIDC（`BLOB_STORE_ID` + 自動ローテーションの
  `VERCEL_OIDC_TOKEN`）を既定とし、長期の `BLOB_READ_WRITE_TOKEN` は
  発行しない。ローカル開発で必要な場合のみ、開発者が手元で
  トークンを用意する（リポジトリには置かない）。
- `@vercel/blob` は現在 devDependencies にあるため、dependencies へ
  移す（本番バンドルに必要）。バージョンは現行 `^3.0.1` のままで
  署名 URL（2.4.0 以降で利用可能）を含む。
- contracts には目標状態（ストア名・access・region・接続環境・
  環境変数名）を記録し、Terraform plan の差分なしをもって準拠確認とする
  （原則 VI の通常経路。例外条項は使わない）。

**未確認点**: `vercel_blob_store` / `vercel_blob_project_connection` の
正確な属性名と、apply 時に生成される環境変数の名前は、実装フェーズで
provider ドキュメントと plan 出力で確認する。store 名の衝突や既存ストア
（spec 001 スパイクで作成したものが残っている可能性）がある場合は、
import するか新規作成するかを plan 結果を見て判断する。
