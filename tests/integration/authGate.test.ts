import {describe, it, expect} from "vite-plus/test"
import {Client} from "@modelcontextprotocol/sdk/client/index.js"
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import {makeServerDeps} from "../fixtures/deps.js"
import {startApp as start} from "../fixtures/http.js"

const ISSUER = "https://tenant.us.auth0.com"
const AUDIENCE = "https://wine-record-rohta.vercel.app/mcp"
const VALID = "Bearer valid-token"

function startApp(): ReturnType<typeof start> & {upserts: ReturnType<typeof makeServerDeps>["upserts"]} {
	const {deps, upserts} = makeServerDeps()
	const app = start({deps, auth: {verify: req => Promise.resolve(req.headers.authorization === VALID), issuerBaseUrl: ISSUER, audience: AUDIENCE}})
	return {...app, upserts}
}

async function connect(base: string): Promise<Client> {
	const client = new Client({name: "authgate-test", version: "0.0.0"})
	await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {requestInit: {headers: {Authorization: VALID}}}))
	return client
}

describe("認証ゲート", () => {
	it("未認証の POST /mcp は 401 + WWW-Authenticate(resource_metadata) を返す", async () => {
		await using app = startApp()
		const res = await fetch(`${app.base}/mcp`, {method: "POST", headers: {"content-type": "application/json"}, body: "{}"})
		expect(res.status).toBe(401)
		expect(res.headers.get("www-authenticate")).toContain('resource_metadata="https://wine-record-rohta.vercel.app/.well-known/oauth-protected-resource"')
		expect(await res.json()).toEqual({error: "unauthorized"})
	})

	it("/.well-known/oauth-protected-resource は RFC 9728 JSON を返す（パス付き fallback も）", async () => {
		await using app = startApp()
		for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
			const res = await fetch(`${app.base}${path}`)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({
				resource: AUDIENCE,
				authorization_servers: [ISSUER],
				scopes_supported: [],
				resource_name: "wine-record",
			})
		}
	})

	it("/health は認証 ON でも 200（liveness・認証外）", async () => {
		await using app = startApp()
		const res = await fetch(`${app.base}/health`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({status: "ok"})
	})

	it("有効トークンなら initialize/tools/list を通過し 6 ツールが見える", async () => {
		await using app = startApp()
		const client = await connect(app.base)
		const tools = await client.listTools()
		expect(tools.tools.map(t => t.name).toSorted()).toEqual(["get_jsa_taxonomy", "get_label_image", "get_upload_url", "preview_record", "record_wine", "search_wines"])
		await client.close()
	})

	it("有効トークンで record_wine がゲートを通り永続化される（1 件 upsert）", async () => {
		await using app = startApp()
		const client = await connect(app.base)
		const result = await client.callTool({
			name: "record_wine",
			arguments: {name: "Muscat Bailey A", color: "red"},
		})
		expect(result.isError).toBeFalsy()
		expect(app.upserts.length).toBe(1)
		await client.close()
	})

	it("不正トークンは 401 で拒否される（処理は実行されない）", async () => {
		await using app = startApp()
		const res = await fetch(`${app.base}/mcp`, {
			method: "POST",
			headers: {"content-type": "application/json", authorization: "Bearer bogus"},
			body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "tools/list", params: {}}),
		})
		expect(res.status).toBe(401)
		expect(app.upserts.length).toBe(0)
	})

	it("401 応答に秘匿情報（提示トークン値）を漏らさない", async () => {
		await using app = startApp()
		const secretLike = "Bearer eyJhbGciOiJIUzI1Ni.secret-token-value"
		const res = await fetch(`${app.base}/mcp`, {method: "POST", headers: {"content-type": "application/json", authorization: secretLike}, body: "{}"})
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('{"error":"unauthorized"}')
		expect(res.headers.get("www-authenticate") ?? "").not.toContain("secret-token-value")
	})

	it("POST /mcp は 15 分間に 100 件を超えるリクエストを 429 で拒否する", async () => {
		await using app = startApp()
		const responses = await Promise.all(Array.from({length: 101}, () => fetch(`${app.base}/mcp`, {method: "POST"})))
		expect(responses.filter(res => res.status === 429)).toHaveLength(1)
		expect(responses.filter(res => res.status === 401)).toHaveLength(100)
	})
})
