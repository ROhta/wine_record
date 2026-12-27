import {describe, it, expect} from "vite-plus/test"
import {buildProtectedResourceMetadata, buildWwwAuthenticate} from "../../src/auth/protectedResourceMetadata.js"

const issuerBaseUrl = "https://tenant.us.auth0.com"
const audience = "https://wine-record-rohta.vercel.app/mcp"

describe("RFC 9728", () => {
	it("resource=audience, authorization_servers=[issuer] を含む JSON を返す", () => {
		expect(buildProtectedResourceMetadata({issuerBaseUrl, audience})).toEqual({resource: audience, authorization_servers: [issuerBaseUrl], scopes_supported: [], resource_name: "wine-record"})
	})

	it("WWW-Authenticate は audience の origin の well-known URL を指す（パスは捨てる）", () => {
		expect(buildWwwAuthenticate(audience)).toBe('Bearer resource_metadata="https://wine-record-rohta.vercel.app/.well-known/oauth-protected-resource"')
	})
})
