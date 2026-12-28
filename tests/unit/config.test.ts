import {describe, it, expect} from "vite-plus/test"
import {loadConfig} from "../../src/config.js"

const env = {UPSTASH_VECTOR_REST_URL: "https://example.upstash.io", UPSTASH_VECTOR_REST_TOKEN: "tok_secret_value"}
const issuer = "https://issuer.example.com"
const audience = "https://wine-record-rohta.vercel.app/mcp"

function errorOf(overrides: Record<string, string | undefined>): string {
	try {
		loadConfig({...env, ...overrides})
	} catch (e) {
		return (e as Error).message
	}
	throw new Error("should have thrown")
}

describe("loadConfig", () => {
	it("必須の環境変数だけで既定値を埋める（画像・認証・keepalive は無効）", () => {
		expect(loadConfig(env)).toEqual({upstash: {url: env.UPSTASH_VECTOR_REST_URL, token: env.UPSTASH_VECTOR_REST_TOKEN}, imageBaseUrl: "", blobEnabled: false, auth: null, cronSecret: null, port: 3000})
	})

	it("任意の環境変数を反映する（PORT は数値）", () => {
		const config = loadConfig({...env, IMAGE_BASE_URL: "https://img.example.com/images", OAUTH_ISSUER_BASE_URL: issuer, OAUTH_AUDIENCE: audience, CRON_SECRET: "cron-secret", PORT: "4000"})
		expect(config).toMatchObject({imageBaseUrl: "https://img.example.com/images", auth: {issuerBaseUrl: issuer, audience}, cronSecret: "cron-secret", port: 4000})
	})

	it("IMAGE_BASE_URL が無ければ audience オリジン + /images が許可ベースになる", () => {
		expect(loadConfig({...env, OAUTH_ISSUER_BASE_URL: issuer, OAUTH_AUDIENCE: audience}).imageBaseUrl).toBe("https://wine-record-rohta.vercel.app/images")
	})

	it("IMAGE_BASE_URL 上書きが audience 導出より優先される", () => {
		expect(loadConfig({...env, IMAGE_BASE_URL: "https://img.example.com/images", OAUTH_ISSUER_BASE_URL: issuer, OAUTH_AUDIENCE: audience}).imageBaseUrl).toBe("https://img.example.com/images")
	})

	it.each([
		["query 付き", "https://img.example.com/images?x=1"],
		["空の query 付き", "https://img.example.com/images?"],
		["fragment 付き", "https://img.example.com/images#x"],
		["空の fragment 付き", "https://img.example.com/images#"],
		["https でない", "http://img.example.com/images"],
		["URL でない", "not-a-url"],
	])("IMAGE_BASE_URL が%s場合は読込時に拒否する", (_label, value) => {
		expect(errorOf({IMAGE_BASE_URL: value})).toBe("環境変数が不正または欠落しています: IMAGE_BASE_URL")
	})

	it("R2_PUBLIC_BASE_URL は読まない", () => {
		expect(loadConfig({...env, R2_PUBLIC_BASE_URL: "https://img.example.com"}).imageBaseUrl).toBe("")
	})

	it.each([
		["BLOB_STORE_ID", {BLOB_STORE_ID: "store_123"}],
		["BLOB_READ_WRITE_TOKEN", {BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_token"}],
	])("%s があれば blobEnabled", (_label, overrides) => {
		expect(loadConfig({...env, ...overrides}).blobEnabled).toBe(true)
	})

	it("空の CRON_SECRET は null、旧名（AUTH0_*）は無視する", () => {
		expect(loadConfig({...env, CRON_SECRET: ""}).cronSecret).toBeNull()
		expect(loadConfig({...env, AUTH0_ISSUER_BASE_URL: issuer, AUTH0_AUDIENCE: audience}).auth).toBeNull()
	})

	it.each([
		["必須キーの欠落", {UPSTASH_VECTOR_REST_TOKEN: undefined}, "UPSTASH_VECTOR_REST_TOKEN"],
		["issuer のみ", {OAUTH_ISSUER_BASE_URL: issuer}, "OAUTH_AUDIENCE"],
		["audience のみ", {OAUTH_AUDIENCE: audience}, "OAUTH_ISSUER_BASE_URL"],
		["不正な PORT", {PORT: "not-a-number"}, "PORT"],
	])("%s は、値を含まずフィールド名だけのエラーになる", (_label, overrides, field) => {
		expect(errorOf(overrides)).toBe(`環境変数が不正または欠落しています: ${field}`)
	})
})
