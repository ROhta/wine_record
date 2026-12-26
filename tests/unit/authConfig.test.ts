import {describe, it, expect} from "vite-plus/test"
import {loadConfig} from "../../src/config.js"

const baseEnv: Record<string, string> = {
	UPSTASH_VECTOR_REST_URL: "https://example.upstash.io",
	UPSTASH_VECTOR_REST_TOKEN: "tok",
}

describe("loadConfig - 認可サーバー設定（認証 ON/OFF/設定ミス）", () => {
	it("issuer と audience の両方ありで auth を生成する（認証 ON）", () => {
		const cfg = loadConfig({
			...baseEnv,
			OAUTH_ISSUER_BASE_URL: "https://issuer.example.com",
			OAUTH_AUDIENCE: "https://wine-record-rohta.vercel.app/mcp",
		})
		expect(cfg.auth).toEqual({
			issuerBaseUrl: "https://issuer.example.com",
			audience: "https://wine-record-rohta.vercel.app/mcp",
		})
	})

	it("両方なしで auth=null（認証 OFF・ローカル/テスト）", () => {
		expect(loadConfig(baseEnv).auth).toBeNull()
	})

	it("旧名（AUTH0_*）のみでは auth=null（後方互換エイリアスは設けない・D2）", () => {
		const cfg = loadConfig({
			...baseEnv,
			AUTH0_ISSUER_BASE_URL: "https://issuer.example.com",
			AUTH0_AUDIENCE: "https://wine-record-rohta.vercel.app/mcp",
		})
		expect(cfg.auth).toBeNull()
	})

	it("issuer のみ設定は throw し、欠落フィールド名 OAUTH_AUDIENCE を含む（値は漏らさない）", () => {
		const env = {...baseEnv, OAUTH_ISSUER_BASE_URL: "https://issuer.example.com"}
		try {
			loadConfig(env)
			throw new Error("should have thrown")
		} catch (e) {
			const msg = (e as Error).message
			expect(msg).toContain("OAUTH_AUDIENCE")
			expect(msg).not.toContain("https://issuer.example.com")
		}
	})

	it("audience のみ設定は throw し、欠落フィールド名 OAUTH_ISSUER_BASE_URL を含む", () => {
		const env = {...baseEnv, OAUTH_AUDIENCE: "https://wine-record-rohta.vercel.app/mcp"}
		expect(() => loadConfig(env)).toThrowError(/OAUTH_ISSUER_BASE_URL/)
	})
})
