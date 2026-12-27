export interface ProtectedResourceMetadata {
	resource: string
	authorization_servers: string[]
	scopes_supported: string[]
	resource_name: string
}

/** クライアントが認可サーバーを見つけるための公開メタデータ（RFC 9728）。 */
export function buildProtectedResourceMetadata(auth: {issuerBaseUrl: string; audience: string}): ProtectedResourceMetadata {
	return {
		resource: auth.audience,
		authorization_servers: [auth.issuerBaseUrl],
		scopes_supported: [],
		resource_name: "wine-record",
	}
}

/** 401 応答に付ける `WWW-Authenticate` の値（RFC 9728 §5.1）。 */
export function buildWwwAuthenticate(audience: string): string {
	return `Bearer resource_metadata="${new URL("/.well-known/oauth-protected-resource", audience).href}"`
}
