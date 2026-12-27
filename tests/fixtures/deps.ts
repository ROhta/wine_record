import {createRecordWine, type RecordWineDeps} from "../../src/tools/recordWine.js"
import {validateRecordInput} from "../../src/domain/recordInput.js"
import {getJsaTaxonomy} from "../../src/tools/getJsaTaxonomy.js"
import {createSearchWines} from "../../src/search/searchWines.js"
import {createGetLabelImage} from "../../src/tools/getLabelImage.js"
import {createGetUploadUrl} from "../../src/tools/getUploadUrl.js"
import {makeFakeImageStore, type FakeImageStore} from "./imageStore.js"
import type {McpServerDeps} from "../../src/server.js"
import type {VectorStore} from "../../src/storage/vectorStore.js"
import type {ExpressionTaxonomy} from "../../src/domain/taxonomy.js"
import {testTaxonomy} from "./taxonomy.js"
import {makeFakeStore, type RecordedUpsert} from "./vectorStore.js"

export const allowedImageBaseUrl = "https://img.example.com/images"

export function makeRecordWineDeps(store: VectorStore, imageStore: FakeImageStore = makeFakeImageStore()): RecordWineDeps {
	return {
		taxonomy: testTaxonomy,
		store,
		allowedImageBaseUrl,
		imageStore: imageStore.store,
		generateId: () => "wine-123",
		now: () => "2026-06-18T00:00:00.000Z",
	}
}

/** McpServerDeps 一式。`upserts` で副作用を検証できる。 */
export function makeServerDeps(taxonomy: ExpressionTaxonomy = testTaxonomy): {deps: McpServerDeps; upserts: RecordedUpsert[]; imageStore: FakeImageStore} {
	const {store, upserts} = makeFakeStore()
	const imageStore = makeFakeImageStore()
	const deps: McpServerDeps = {
		recordWine: createRecordWine({...makeRecordWineDeps(store, imageStore), taxonomy}),
		previewRecord: input => validateRecordInput(input, taxonomy, allowedImageBaseUrl),
		getJsaTaxonomy: input => getJsaTaxonomy(input, taxonomy),
		searchWines: createSearchWines({store}),
		getUploadUrl: createGetUploadUrl({imageStore: imageStore.store, imageBaseUrl: allowedImageBaseUrl}),
		getLabelImage: createGetLabelImage({imageStore: imageStore.store, imageBaseUrl: allowedImageBaseUrl}),
	}
	return {deps, upserts, imageStore}
}
