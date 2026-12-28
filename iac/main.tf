resource "vercel_project" "wine_record" {
  name               = "wine-record"
  framework          = "node"
  node_version       = "26.x"
  build_machine_type = "basic"

  git_repository = {
    type              = "github"
    repo              = var.github_repo
    production_branch = var.production_branch
  }

  git_provider_options = {
    create_deployments = true
    consolidated_git_commit_status = {
      enabled            = true
      propagate_failures = false
    }
  }

  resource_config = {
    fluid                    = true
    function_default_regions = ["iad1"]
  }

  # /mcp はアプリ層の OAuth で保護する。エッジの SSO を残すと claude.ai が到達できない
  vercel_authentication = {
    deployment_type = "none"
  }
}

# ラベル画像の永続保存（spec 008）。private ストアは作成後に access を変更できない。
resource "vercel_blob_store" "labels" {
  name   = "wine-record-labels"
  access = "private"
  region = "iad1"
}

# Production のみ接続する（Preview が本番ストアへ書くのを防ぐ）。
# OIDC 認証のため長期の BLOB_READ_WRITE_TOKEN は発行されず、BLOB_STORE_ID が生成される。
resource "vercel_blob_project_connection" "labels" {
  blob_store_id = vercel_blob_store.labels.id
  project_id    = vercel_project.wine_record.id
  environments  = ["production"]
  auth_mode     = "oidc"
}
