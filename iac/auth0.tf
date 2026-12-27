# 稼働中の claude.ai 接続は client_id と audience に依存する。値は本番に合わせ、差分ゼロになるまで apply しない。
# 取り込みの手順と管理外の設定は README.md を参照。

resource "auth0_resource_server" "wine_record_api" {
  name        = "wine_records"
  identifier  = "https://wine-record-rohta.vercel.app/mcp"
  signing_alg = "RS256"

  allow_offline_access = true

  # user を allow_all にしないと、authorization_code でも client grant が必須になり全クライアントが拒否される
  subject_type_authorization {
    user {
      policy = "allow_all"
    }
    client {
      policy = "require_client_grant"
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

# claude.ai が OAuth に使うクライアント
resource "auth0_client" "connector" {
  name            = "wine-record claude connector"
  is_first_party  = true # 変更すると再作成になり client_id が変わる
  app_type        = "regular_web"
  oidc_conformant = true

  callbacks = ["https://claude.ai/api/mcp/auth_callback"]

  grant_types = ["authorization_code", "refresh_token"]

  lifecycle {
    prevent_destroy = true
  }
}
