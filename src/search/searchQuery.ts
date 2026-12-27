import {FieldReader, asRecord, type Result} from "../domain/fieldReader.js"
import {normalizeRegion, regionToParts, type RegionPath} from "../domain/region.js"
import {parseWineColor, type WineColor} from "../domain/taxonomy.js"
import {WINE_STYLE_LIST, parseWineStyle, type Vintage, type WineStyle} from "../domain/wineRecord.js"

/** 意味検索の軸。軸ごとに独立に検索し、スコアを重み付きで合成する。 */
export const SEARCH_AXES = ["appearance", "aroma", "taste", "overall"] as const
export type SearchAxis = (typeof SEARCH_AXES)[number]
export type AxisWeights = Record<SearchAxis, number>

/** 未指定の条件は null。 */
export interface SearchQuery extends Record<SearchAxis, string | null> {
	region: RegionPath
	vintage: Vintage
	color: WineColor | null
	grapeVariety: string | null
	style: WineStyle | null
	minRating: number | null
	drankPlace: string | null
	weights: AxisWeights
	limit: number
}

export type SearchQueryResult = Result<{value: SearchQuery}>

export function validateSearchQuery(input: unknown): SearchQueryResult {
	const reader = new FieldReader(input)
	const {raw, errors} = reader

	const axes = {appearance: reader.text("appearance"), aroma: reader.text("aroma"), taste: reader.text("taste"), overall: reader.text("overall")}
	const region = normalizeRegion(raw["region"])
	const filters = {
		vintage: reader.vintage(),
		color: reader.optional("color", 'color は "white" または "red" を指定してください', parseWineColor),
		grapeVariety: reader.text("grapeVariety"),
		style: reader.optional("style", `style は定義済みのスタイル（${WINE_STYLE_LIST}）を指定してください`, parseWineStyle),
		minRating: reader.optional("minRating", "minRating は 0〜5 の数値である必要があります", v => (typeof v === "number" && v >= 0 && v <= 5 ? v : null)),
		drankPlace: reader.text("drankPlace"),
	}

	const weights: AxisWeights = {appearance: 1, aroma: 1, taste: 1, overall: 1}
	const rawWeights = asRecord(raw["weights"])
	for (const axis of SEARCH_AXES) {
		const weight = rawWeights[axis] ?? 1
		if (typeof weight === "number" && Number.isFinite(weight) && weight > 0) weights[axis] = weight
		else reader.fail("weights", `${axis} の重みは 0 より大きい有限数である必要があります`)
	}
	const limit = reader.optional("limit", "limit は 1 以上の整数である必要があります", v => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null)) ?? 10

	if ([...Object.values(axes), ...regionToParts(region), ...Object.values(filters)].every(v => v === null)) {
		reader.fail("query", "観点表現（外観/香り/味わい）・overall または構造条件（産地/ヴィンテージ/色/品種/スタイル/評価下限/飲んだ場所）を最低ひとつ指定してください")
	}
	return errors.length > 0 ? {ok: false, errors} : {ok: true, value: {...axes, region, ...filters, weights, limit}}
}
