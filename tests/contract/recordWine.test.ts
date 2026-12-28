import {describe, it, expect, vi} from "vite-plus/test"
import {createRecordWine} from "../../src/tools/recordWine.js"
import {makeRecordWineDeps, makeServerDeps} from "../fixtures/deps.js"
import {connectClient, textOf} from "../fixtures/mcp.js"
import {makeFakeStore} from "../fixtures/vectorStore.js"
import {makeFakeImageStore} from "../fixtures/imageStore.js"

const args = {name: "Chablis", color: "white", vintage: "2020", appearanceTerms: ["澄んだ"], aromaTerms: ["閉じている"], tasteTerms: ["軽い"]}

describe("record_wine 契約", () => {
	it("wineId/recordedAt を返し、overall の後に観点別の namespace へ書く", async () => {
		const {deps, upserts} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "record_wine", arguments: args})
		expect(res.isError).toBeFalsy()
		expect(res.structuredContent).toEqual({wineId: "wine-123", recordedAt: "2026-06-18T00:00:00.000Z"})
		expect(upserts.map(u => [u.namespace, u.item.id])).toEqual(["overall", "appearance", "aroma", "taste"].map(namespace => [namespace, "wine-123"]))
	})

	it("不正な入力は構造化されたエラーを返し、保存しない", async () => {
		const {deps, upserts} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "record_wine", arguments: {color: "white"}})
		expect(res).toMatchObject({isError: true, structuredContent: {errors: [{field: "name"}]}})
		expect(textOf(res)).toBe("name: ワイン名は必須です")
		expect(upserts).toHaveLength(0)
	})

	it("観点別の書き込みが失敗しても、overall に書けていれば記録は成立し、警告を出す", async () => {
		const {store, upserts} = makeFakeStore()
		const upsert: typeof store.upsert = (namespace, item) => (namespace === "overall" ? store.upsert(namespace, item) : Promise.reject(new Error("aspect namespace down")))
		using warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const result = await createRecordWine(makeRecordWineDeps({...store, upsert}))(args)
		expect(result.ok).toBe(true)
		expect(upserts.map(u => u.namespace)).toEqual(["overall"])
		expect(warn).toHaveBeenCalledTimes(3)
	})
})

describe("record_wine imageBase64 契約", () => {
	const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
	const imageBase64 = jpeg.toString("base64")

	it("base64 付き保存で導出 imageUrl が記録と応答に入る", async () => {
		const {deps, upserts, imageStore} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "record_wine", arguments: {...args, imageBase64}})
		expect(res.isError).toBeFalsy()
		const imageUrl = (res.structuredContent as {imageUrl: string}).imageUrl
		expect(imageUrl).toMatch(/^https:\/\/img\.example\.com\/images\/[0-9a-f]{64}\.jpg$/)
		expect(imageStore.puts).toHaveLength(1)
		const overall = upserts.find(u => u.namespace === "overall")
		expect(overall?.item.metadata["imageUrl"]).toBe(imageUrl)
	})

	it("既存 pathname ではアップロードを省略する", async () => {
		const {deps, imageStore} = makeServerDeps()
		const client = await connectClient(deps)
		await client.callTool({name: "record_wine", arguments: {...args, imageBase64}})
		const res = await client.callTool({name: "record_wine", arguments: {...args, imageBase64}})
		expect(res.isError).toBeFalsy()
		expect(imageStore.puts).toHaveLength(1)
	})

	it("アップロード失敗時は画像なしで記録が成立し imageWarning が返る", async () => {
		const {deps, upserts, imageStore} = makeServerDeps()
		imageStore.failPut = true
		using _warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const res = await (await connectClient(deps)).callTool({name: "record_wine", arguments: {...args, imageBase64}})
		expect(res.isError).toBeFalsy()
		expect(res.structuredContent).toMatchObject({wineId: "wine-123"})
		expect((res.structuredContent as {imageWarning: string}).imageWarning).toBeTruthy()
		expect(res.structuredContent).not.toHaveProperty("imageUrl")
		expect(upserts.find(u => u.namespace === "overall")?.item.metadata["imageUrl"]).toBeNull()
	})

	it("許可ベース URL が空の場合はアップロードせず欠落通知付きで保存する", async () => {
		const {store, upserts} = makeFakeStore()
		const imageStore = makeFakeImageStore()
		const result = await createRecordWine({...makeRecordWineDeps(store, imageStore), allowedImageBaseUrl: ""})({...args, imageBase64})
		expect(result.ok).toBe(true)
		if (result.ok) {
			expect(result.imageWarning).toContain("許可ベース URL が未設定")
			expect(result).not.toHaveProperty("imageUrl")
		}
		expect(imageStore.puts).toHaveLength(0)
		expect(upserts.find(u => u.namespace === "overall")?.item.metadata["imageUrl"]).toBeNull()
	})

	it("同一画像の並行記録で put が上書き拒否されても保存済みとして扱う", async () => {
		const {store, upserts} = makeFakeStore()
		const fake = makeFakeImageStore()
		// exists の後に並行記録が保存し、put が上書き拒否される状況を再現する
		const racingStore = {
			...fake.store,
			put: async (pathname: string, bytes: Buffer, contentType: "image/jpeg" | "image/png" | "image/webp") => {
				fake.images.set(pathname, {bytes: Buffer.from(bytes), contentType})
				throw new Error("blob already exists")
			},
		}
		const result = await createRecordWine({...makeRecordWineDeps(store, fake), imageStore: racingStore})({...args, imageBase64})
		expect(result.ok).toBe(true)
		if (result.ok) {
			expect(result.imageWarning).toBeUndefined()
			expect(result.imageUrl).toMatch(/^https:\/\/img\.example\.com\/images\/[0-9a-f]{64}\.jpg$/)
		}
		expect(upserts.find(u => u.namespace === "overall")?.item.metadata["imageUrl"]).toBe(result.ok ? result.imageUrl : null)
	})

	it("記録検証エラー時はアップロードも保存もしない", async () => {
		const {deps, upserts, imageStore} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "record_wine", arguments: {color: "white", imageBase64}})
		expect(res.isError).toBe(true)
		expect(imageStore.puts).toHaveLength(0)
		expect(upserts).toHaveLength(0)
	})

	it.each([
		["サイズ超過", Buffer.concat([jpeg, Buffer.alloc(1024 * 1024)]).toString("base64")],
		["非画像", Buffer.from("hello").toString("base64")],
		["不正 base64", "!!!"],
	])("%s は imageBase64 の検証エラーで保存しない", async (_label, bad) => {
		const {deps, upserts, imageStore} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "record_wine", arguments: {...args, imageBase64: bad}})
		expect(res).toMatchObject({isError: true, structuredContent: {errors: [{field: "imageBase64"}]}})
		expect(imageStore.puts).toHaveLength(0)
		expect(upserts).toHaveLength(0)
	})

	it("imageUrl と imageBase64 の同時指定は拒否する", async () => {
		const {deps, upserts} = makeServerDeps()
		const res = await (
			await connectClient(deps)
		).callTool({
			name: "record_wine",
			arguments: {...args, imageBase64, imageUrl: `https://img.example.com/images/${"d".repeat(64)}.jpg`},
		})
		expect(res.isError).toBe(true)
		expect(upserts).toHaveLength(0)
	})
})

describe("record_wine ストア未設定", () => {
	it("imageBase64 付きでも欠落通知付きで記録が成立する", async () => {
		const {store, upserts} = makeFakeStore()
		const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
		const result = await createRecordWine({...makeRecordWineDeps(store), imageStore: null})({...args, imageBase64: jpeg.toString("base64")})
		expect(result.ok).toBe(true)
		if (result.ok) expect(result.imageWarning).toContain("未設定")
		expect(upserts).toHaveLength(4)
	})
})
