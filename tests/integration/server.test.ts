import {describe, it, expect, vi} from "vite-plus/test"
import {createApp} from "../../src/server.js"
import {makeServerDeps} from "../fixtures/deps.js"
import {startApp} from "../fixtures/http.js"

describe("サーバー", () => {
	it("GET /health は 200 を返し、Helmet のヘッダが付く", async () => {
		await using app = startApp({deps: makeServerDeps().deps})
		const res = await fetch(`${app.base}/health`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({status: "ok"})
		expect(res.headers.get("x-content-type-options")).toBe("nosniff")
	})

	it("設定が壊れていても /health は 200、ほかは原因を伏せた 500 を返す", async () => {
		await using server = createApp(() => {
			throw new Error("token=tok_secret_value")
		}).listen(0)
		const address = server.address()
		const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : ""}`
		using errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
		expect((await fetch(`${base}/health`)).status).toBe(200)
		const res = await fetch(`${base}/mcp`, {method: "POST"})
		expect(res.status).toBe(500)
		expect(await res.json()).toEqual({error: "server_misconfigured"})
		expect(errorLog).toHaveBeenCalledOnce()
	})
})
