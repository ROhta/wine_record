import {EXPRESSION_CATEGORIES, type ExpressionCategory, type WineColor} from "../domain/taxonomy.js"
import type {RegionPath} from "../domain/region.js"
import {parseWineStyle, type GrapeVariety, type Vintage, type WineStyle} from "../domain/wineRecord.js"
import type {FieldError} from "../domain/recordInput.js"
import type {Metadata, VectorStore} from "../storage/vectorStore.js"
import {validateSearchQuery, hasAspectPhrases, hasSemanticQuery, hasStructuralFilter, type SearchQuery} from "./searchQuery.js"
import {combineScores, type AspectScoreInput} from "./combineScores.js"

/** 検索結果 1 件。表示情報は `overall` メタデータ（001）から復元する。拡張項目（006）は欠落時 null / 空配列。 */
export interface SearchResultItem {
	wineId: string
	name: string | null
	producer: string | null
	region: RegionPath
	vintage: Vintage
	color: WineColor | null
	imageUrl: string | null
	style: WineStyle | null
	grapeVarieties: GrapeVariety[]
	rating: number | null
	alcoholPercent: number | null
	drankAt: string | null
	drankPlace: string | null
	purchasedAt: string | null
	impression: string | null
	memo: string | null
	nameAlt: string | null
	producerAlt: string | null
	/** 意味検索（観点 and/or overall）時のみ（構造のみ検索では付かない・FR-012）。 */
	score?: number
	/** 観点別内訳（観点クエリ時のみ・FR-006）。 */
	aspectScores?: Partial<Record<ExpressionCategory, number>>
	/** overall 軸の内訳スコア（overall 指定時かつ候補に出た場合のみ・006 D6）。 */
	overallScore?: number
}

export type SearchResult = {ok: true; items: SearchResultItem[]} | {ok: false; errors: FieldError[]}

export interface SearchWinesDeps {
	store: VectorStore
	/** 観点クエリの候補プール上限（topK）。既定 1000（Upstash 上限・research D6）。 */
	candidateTopK?: number
}

const DEFAULT_TOPK = 1000

function str(v: unknown): string | null {
	return typeof v === "string" && v !== "" ? v : null
}

function colorFromMeta(m: Metadata): WineColor | null {
	const c = m["color"]
	return c === "white" || c === "red" ? (c as WineColor) : null
}

function vintageFromMeta(m: Metadata): Vintage {
	const v = m["vintage"]
	if (typeof v === "number") return v
	if (v === "NV") return "NV"
	return null
}

function regionFromMeta(m: Metadata): RegionPath {
	return {country: str(m["country"]), region: str(m["region"]), subregion: str(m["subregion"]), commune: str(m["commune"])}
}

function num(v: unknown): number | null {
	return typeof v === "number" && Number.isFinite(v) ? v : null
}

/** 品種配列を防御的に読む（欠落・型不一致は空配列、要素の型不一致は null として読む・FR-010）。 */
function grapeVarietiesFromMeta(m: Metadata): GrapeVariety[] {
	const v = m["grapeVarieties"]
	if (!Array.isArray(v)) return []
	const out: GrapeVariety[] = []
	for (const e of v) {
		if (typeof e !== "object" || e === null) continue
		const pair = e as Record<string, unknown>
		out.push({nameEn: str(pair["nameEn"]), nameJa: str(pair["nameJa"])})
	}
	return out
}

function toItem(wineId: string, m: Metadata): SearchResultItem {
	return {
		wineId,
		name: str(m["name"]),
		producer: str(m["producer"]),
		region: regionFromMeta(m),
		vintage: vintageFromMeta(m),
		color: colorFromMeta(m),
		imageUrl: str(m["imageUrl"]),
		style: parseWineStyle(m["style"]),
		grapeVarieties: grapeVarietiesFromMeta(m),
		rating: num(m["rating"]),
		alcoholPercent: num(m["alcoholPercent"]),
		drankAt: str(m["drankAt"]),
		drankPlace: str(m["drankPlace"]),
		purchasedAt: str(m["purchasedAt"]),
		impression: str(m["impression"]),
		memo: str(m["memo"]),
		nameAlt: str(m["nameAlt"]),
		producerAlt: str(m["producerAlt"]),
	}
}

/** 構造条件の exact 一致（FR-004・原則 IV）。指定された層・色・年だけを厳密一致で判定する。 */
function matchesStructural(m: Metadata, q: SearchQuery): boolean {
	if (q.color !== null && colorFromMeta(m) !== q.color) return false
	const r = regionFromMeta(m)
	if (q.region.country !== null && r.country !== q.region.country) return false
	if (q.region.region !== null && r.region !== q.region.region) return false
	if (q.region.subregion !== null && r.subregion !== q.region.subregion) return false
	if (q.region.commune !== null && r.commune !== q.region.commune) return false
	if (q.vintage !== null && vintageFromMeta(m) !== q.vintage) return false
	if (q.style !== null && parseWineStyle(m["style"]) !== q.style) return false
	if (q.drankPlace !== null && str(m["drankPlace"]) !== q.drankPlace) return false
	if (q.minRating !== null) {
		const rating = num(m["rating"])
		if (rating === null || rating < q.minRating) return false // 評価なしは除外（006 D6）
	}
	if (q.grapeVariety !== null) {
		const target = q.grapeVariety
		const hit = grapeVarietiesFromMeta(m).some(v => (v.nameEn !== null && v.nameEn.toLowerCase() === target.toLowerCase()) || v.nameJa === target)
		if (!hit) return false
	}
	return true
}

const byWineId = (a: {wineId: string}, b: {wineId: string}): number => (a.wineId < b.wineId ? -1 : a.wineId > b.wineId ? 1 : 0)

/**
 * 観点独立のワイン類似検索（読み取り専用・FR-010）。
 * - 意味検索あり（観点表現 and/or overall）: 観点ごとに独立に意味検索（FR-001）、
 *   overall 指定時のみ overall namespace も独立軸としてクエリ（006 D6）→ 候補は和集合 →
 *   overall ハイドレート → 構造 exact フィルタ → 合成（combineScores）→ 決定的順位 → limit 件。
 *   overall 未指定時は overall を一切クエリせず、観点別検索は従来どおり。
 * - 意味検索なし（構造のみ・FR-012）: overall を scan → 構造 exact フィルタ → wineId 昇順 → limit 件（順位なし）。
 */
export function createSearchWines(deps: SearchWinesDeps) {
	const topK = deps.candidateTopK ?? DEFAULT_TOPK
	return async function searchWines(input: unknown): Promise<SearchResult> {
		const validated = validateSearchQuery(input)
		if (!validated.ok) return {ok: false, errors: validated.errors}
		const q = validated.value

		// 構造のみ（FR-012）: overall を走査し exact フィルタ → wineId 昇順（意味順位なし）。
		if (!hasSemanticQuery(q)) {
			const all = await deps.store.scan("overall")
			const items = all
				.filter((r): r is {id: string; metadata: Metadata} => r.metadata !== null && matchesStructural(r.metadata, q))
				.map(r => toItem(r.id, r.metadata))
				.sort(byWineId)
			return {ok: true, items: items.slice(0, q.limit)}
		}

		// 意味検索: 観点ごとに独立に意味検索（観点をまたいで混ぜない・FR-001）。
		// overall は明示指定時のみ独立軸としてクエリする（006 D6。未指定時は従来どおり不変）。
		const queriedAspects = EXPRESSION_CATEGORIES.filter(c => q[c] !== null)
		const scoresByWine = new Map<string, Partial<Record<ExpressionCategory, number>>>()
		for (const a of queriedAspects) {
			const hits = await deps.store.query(a, {data: q[a] as string, topK})
			for (const h of hits) {
				const entry = scoresByWine.get(h.id) ?? {}
				entry[a] = h.score
				scoresByWine.set(h.id, entry)
			}
		}
		const overallScoresByWine = new Map<string, number>()
		if (q.overall !== null) {
			const hits = await deps.store.query("overall", {data: q.overall, topK})
			for (const h of hits) overallScoresByWine.set(h.id, h.score)
		}
		const candidateIds = [...new Set([...scoresByWine.keys(), ...overallScoresByWine.keys()])]
		if (candidateIds.length === 0) return {ok: true, items: []}

		// overall からハイドレート（表示情報＋構造フィルタの源）。
		const fetched = await deps.store.fetch("overall", candidateIds)
		const metaById = new Map(fetched.filter((f): f is {id: string; metadata: Metadata} => f.metadata !== null).map(f => [f.id, f.metadata] as const))

		const candidates: AspectScoreInput[] = []
		for (const id of candidateIds) {
			const m = metaById.get(id)
			if (m === undefined) continue // overall に無い候補は表示できないため除外
			if (hasStructuralFilter(q) && !matchesStructural(m, q)) continue // 構造 exact（原則 IV）
			const candidate: AspectScoreInput = {wineId: id, scores: scoresByWine.get(id) ?? {}}
			const overallScore = overallScoresByWine.get(id)
			if (overallScore !== undefined) candidate.overallScore = overallScore
			candidates.push(candidate)
		}

		const items = combineScores(candidates, queriedAspects, q.weights, q.overall !== null ? q.overallWeight : undefined)
			.slice(0, q.limit)
			.map(c => {
				const item: SearchResultItem = {...toItem(c.wineId, metaById.get(c.wineId) as Metadata), score: c.score}
				if (hasAspectPhrases(q)) item.aspectScores = c.aspectScores
				if (c.overallScore !== undefined) item.overallScore = c.overallScore
				return item
			})
		return {ok: true, items}
	}
}
