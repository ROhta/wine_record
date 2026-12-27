resource "vercel_project" "wine_record" {
  name         = "wine-record"
  framework    = "node"
  node_version = "26.x"

  git_repository = {
    type              = "github"
    repo              = var.github_repo
    production_branch = var.production_branch
  }

  # /mcp はアプリ層の OAuth で保護する。エッジの SSO を残すと claude.ai が到達できない
  vercel_authentication = {
    deployment_type = "none"
  }
}
