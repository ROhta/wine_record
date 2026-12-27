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
