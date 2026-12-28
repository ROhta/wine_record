import {describe, it, expect} from "vite-plus/test"
import {makeServerDeps} from "../fixtures/deps.js"
import {startApp, testAuthGate, validAuthorization} from "../fixtures/http.js"
import {jpeg, makeFakeImageStore} from "../fixtures/imageStore.js"

const sha256 = "e".repeat(64)

function start(authOn: boolean) {
	const {deps} = makeServerDeps()
	const imageStore = makeFakeImageStore({[`labels/${sha256}.jpg`]: {bytes: jpeg, contentType: "image/jpeg"}})
	return startApp({
		deps,
		images: {imageStore: imageStore.store},
		auth: authOn ? testAuthGate() : null,
	})
}

describe("GET /images ルート", () => {
	it("未認証は 401 + WWW-Authenticate", async () => {
		await using app = start(true)
		const res = await fetch(`${app.base}/images/${sha256}.jpg`)
		expect(res.status).toBe(401)
		expect(res.headers.get("www-authenticate")).toContain("resource_metadata")
	})

	it("認証付き 200 でバイト一致とヘッダ", async () => {
		await using app = start(true)
		const res = await fetch(`${app.base}/images/${sha256}.jpg`, {headers: {Authorization: validAuthorization}})
		expect(res.status).toBe(200)
		expect(res.headers.get("content-type")).toContain("image/jpeg")
		expect(res.headers.get("x-content-type-options")).toBe("nosniff")
		expect(res.headers.get("cache-control")).toBe("private, no-store")
		expect(Buffer.from(await res.arrayBuffer()).equals(jpeg)).toBe(true)
	})

	it("存在しない画像は 404", async () => {
		await using app = start(true)
		const res = await fetch(`${app.base}/images/${"f".repeat(64)}.jpg`, {headers: {Authorization: validAuthorization}})
		expect(res.status).toBe(404)
	})

	it.each(["not-a-hash.jpg", `${sha256}.gif`, `${sha256}`, "ABC.jpg"])("パス形不正 %s は 404", async file => {
		await using app = start(true)
		const res = await fetch(`${app.base}/images/${file}`, {headers: {Authorization: validAuthorization}})
		expect(res.status).toBe(404)
	})

	it("認証 OFF のローカル環境では /mcp と同じ扱い（検証なしで取得できる）", async () => {
		await using app = start(false)
		const res = await fetch(`${app.base}/images/${sha256}.jpg`)
		expect(res.status).toBe(200)
	})

	it("ストア未設定では 404", async () => {
		const {deps} = makeServerDeps()
		await using app = startApp({deps, images: {imageStore: null}, auth: null})
		const res = await fetch(`${app.base}/images/${sha256}.jpg`)
		expect(res.status).toBe(404)
	})
})
