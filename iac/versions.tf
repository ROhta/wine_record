terraform {
  required_version = ">= 1.9"

  cloud {
    organization = "rohta"

    workspaces {
      name = "wine_records"
    }
  }

  required_providers {
    vercel = {
      source = "vercel/vercel"
      # node_version に 26.x を指定できるのは 5.25.0 以降。
      version = "~> 5.25"
    }
    auth0 = {
      source  = "auth0/auth0"
      version = "~> 1.53"
    }
  }
}
