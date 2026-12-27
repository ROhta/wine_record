# 変数に ID を入れたときだけ、既存の Auth0 リソースを state に取り込む（手順は README.md）

import {
  for_each = toset(compact([var.auth0_resource_server_id]))
  to       = auth0_resource_server.wine_record_api
  id       = each.value
}

import {
  for_each = toset(compact([var.auth0_connector_client_id]))
  to       = auth0_client.connector
  id       = each.value
}
