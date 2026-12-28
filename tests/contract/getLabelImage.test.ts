import {describe, it, expect} from "vite-plus/test"
import {LABEL_IMAGE_RETURN_MAX_BYTES} from "../../src/domain/imageInput.js"
import {createGetLabelImage} from "../../src/tools/getLabelImage.js"
import {makeServerDeps} from "../fixtures/deps.js"
import {makeFakeImageStore} from "../fixtures/imageStore.js"
import {connectClient, textOf} from "../fixtures/mcp.js"

const sha256 = "e".repeat(64)
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const imageBaseUrl = "https://img.example.com/images"
const imageUrl = `${imageBaseUrl}/${sha256}.jpg`

describe("get_label_image 契約", () => {
	it("正常取得: MCP image コンテンツと structuredContent", async () => {
		const {deps, imageStore} = makeServerDeps()
		imageStore.images.set(`labels/${sha256}.jpg`, {bytes: jpeg, contentType: "image/jpeg"})
		const res = await (await connectClient(deps)).callTool({name: "get_label_image", arguments: {imageUrl}})
		expect(res.isError).toBeFalsy()
		expect(res.structuredContent).toEqual({contentType: "image/jpeg", sizeBytes: jpeg.length})
		const content = res.content as {type: string; data?: string; mimeType?: string}[]
		const image = content.find(c => c.type === "image")
		expect(image?.mimeType).toBe("image/jpeg")
		expect(Buffer.from(image?.data ?? "", "base64").equals(jpeg)).toBe(true)
	})

	it("2 MiB 超過は HTTP ルートでの取得を案内するエラー", async () => {
		const big = Buffer.concat([jpeg, Buffer.alloc(LABEL_IMAGE_RETURN_MAX_BYTES)])
		const fake = makeFakeImageStore({[`labels/${sha256}.jpg`]: {bytes: big, contentType: "image/jpeg"}})
		const result = await createGetLabelImage({imageStore: fake.store, imageBaseUrl})({imageUrl})
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.errors[0]?.message).toContain("/images/")
	})

	it("存在しない画像は欠落エラー", async () => {
		const fake = makeFakeImageStore()
		const result = await createGetLabelImage({imageStore: fake.store, imageBaseUrl})({imageUrl})
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.errors[0]?.field).toBe("imageUrl")
	})

	it.each([
		["外部 URL", `https://evil.example.com/images/${sha256}.jpg`],
		["http", `http://img.example.com/images/${sha256}.jpg`],
		["ホスト前方一致を装った URL", `https://img.example.com.evil.com/images/${sha256}.jpg`],
		["パス形不正", `${imageBaseUrl}/not-a-hash.jpg`],
		["欠落", undefined],
	])("%s は検証エラー", async (_label, url) => {
		const fake = makeFakeImageStore()
		const result = await createGetLabelImage({imageStore: fake.store, imageBaseUrl})({imageUrl: url})
		expect(result.ok).toBe(false)
	})

	it("ストア未設定ではエラー", async () => {
		const result = await createGetLabelImage({imageStore: null, imageBaseUrl})({imageUrl})
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.errors[0]?.message).toContain("未設定")
	})

	it("テキストにも形式とサイズが出る", async () => {
		const {deps, imageStore} = makeServerDeps()
		imageStore.images.set(`labels/${sha256}.jpg`, {bytes: jpeg, contentType: "image/jpeg"})
		const res = await (await connectClient(deps)).callTool({name: "get_label_image", arguments: {imageUrl}})
		expect(textOf(res)).toContain("image/jpeg")
	})
})

describe("get_label_image ストリーム解放と読み取り失敗", () => {
	it("上限超過ではストリームを cancel してから返す", async () => {
		let cancelled = false
		const stream = new ReadableStream<Uint8Array>({
			cancel() {
				cancelled = true
			},
		})
		const store = {
			exists: () => Promise.resolve(false),
			presign: () => Promise.reject(new Error("unused")),
			put: () => Promise.reject(new Error("unused")),
			get: () => Promise.resolve({stream, contentType: "image/jpeg", sizeBytes: LABEL_IMAGE_RETURN_MAX_BYTES + 1}),
		}
		const result = await createGetLabelImage({imageStore: store, imageBaseUrl})({imageUrl})
		expect(result.ok).toBe(false)
		expect(cancelled).toBe(true)
	})

	it("本文読み取り失敗は構造化エラーになる", async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.error(new Error("boom"))
			},
		})
		const store = {
			exists: () => Promise.resolve(false),
			presign: () => Promise.reject(new Error("unused")),
			put: () => Promise.reject(new Error("unused")),
			get: () => Promise.resolve({stream, contentType: "image/jpeg", sizeBytes: 10}),
		}
		const result = await createGetLabelImage({imageStore: store, imageBaseUrl})({imageUrl})
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.errors[0]?.message).toContain("取得に失敗")
	})
})
