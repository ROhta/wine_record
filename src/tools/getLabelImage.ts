import type {Result} from "../domain/fieldReader.js"
import {LABEL_IMAGE_RETURN_MAX_BYTES, imageUrlToPathname} from "../domain/imageInput.js"
import type {ImageStore} from "../storage/imageStore.js"

export interface GetLabelImageDeps {
	imageStore: ImageStore | null
	imageBaseUrl: string
}

export interface LabelImage {
	base64: string
	contentType: string
	sizeBytes: number
}

export type GetLabelImageResult = Result<LabelImage>

/** 保存済みラベル画像の取得（読み取り専用）。許可ベース外 URL は取得に使えない（FR-005）。 */
export function createGetLabelImage({imageStore, imageBaseUrl}: GetLabelImageDeps) {
	return async function getLabelImage(input: unknown): Promise<GetLabelImageResult> {
		const raw = typeof input === "object" && input !== null ? (input as Record<string, unknown>)["imageUrl"] : undefined
		const pathname = typeof raw === "string" ? imageUrlToPathname(raw, imageBaseUrl) : null
		if (pathname === null) {
			return {ok: false, errors: [{field: "imageUrl", message: "imageUrl は記録に保存されたラベル画像 URL（許可ベース内）を指定してください"}]}
		}
		if (imageStore === null) {
			return {ok: false, errors: [{field: "imageStore", message: "画像ストアが未設定のため画像を取得できません"}]}
		}
		let stored
		try {
			stored = await imageStore.get(pathname)
		} catch (e) {
			console.warn(`ラベル画像の取得に失敗しました: ${Error.isError(e) ? e.message : String(e)}`)
			return {ok: false, errors: [{field: "imageUrl", message: "ラベル画像の取得に失敗しました"}]}
		}
		if (stored === null) {
			return {ok: false, errors: [{field: "imageUrl", message: "ラベル画像が存在しません（未アップロードの可能性があります）"}]}
		}
		if (stored.sizeBytes > LABEL_IMAGE_RETURN_MAX_BYTES) {
			await stored.stream.cancel().catch(() => undefined)
			return {
				ok: false,
				errors: [{field: "imageUrl", message: `画像が返却上限（2 MiB）を超えています。認証付き HTTP ルート ${raw as string} から取得してください`}],
			}
		}
		let bytes: Buffer
		try {
			bytes = Buffer.from(await new Response(stored.stream).arrayBuffer())
		} catch (e) {
			console.warn(`ラベル画像の読み取りに失敗しました: ${Error.isError(e) ? e.message : String(e)}`)
			return {ok: false, errors: [{field: "imageUrl", message: "ラベル画像の取得に失敗しました"}]}
		}
		return {ok: true, base64: bytes.toString("base64"), contentType: stored.contentType, sizeBytes: stored.sizeBytes}
	}
}
