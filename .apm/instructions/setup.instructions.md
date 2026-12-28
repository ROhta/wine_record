---
description: wine_record の環境構築・開発コマンド
applyTo: "**/{mise.toml,package.json,tsconfig.json,vite.config.ts,.env.example,*.tf,*.tfvars}"
---

# 環境構築・開発

起動手順・スクリプト一覧は [`docs/guide/getting-started.md`](../../docs/guide/getting-started.md) が正本。ここにはエージェント固有の事項のみ記す。

## 前提

- ツールの導入とバージョン管理は toolchain ルール、lint・整形・型チェックは vite-plus ルールに従う（どちらも `ROhta/apm-config` から配信）。
- 必要アカウント: [Upstash](https://upstash.com/)（Vector）、本番ホスティング [Vercel](https://vercel.com/)、Terraform バックエンド [HCP Terraform](https://cloud.hashicorp.com/)。
- `OAUTH_*` 未設定なら認証 OFF で起動する。OAuth 付きで使う手順は [`docs/guide/connect-claude.md`](../../docs/guide/connect-claude.md)。

## 品質ゲート（コミット前・CI と同一）

```bash
pnpm run check
pnpm test
pnpm run build
```

## インフラ（Terraform）

- Vercel プロジェクトを `iac/` で Terraform 管理（State は HCP・リモート暗号化）。認可サーバー（WorkOS AuthKit）はダッシュボード管理で、目標状態は `specs/005-workos-auth-migration/contracts/workos-target-state.md`。手順は [`iac/README.md`](../../iac/README.md)。
- 変更は「コード編集 → `terraform plan` で差分確認 → PR → `terraform apply`」。`plan` を 0 changes に保つ。
