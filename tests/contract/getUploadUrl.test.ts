import {describe, it, expect, vi} from "vite-plus/test"
import {SIGNED_UPLOAD_MAX_BYTES} from "../../src/domain/imageInput.js"
import {createGetUploadUrl} from "../../src/tools/getUploadUrl.js"
import {makeServerDeps} from "../fixtures/deps.js"
import {makeFakeImageStore} from "../fixtures/imageStore.js"
import {connectClient, textOf} from "../fixtures/mcp.js"

const sha256 = "c".repeat(64)
const args = {contentType: "image/jpeg", sha256, sizeBytes: 123456}
const imageBaseUrl = "https://img.example.com/images"

describe("get_upload_url 契約", () => {
	it("正常発行: 単一 pathname・申告形式で発行を依頼し、imageUrl と上限を返す", async () => {
		const {deps, imageStore} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "get_upload_url", arguments: args})
		expect(res.isError).toBeFalsy()
		expect(res.structuredContent).toMatchObject({
			imageUrl: `${imageBaseUrl}/${sha256}.jpg`,
			maxSizeBytes: SIGNED_UPLOAD_MAX_BYTES,
			contentType: "image/jpeg",
			alreadyUploaded: false,
		})
		expect((res.structuredContent as {uploadUrl: string}).uploadUrl).toContain(`labels/${sha256}.jpg`)
		expect((res.structuredContent as {expiresAt: string}).expiresAt).toBeTruthy()
		expect(textOf(res)).toContain(`${imageBaseUrl}/${sha256}.jpg`)
		expect(imageStore.presigns).toMatchObject([{pathname: `labels/${sha256}.jpg`, contentType: "image/jpeg"}])
	})

	it("既存 pathname では alreadyUploaded で URL を発行しない", async () => {
		const fake = makeFakeImageStore({[`labels/${sha256}.jpg`]: {bytes: Buffer.from([0xff, 0xd8, 0xff]), contentType: "image/jpeg"}})
		const result = await createGetUploadUrl({imageStore: fake.store, imageBaseUrl})(args)
		expect(result).toMatchObject({ok: true, alreadyUploaded: true, imageUrl: `${imageBaseUrl}/${sha256}.jpg`})
		if (result.ok) {
			expect(result).not.toHaveProperty("uploadUrl")
			expect(result).not.toHaveProperty("expiresAt")
		}
		expect(fake.presigns).toHaveLength(0)
	})

	it.each([
		["不正な contentType", {...args, contentType: "image/gif"}, "contentType"],
		["不正な sha256", {...args, sha256: "xyz"}, "sha256"],
		["sizeBytes 上限超過", {...args, sizeBytes: SIGNED_UPLOAD_MAX_BYTES + 1}, "sizeBytes"],
	])("%s はフィールド別エラーで発行しない", async (_label, input, field) => {
		const fake = makeFakeImageStore()
		const result = await createGetUploadUrl({imageStore: fake.store, imageBaseUrl})(input)
		expect(result).toMatchObject({ok: false, errors: [{field}]})
		expect(fake.presigns).toHaveLength(0)
	})

	it("許可ベース未設定では exists / presign の前にエラー", async () => {
		const fake = makeFakeImageStore({[`labels/${sha256}.jpg`]: {bytes: Buffer.from([0xff, 0xd8, 0xff]), contentType: "image/jpeg"}})
		const exists = vi.spyOn(fake.store, "exists")
		const result = await createGetUploadUrl({imageStore: fake.store, imageBaseUrl: ""})(args)
		expect(result.ok).toBe(false)
		if (!result.ok) {
			expect(result.errors[0]?.field).toBe("imageBaseUrl")
			expect(result.errors[0]?.message).toContain("画像なし")
		}
		expect(exists).not.toHaveBeenCalled()
		expect(fake.presigns).toHaveLength(0)
	})

	it("ストア未設定（imageStore null）ではエラー", async () => {
		const result = await createGetUploadUrl({imageStore: null, imageBaseUrl})(args)
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.errors[0]?.message).toContain("未設定")
	})

	it("発行失敗時はエラー（記録フローは画像なしで続行できる旨）", async () => {
		const fake = makeFakeImageStore()
		fake.failPresign = true
		const result = await createGetUploadUrl({imageStore: fake.store, imageBaseUrl})(args)
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.errors[0]?.message).toContain("画像なし")
	})
})
