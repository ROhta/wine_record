# セットアップ・開発

AI エージェント（Claude モバイル / web）を通じて、ラベル写真から飲んだワインを記録するリモート MCP サーバー。ラベル画像を接続先 LLM の vision で読み取り、ユーザーが内容を確認・修正して承認すると、[Upstash Vector](https://upstash.com/) に構造化保存する。外観・香り・味わいは日本ソムリエ協会（JSA）の定義済み語彙から選んで付与する。

## 現状

| ストーリー | 内容 | 状態 |
| --- | --- | --- |
| US1 | ラベル写真 → 基本情報（名前/生産者/産地/年/輸入業者）を確認して保存 | ✅ 稼働 |
| US2 | 外観・香り・味わいを JSA 語彙から選択して付与 | ✅ 稼働（テキストベース） |
| US3 | ラベル画像の永続保存（spec 008） | ✅ 稼働（Vercel Blob private・署名付きアップロード / base64・認証付き配信） |

> **widget について**: 確認とタップ選択は当初 MCP Apps ウィジェットで実装予定だったが、claude.ai のリモート HTTP（モバイルが使える唯一の接続形態）では現状ウィジェットが描画できない（[研究記録 R5](../../specs/001-record-wine/research.md)）。そのため確認と US2 の表現選択はテキストベース（語彙外はサーバー検証で拒否）で実現している。ラベル画像の保存（US3）は widget に依存せず、署名付きアップロード URL と base64 入力で実装済み（[MCP ツール一覧](mcp-tools.md) の「ラベル画像（008）」を参照）。

## セットアップ

前提: [mise](https://mise.jdx.dev/)。node / pnpm / terraform / apm のバージョンは `mise.toml`（SSoT）で管理する。

```bash
mise trust && mise install   # mise.toml の node / pnpm / terraform / apm を導入
pnpm install                 # 依存をインストール
cp .env.example .env         # UPSTASH_VECTOR_REST_URL / _TOKEN を設定（ラベル画像用 Blob 変数は任意）
pnpm dev                     # vpx --watch で起動（既定 :3000）
```

- mise はシェルで有効化（`mise activate` を rc に追加）するか、各コマンドを `mise exec -- <cmd>` で実行する。
- Linux/WSL では pnpm（Node SEA バイナリ）が `libatomic.so.1` を要求することがある（`sudo apt-get install -y libatomic1`）。CI の ubuntu-latest は標準装備で不要。
- `.env` は **Upstash の 2 変数だけ**設定すれば画像なしの記録・検索は動く。ラベル画像を保存するには Blob 変数（`BLOB_STORE_ID` / `BLOB_READ_WRITE_TOKEN`）に加え、配信ベース URL の設定も必要（`IMAGE_BASE_URL`（実際に到達できる https オリジン配下、query・fragment なし）か、`OAUTH_AUDIENCE` のどちらか。どちらも無いと許可ベース URL が空になり、画像は保存されない）。埋め込みインデックスの要件は [`.env.example`](../../.env.example) を正本とする。

## スクリプト

```bash
pnpm build        # vp build（SSR バンドル → dist/server.js）
pnpm check        # vp check（format + lint + 型チェック）
pnpm typecheck    # vp check --no-fmt --no-lint（型チェックのみ）
pnpm test         # vp test run
pnpm lint         # vp lint
pnpm format       # vp fmt
```
