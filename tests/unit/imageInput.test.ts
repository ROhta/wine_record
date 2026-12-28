import {createHash} from "node:crypto"
import {describe, it, expect} from "vite-plus/test"
import {BASE64_IMAGE_MAX_BYTES, SIGNED_UPLOAD_MAX_BYTES, decodeBase64Image, detectImageContentType, imagePathname, imageUrlFromBase, imageUrlToPathname, isAllowedImageUrl, validateUploadGrantInput} from "../../src/domain/imageInput.js"
import {errorFields, expectOk} from "../fixtures/result.js"

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x10, 0x00, 0x00, 0x00]), Buffer.from("WEBP")])
const sha256Of = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex")

describe("detectImageContentType", () => {
	it.each([
		["JPEG", jpeg, "image/jpeg"],
		["PNG", png, "image/png"],
		["WebP", webp, "image/webp"],
	] as const)("%s のマジックバイトを判定する", (_label, bytes, contentType) => {
		expect(detectImageContentType(bytes)).toBe(contentType)
	})

	it.each([
		["SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
		["HEIC", Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypheic")])],
		["切り詰め JPEG", Buffer.from([0xff, 0xd8])],
		["切り詰め WebP", Buffer.from("RIFF\x10\x00\x00\x00WEB")],
		["空", Buffer.alloc(0)],
		["テキスト", Buffer.from("not an image")],
	])("%s は判定できない", (_label, bytes) => {
		expect(detectImageContentType(bytes)).toBeNull()
	})
})

describe("decodeBase64Image", () => {
	it("正常な base64 をデコードし、形式・sha256・pathname を導出する", () => {
		const image = expectOk(decodeBase64Image(jpeg.toString("base64")))
		expect(image.contentType).toBe("image/jpeg")
		expect(image.bytes.equals(jpeg)).toBe(true)
		expect(image.sizeBytes).toBe(jpeg.length)
		expect(image.sha256).toBe(sha256Of(jpeg))
		expect(image.pathname).toBe(`labels/${sha256Of(jpeg)}.jpg`)
	})

	it.each([
		["PNG", png, "png"],
		["WebP", webp, "webp"],
	] as const)("%s の拡張子は %s", (_label, bytes, ext) => {
		expect(expectOk(decodeBase64Image(bytes.toString("base64"))).pathname).toBe(`labels/${sha256Of(bytes)}.${ext}`)
	})

	it("同一バイト列は同一 pathname になる", () => {
		expect(expectOk(decodeBase64Image(png.toString("base64"))).pathname).toBe(expectOk(decodeBase64Image(png.toString("base64"))).pathname)
	})

	it.each([
		["不正な文字", "!!!not-base64!!!"],
		["data URL 接頭辞", `data:image/jpeg;base64,${jpeg.toString("base64")}`],
		["空文字", ""],
		["文字列以外", 123],
		["非画像", Buffer.from("hello").toString("base64")],
	])("%s は imageBase64 の検証エラー", (_label, input) => {
		expect(errorFields(decodeBase64Image(input))).toEqual(["imageBase64"])
	})

	it("デコード後 1 MiB 超過は上限と圧縮案内を含むエラー", () => {
		const big = Buffer.concat([jpeg, Buffer.alloc(BASE64_IMAGE_MAX_BYTES)])
		const result = decodeBase64Image(big.toString("base64"))
		expect(result.ok).toBe(false)
		if (!result.ok) {
			expect(result.errors[0]?.field).toBe("imageBase64")
			expect(result.errors[0]?.message).toContain("1 MiB")
			expect(result.errors[0]?.message).toContain("圧縮")
		}
	})

	it("上限ちょうどは受理する", () => {
		const exact = Buffer.concat([jpeg, Buffer.alloc(BASE64_IMAGE_MAX_BYTES - jpeg.length)])
		expect(decodeBase64Image(exact.toString("base64")).ok).toBe(true)
	})
})

describe("validateUploadGrantInput", () => {
	const sha256 = "a".repeat(64)
	it("正常入力から pathname を導出する", () => {
		expect(expectOk(validateUploadGrantInput({contentType: "image/png", sha256, sizeBytes: 1234}))).toMatchObject({
			contentType: "image/png",
			sha256,
			sizeBytes: 1234,
			pathname: `labels/${sha256}.png`,
		})
	})

	it("上限ちょうど（5 MiB）は受理する", () => {
		expect(validateUploadGrantInput({contentType: "image/jpeg", sha256, sizeBytes: SIGNED_UPLOAD_MAX_BYTES}).ok).toBe(true)
	})

	it.each([
		["許可外 contentType", {contentType: "image/gif", sha256, sizeBytes: 1}, "contentType"],
		["contentType 欠落", {sha256, sizeBytes: 1}, "contentType"],
		["sha256 が短い", {contentType: "image/jpeg", sha256: "abc", sizeBytes: 1}, "sha256"],
		["sha256 が大文字", {contentType: "image/jpeg", sha256: "A".repeat(64), sizeBytes: 1}, "sha256"],
		["sha256 が hex 以外", {contentType: "image/jpeg", sha256: "g".repeat(64), sizeBytes: 1}, "sha256"],
		["sizeBytes 0", {contentType: "image/jpeg", sha256, sizeBytes: 0}, "sizeBytes"],
		["sizeBytes 上限超過", {contentType: "image/jpeg", sha256, sizeBytes: SIGNED_UPLOAD_MAX_BYTES + 1}, "sizeBytes"],
		["sizeBytes 非整数", {contentType: "image/jpeg", sha256, sizeBytes: 1.5}, "sizeBytes"],
	])("%s はフィールド別エラー", (_label, input, field) => {
		expect(errorFields(validateUploadGrantInput(input))).toContain(field)
	})
})

describe("imageUrl と pathname の変換", () => {
	const sha256 = "b".repeat(64)
	const base = "https://wine-record-rohta.vercel.app/images"

	it("imagePathname / imageUrlFromBase", () => {
		expect(imagePathname(sha256, "image/webp")).toBe(`labels/${sha256}.webp`)
		expect(imageUrlFromBase(base, `labels/${sha256}.webp`)).toBe(`${base}/${sha256}.webp`)
		expect(imageUrlFromBase(`${base}/`, `labels/${sha256}.jpg`)).toBe(`${base}/${sha256}.jpg`)
		// 空の末尾 ? / # があっても画像名は pathname に入り、逆変換できる
		for (const suffix of ["?", "#"]) {
			const imageUrl = imageUrlFromBase(`${base}${suffix}`, `labels/${sha256}.jpg`)
			expect(imageUrl).toBe(`${base}/${sha256}.jpg`)
			expect(imageUrlToPathname(imageUrl, `${base}${suffix}`)).toBe(`labels/${sha256}.jpg`)
		}
	})

	it("許可ベース内の URL を pathname へ逆変換する", () => {
		expect(imageUrlToPathname(`${base}/${sha256}.jpg`, base)).toBe(`labels/${sha256}.jpg`)
	})

	it.each([
		["外部 URL", `https://evil.example.com/images/${sha256}.jpg`],
		["http", `http://wine-record-rohta.vercel.app/images/${sha256}.jpg`],
		["ホスト前方一致を装った URL", `https://wine-record-rohta.vercel.app.evil.com/images/${sha256}.jpg`],
		["パス形不正", `${base}/not-a-hash.jpg`],
		["拡張子不正", `${base}/${sha256}.gif`],
		["余分なパス", `${base}/sub/${sha256}.jpg`],
		["クエリ付き", `${base}/${sha256}.jpg?x=1`],
	])("%s は対象外（null）", (_label, url) => {
		expect(imageUrlToPathname(url, base)).toBeNull()
	})

	it("isAllowedImageUrl は許可ベース空なら全拒否", () => {
		expect(isAllowedImageUrl(`${base}/${sha256}.jpg`, base)).toBe(true)
		expect(isAllowedImageUrl(`${base}/${sha256}.jpg`, "")).toBe(false)
	})
})
