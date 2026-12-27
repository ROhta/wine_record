import {describe, it, expect, vi} from "vite-plus/test"
import type {KeepaliveGate} from "../../src/server.js"
import {makeServerDeps} from "../fixtures/deps.js"
import {startApp} from "../fixtures/http.js"

const SECRET = "cron-secret-0123456789"
const {deps} = makeServerDeps()

function makeGate(ping: KeepaliveGate["ping"] = () => Promise.resolve()) {
	return {secret: SECRET, ping: vi.fn(ping)}
}

describe("GET /cron/keepalive（Upstash 休止防止）", () => {
	it("正しい Bearer なら ping を 1 回呼び 200 を返す", async () => {
		const gate = makeGate()
		await using app = startApp({deps, keepalive: gate})
		const res = await fetch(`${app.base}/cron/keepalive`, {headers: {Authorization: `Bearer ${SECRET}`}})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({status: "ok"})
		expect(gate.ping).toHaveBeenCalledOnce()
	})

	it.each([
		["ヘッダなし", undefined],
		["不一致", "Bearer wrong-secret"],
		["Bearer 接頭辞なし", SECRET],
	])("%s は 401 で ping を呼ばない", async (_label, authorization) => {
		const gate = makeGate()
		await using app = startApp({deps, keepalive: gate})
		const res = await fetch(`${app.base}/cron/keepalive`, {headers: authorization === undefined ? {} : {Authorization: authorization}})
		expect(res.status).toBe(401)
		expect(await res.json()).toEqual({error: "unauthorized"})
		expect(gate.ping).not.toHaveBeenCalled()
	})

	it("keepalive 未設定（CRON_SECRET 無し）なら 404 を返す（fail-closed）", async () => {
		await using app = startApp({deps})
		const res = await fetch(`${app.base}/cron/keepalive`, {headers: {Authorization: `Bearer ${SECRET}`}})
		expect(res.status).toBe(404)
	})

	it("ping 失敗時は 500 を返し、原因（秘匿情報）をレスポンスに出さない", async () => {
		const gate = makeGate(() => Promise.reject(new Error("upstash token=tok_secret_value")))
		await using app = startApp({deps, keepalive: gate})
		using errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
		const res = await fetch(`${app.base}/cron/keepalive`, {headers: {Authorization: `Bearer ${SECRET}`}})
		expect(res.status).toBe(500)
		expect(await res.json()).toEqual({error: "keepalive_failed"})
		expect(errorLog).toHaveBeenCalledOnce()
	})
})
