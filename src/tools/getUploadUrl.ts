import {failResult, type Result} from "../domain/fieldReader.js"
import {SIGNED_UPLOAD_MAX_BYTES, imageUrlFromBase, validateUploadGrantInput, type ImageContentType} from "../domain/imageInput.js"
import type {ImageStore} from "../storage/imageStore.js"

interface GetUploadUrlDeps {
	/** `null` なら画像ストア未設定（Preview / ローカル）。 */
	imageStore: ImageStore | null
	imageBaseUrl: string
}

interface UploadGrant {
	uploadUrl?: string
	imageUrl: string
	expiresAt?: string
	maxSizeBytes: number
	contentType: ImageContentType
	alreadyUploaded: boolean
}

export type GetUploadUrlResult = Result<UploadGrant>

export function createGetUploadUrl({imageStore, imageBaseUrl}: GetUploadUrlDeps) {
	return async function getUploadUrl(input: unknown): Promise<GetUploadUrlResult> {
		const validated = validateUploadGrantInput(input)
		if (!validated.ok) return validated
		const {contentType, pathname} = validated
		if (imageBaseUrl === "") {
			return failResult("imageBaseUrl", "画像の許可ベース URL が未設定のため署名 URL を発行できません。記録は画像なしで続行できます")
		}
		const imageUrl = imageUrlFromBase(imageBaseUrl, pathname)
		if (imageStore === null) {
			return failResult("imageStore", "画像ストアが未設定のため署名 URL を発行できません。記録は画像なしで続行できます")
		}
		try {
			if (await imageStore.exists(pathname)) {
				return {ok: true, imageUrl, maxSizeBytes: SIGNED_UPLOAD_MAX_BYTES, contentType, alreadyUploaded: true}
			}
			const {uploadUrl, expiresAt} = await imageStore.presign({pathname, contentType})
			return {ok: true, uploadUrl, imageUrl, expiresAt, maxSizeBytes: SIGNED_UPLOAD_MAX_BYTES, contentType, alreadyUploaded: false}
		} catch (e) {
			console.warn(`署名 URL の発行に失敗しました: ${Error.isError(e) ? e.message : String(e)}`)
			return failResult("imageStore", "署名 URL の発行に失敗しました。記録は画像なしで続行できます")
		}
	}
}
