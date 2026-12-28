import {describe, it, expect, vi} from "vite-plus/test"
import {SIGNED_UPLOAD_MAX_BYTES, SIGNED_UPLOAD_TTL_SECONDS} from "../../src/domain/imageInput.js"
import {createBlobImageStore} from "../../src/storage/imageStore.js"

const {issueSignedTokenMock, presignUrlMock} = vi.hoisted(() => ({
	issueSignedTokenMock: vi.fn(),
	presignUrlMock: vi.fn(),
}))

vi.mock("@vercel/blob", () => ({
	BlobNotFoundError: class BlobNotFoundError extends Error {},
	get: vi.fn(),
	head: vi.fn(),
	issueSignedToken: issueSignedTokenMock,
	presignUrl: presignUrlMock,
	put: vi.fn(),
}))

describe("createBlobImageStore.presign", () => {
	it("単一 pathname・put のみ・5 分・5 MiB・申告形式のみ・上書き不可で署名する", async () => {
		const now = Date.parse("2026-12-28T00:00:00.000Z")
		const validUntil = now + SIGNED_UPLOAD_TTL_SECONDS * 1000
		const pathname = `labels/${"c".repeat(64)}.jpg`
		issueSignedTokenMock.mockResolvedValue("signed-token")
		presignUrlMock.mockResolvedValue({presignedUrl: "https://store.private.blob.vercel-storage.com/labels/x.jpg?signature=fake"})

		const result = await createBlobImageStore(() => now).presign({pathname, contentType: "image/jpeg"})

		expect(issueSignedTokenMock).toHaveBeenCalledWith({
			pathname,
			operations: ["put"],
			validUntil,
			allowedContentTypes: ["image/jpeg"],
			maximumSizeInBytes: SIGNED_UPLOAD_MAX_BYTES,
		})
		expect(presignUrlMock).toHaveBeenCalledWith("signed-token", {
			access: "private",
			operation: "put",
			pathname,
			validUntil,
			allowedContentTypes: ["image/jpeg"],
			maximumSizeInBytes: SIGNED_UPLOAD_MAX_BYTES,
			allowOverwrite: false,
			addRandomSuffix: false,
		})
		expect(result).toEqual({
			uploadUrl: "https://store.private.blob.vercel-storage.com/labels/x.jpg?signature=fake",
			expiresAt: new Date(validUntil).toISOString(),
		})
	})
})
