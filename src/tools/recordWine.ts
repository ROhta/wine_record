import type {Result} from "../domain/fieldReader.js"
import {validateRecordInput} from "../domain/recordInput.js"
import type {ExpressionTaxonomy} from "../domain/taxonomy.js"
import {buildAspectUpserts, buildOverallUpsert} from "../storage/recordMapping.js"
import type {VectorStore} from "../storage/vectorStore.js"

export interface RecordWineDeps {
	taxonomy: ExpressionTaxonomy
	store: VectorStore
	allowedImageBaseUrl: string
	generateId: () => string
	now: () => string
}

export type RecordWineResult = Result<{wineId: string; recordedAt: string}>

export function createRecordWine({taxonomy, store, allowedImageBaseUrl, generateId, now}: RecordWineDeps) {
	return async function recordWine(input: unknown): Promise<RecordWineResult> {
		const validated = validateRecordInput(input, taxonomy, allowedImageBaseUrl)
		if (!validated.ok) return validated
		const wineId = generateId()
		const recordedAt = now()
		const record = {...validated.value, wineId, recordedAt}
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
		return {ok: true, wineId, recordedAt}
	}
}
