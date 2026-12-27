# 認証情報は HCP workspace の sensitive な環境変数から読む（README.md）
provider "vercel" {
  team = var.vercel_team
}

provider "auth0" {}
