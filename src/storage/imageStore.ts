import {BlobNotFoundError, get, head, issueSignedToken, presignUrl, put} from "@vercel/blob"
import {SIGNED_UPLOAD_MAX_BYTES, SIGNED_UPLOAD_TTL_SECONDS, type ImageContentType} from "../domain/imageInput.js"

export interface StoredImageHead {
	sizeBytes: number
	contentType: string
}

export interface StoredImage {
	stream: ReadableStream<Uint8Array>
	contentType: string
	sizeBytes: number
}

export interface PresignRequest {
	pathname: string
	contentType: ImageContentType
}

export interface PresignedUpload {
	uploadUrl: string
	expiresAt: string
}

/**
 * 画像ストレージの抽象。Blob SDK はこの背後に閉じ込め、テストはフェイクで置換する。
 * 認証情報は環境変数経由のみで、ログ・応答に出さない（FR-008）。
 */
export interface ImageStore {
	head(pathname: string): Promise<StoredImageHead | null>
	put(pathname: string, bytes: Buffer, contentType: ImageContentType): Promise<void>
	get(pathname: string): Promise<StoredImage | null>
	presign(request: PresignRequest): Promise<PresignedUpload>
}

/** Vercel Blob（private）実装。認証は OIDC（BLOB_STORE_ID）または BLOB_READ_WRITE_TOKEN を SDK が環境変数から読む。 */
export function createBlobImageStore(now: () => number = Date.now): ImageStore {
	return {
		async head(pathname) {
			try {
				const result = await head(pathname)
				return {sizeBytes: result.size, contentType: result.contentType}
			} catch (e) {
				if (e instanceof BlobNotFoundError) return null
				throw e
			}
		},
		async put(pathname, bytes, contentType) {
			await put(pathname, bytes, {access: "private", contentType, addRandomSuffix: false, allowOverwrite: false})
		},
		async get(pathname) {
			const result = await get(pathname, {access: "private"})
			if (result === null || result.statusCode !== 200) return null
			return {stream: result.stream, contentType: result.blob.contentType, sizeBytes: result.blob.size}
		},
		async presign({pathname, contentType}) {
			const validUntil = now() + SIGNED_UPLOAD_TTL_SECONDS * 1000
			const token = await issueSignedToken({
				pathname,
				operations: ["put"],
				validUntil,
				allowedContentTypes: [contentType],
				maximumSizeInBytes: SIGNED_UPLOAD_MAX_BYTES,
			})
			const {presignedUrl} = await presignUrl(token, {
				access: "private",
				operation: "put",
				pathname,
				validUntil,
				allowedContentTypes: [contentType],
				maximumSizeInBytes: SIGNED_UPLOAD_MAX_BYTES,
				allowOverwrite: false,
				addRandomSuffix: false,
			})
			return {uploadUrl: presignedUrl, expiresAt: new Date(validUntil).toISOString()}
		},
	}
}
