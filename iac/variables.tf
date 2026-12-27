variable "vercel_team" {
  description = "Vercel チーム slug"
  type        = string
  default     = "rohta"
}

variable "github_repo" {
  description = "Vercel プロジェクトに接続する GitHub リポジトリ（owner/repo 形式）"
  type        = string
  default     = "ROhta/wine_record"
}

variable "production_branch" {
  description = "本番デプロイをトリガーするブランチ"
  type        = string
  default     = "main"
}

variable "auth0_resource_server_id" {
  description = "取り込む既存 Auth0 API の内部 ID。import 時のみ設定（空なら import 無効）"
  type        = string
  default     = ""
}

variable "auth0_connector_client_id" {
  description = "取り込む既存 connector の client_id（機密ではない）。import 時のみ設定（空なら import 無効）"
  type        = string
  default     = ""
}
