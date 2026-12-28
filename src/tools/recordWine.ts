import type {Result} from "../domain/fieldReader.js"
import {imageUrlFromBase} from "../domain/imageInput.js"
import {validateRecordInput} from "../domain/recordInput.js"
import type {ExpressionTaxonomy} from "../domain/taxonomy.js"
import type {ImageStore} from "../storage/imageStore.js"
import {buildAspectUpserts, buildOverallUpsert} from "../storage/recordMapping.js"
import type {VectorStore} from "../storage/vectorStore.js"

export interface RecordWineDeps {
	taxonomy: ExpressionTaxonomy
	store: VectorStore
	allowedImageBaseUrl: string
	/** `null` なら画像ストア未設定。imageBase64 付き記録は欠落通知付きで成立する。 */
	imageStore: ImageStore | null
	generateId: () => string
	now: () => string
}

export type RecordWineResult = Result<{wineId: string; recordedAt: string; imageUrl?: string; imageWarning?: string}>

export function createRecordWine({taxonomy, store, allowedImageBaseUrl, imageStore, generateId, now}: RecordWineDeps) {
	return async function recordWine(input: unknown): Promise<RecordWineResult> {
		const validated = validateRecordInput(input, taxonomy, allowedImageBaseUrl)
		if (!validated.ok) return validated
		const wineId = generateId()
		const recordedAt = now()
		// 検証 → アップロード → 記録保存。アップロード失敗時は画像なしで記録を成立させる（FR-006）
		let imageUrl = validated.value.imageUrl
		let imageWarning: string | undefined
		if (validated.image !== null) {
			if (imageStore === null) {
				imageWarning = "画像ストアが未設定のため、ラベル画像は保存されませんでした"
			} else if (allowedImageBaseUrl === "") {
				// 空ベースから相対 URL を生成して保存しない（get_upload_url と同じ判定）
				imageWarning = "画像の許可ベース URL が未設定のため、ラベル画像は保存されませんでした"
			} else {
				try {
					if ((await imageStore.head(validated.image.pathname)) === null) {
						try {
							await imageStore.put(validated.image.pathname, validated.image.bytes, validated.image.contentType)
						} catch (e) {
							// 同一画像の並行記録が先に保存した場合、上書き拒否でも保存済みとして扱う
							if ((await imageStore.head(validated.image.pathname)) === null) throw e
						}
					}
					imageUrl = imageUrlFromBase(allowedImageBaseUrl, validated.image.pathname)
				} catch (e) {
					console.warn(`ラベル画像のアップロードに失敗しました: ${Error.isError(e) ? e.message : String(e)}`)
					imageWarning = "ラベル画像のアップロードに失敗したため、画像なしで記録しました"
				}
			}
		}
		const record = {...validated.value, imageUrl, wineId, recordedAt}
		await store.upsert("overall", buildOverallUpsert(record))
		// 正本の overall は書けているので、観点別の失敗は警告に留める（観点別の検索に出なくなるだけ）
		await Promise.all(
			buildAspectUpserts(record).map(async ({namespace, item}) => {
				try {
					await store.upsert(namespace, item)
				} catch (e) {
					console.warn(`観点別 namespace への upsert に失敗しました (namespace=${namespace}): ${Error.isError(e) ? e.message : String(e)}`)
				}
			}),
		)
		return {
			ok: true,
			wineId,
			recordedAt,
			...(validated.image !== null && imageWarning === undefined && imageUrl !== null ? {imageUrl} : {}),
			...(imageWarning === undefined ? {} : {imageWarning}),
		}
	}
}
