import {asRecord, type Result} from "../domain/fieldReader.js"
import {parseWineColor, type ExpressionCategory, type WineColor} from "../domain/taxonomy.js"
import {parseWineStyle, type Vintage, type WineRecord} from "../domain/wineRecord.js"
import type {FetchedRecord, VectorStore} from "../storage/vectorStore.js"
import {byWineId, combineScores, type AxisScores} from "./combineScores.js"
import {SEARCH_AXES, validateSearchQuery, type SearchQuery} from "./searchQuery.js"

export interface SearchResultItem extends Omit<WineRecord, "name" | "color" | "importer" | "store" | "appearanceTerms" | "aromaTerms" | "tasteTerms" | "recordedAt"> {
	name: string | null
	color: WineColor | null
	/** 以下は意味検索をしたときだけ付く。 */
	score?: number
	aspectScores?: Partial<Record<ExpressionCategory, number>>
	overallScore?: number
}

export type SearchResult = Result<{items: SearchResultItem[]}>

/** Upstash の上限。 */
const TOP_K = 1000

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null)
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)
const vintageOf = (v: unknown): Vintage => (v === "NV" ? v : num(v))

/** 古い記録には無い項目があるため、欠落や型の違いは null（品種は空配列）として読む。 */
function toItems({id, metadata: m}: FetchedRecord): SearchResultItem[] {
	if (m === null) return []
	const varieties: unknown[] = Array.isArray(m["grapeVarieties"]) ? m["grapeVarieties"] : []
	return [
		{
			wineId: id,
			name: str(m["name"]),
			producer: str(m["producer"]),
			region: {country: str(m["country"]), region: str(m["region"]), subregion: str(m["subregion"]), commune: str(m["commune"])},
			vintage: vintageOf(m["vintage"]),
			color: parseWineColor(m["color"]),
			imageUrl: str(m["imageUrl"]),
			style: parseWineStyle(m["style"]),
			grapeVarieties: varieties
				.filter(v => typeof v === "object" && v !== null)
				.map(asRecord)
				.map(v => ({nameEn: str(v["nameEn"]), nameJa: str(v["nameJa"])})),
			rating: num(m["rating"]),
			alcoholPercent: num(m["alcoholPercent"]),
			drankAt: str(m["drankAt"]),
			drankPlace: str(m["drankPlace"]),
			purchasedAt: str(m["purchasedAt"]),
			impression: str(m["impression"]),
			memo: str(m["memo"]),
			nameAlt: str(m["nameAlt"]),
			producerAlt: str(m["producerAlt"]),
		},
	]
}

/** 指定された構造条件だけを完全一致で判定する。評価の無い記録は minRating を満たさない。 */
function matchesFilters(item: SearchResultItem, q: SearchQuery): boolean {
	const {grapeVariety, minRating} = q
	return (
		(["country", "region", "subregion", "commune"] as const).every(k => q.region[k] === null || q.region[k] === item.region[k]) &&
		(["color", "vintage", "style", "drankPlace"] as const).every(k => q[k] === null || q[k] === item[k]) &&
		(minRating === null || (item.rating !== null && item.rating >= minRating)) &&
		(grapeVariety === null || item.grapeVarieties.some(v => v.nameEn?.toLowerCase() === grapeVariety.toLowerCase() || v.nameJa === grapeVariety))
	)
}

export function createSearchWines({store}: {store: VectorStore}) {
	return async function searchWines(input: unknown): Promise<SearchResult> {
		const validated = validateSearchQuery(input)
		if (!validated.ok) return validated
		const q = validated.value
		const toMatches = (records: FetchedRecord[]): SearchResultItem[] => records.flatMap(toItems).filter(item => matchesFilters(item, q))

		const axisTexts = SEARCH_AXES.flatMap(axis => {
			const text = q[axis]
			return text === null ? [] : [{axis, text}]
		})
		if (axisTexts.length === 0)
			return {
				ok: true,
				items: toMatches(await store.scan("overall"))
					.toSorted(byWineId)
					.slice(0, q.limit),
			}

		const scoresById = new Map<string, AxisScores>()
		for (const {axis, text} of axisTexts) {
			for (const {id, score} of await store.query(axis, {data: text, topK: TOP_K})) {
				scoresById.getOrInsertComputed(id, () => ({}))[axis] = score
			}
		}
		if (scoresById.size === 0) return {ok: true, items: []}

		const itemsById = new Map(toMatches(await store.fetch("overall", [...scoresById.keys()])).map(item => [item.wineId, item]))
		const candidates = [...scoresById].filter(([wineId]) => itemsById.has(wineId)).map(([wineId, scores]) => ({wineId, scores}))
		const axes = axisTexts.map(({axis}) => axis)
		const items = combineScores(candidates, axes, q.weights)
			.slice(0, q.limit)
			.map(({wineId, score, scores: {overall, ...aspectScores}}) => ({
				...(itemsById.get(wineId) as SearchResultItem),
				score,
				...(axes.some(axis => axis !== "overall") && {aspectScores}),
				...(overall !== undefined && {overallScore: overall}),
			}))
		return {ok: true, items}
	}
}
