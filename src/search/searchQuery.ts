import {EXPRESSION_CATEGORIES, parseWineColor, type ExpressionCategory, type WineColor} from "../domain/taxonomy.js"
import {asRecord, cleanOptionalString, normalizeRegion, regionToParts, type RegionPath} from "../domain/region.js"
import {normalizeVintage} from "../domain/vintage.js"
import {parseWineStyle, type Vintage, type WineStyle} from "../domain/wineRecord.js"
import type {FieldError} from "../domain/recordInput.js"

/** 観点ごとの重み（解決済み・未指定は 1）。 */
export type AspectWeights = Record<ExpressionCategory, number>

/** 検証・正規化済みの検索クエリ。 */
export interface SearchQuery {
	/** 観点別の表現（自然文・未指定は null）。 */
	appearance: string | null
	aroma: string | null
	taste: string | null
	/** 構造的絞り込み（各層は不明なら null）。 */
	region: RegionPath
	vintage: Vintage
	color: WineColor | null
	/** 品種の絞り込み（英名・日本語名と exact 一致。未指定は null。006 D6）。 */
	grapeVariety: string | null
	/** スタイルの絞り込み（exact 一致。未指定は null。006 D6）。 */
	style: WineStyle | null
	/** 評価下限（0〜5。評価なし記録は除外。未指定は null。006 D6）。 */
	minRating: number | null
	/** 飲んだ場所の絞り込み（exact 一致。未指定は null。006 D6）。 */
	drankPlace: string | null
	/** 全体テキストへの意味検索フレーズ（明示指定時のみ overall をクエリ。未指定は null。006 D6）。 */
	overall: string | null
	/** 観点重み（> 0・未指定は 1）。 */
	weights: AspectWeights
	/** overall 軸の重み（> 0・未指定は 1）。 */
	overallWeight: number
	/** 返却件数上限（≥ 1・未指定は既定 10）。 */
	limit: number
}

export type SearchQueryResult = {ok: true; value: SearchQuery} | {ok: false; errors: FieldError[]}

/** 既定の返却件数（FR-008）。 */
const DEFAULT_LIMIT = 10

/** 観点表現が指定されているか（FR-012 判定にも使う）。 */
export function hasAspectPhrases(q: SearchQuery): boolean {
	return EXPRESSION_CATEGORIES.some(c => q[c] !== null)
}

/** 構造条件が指定されているか（006 の新規条件を含む）。 */
export function hasStructuralFilter(q: SearchQuery): boolean {
	return regionToParts(q.region).length > 0 || q.vintage !== null || q.color !== null || q.grapeVariety !== null || q.style !== null || q.minRating !== null || q.drankPlace !== null
}

/** 意味検索（観点表現または overall）が指定されているか。 */
export function hasSemanticQuery(q: SearchQuery): boolean {
	return hasAspectPhrases(q) || q.overall !== null
}

/** weights を解決する。未指定の観点は 1。各重みは `> 0` の有限数として検証し、満たさなければ errors に積む。 */
function resolveWeights(raw: unknown, errors: FieldError[]): {weights: AspectWeights; overallWeight: number} {
	const obj = asRecord(raw)
	const weights: AspectWeights = {appearance: 1, aroma: 1, taste: 1}
	for (const c of EXPRESSION_CATEGORIES) {
		const v = obj[c]
		if (v === undefined || v === null) continue
		if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
			errors.push({field: "weights", message: `${c} の重みは 0 より大きい有限数である必要があります`})
			continue
		}
		weights[c] = v
	}
	let overallWeight = 1
	const ov = obj["overall"]
	if (ov !== undefined && ov !== null) {
		if (typeof ov !== "number" || !Number.isFinite(ov) || ov <= 0) {
			errors.push({field: "weights", message: "overall の重みは 0 より大きい有限数である必要があります"})
		} else {
			overallWeight = ov
		}
	}
	return {weights, overallWeight}
}

/** 構造条件の style を解釈する。未指定は null、enum 外はエラー（006 D6）。 */
function resolveStyle(raw: unknown, errors: FieldError[]): WineStyle | null {
	if (raw === undefined || raw === null || raw === "") return null
	const style = parseWineStyle(raw)
	if (style === null) errors.push({field: "style", message: "style は定義済みのスタイル（red / white / rose / sparkling-white / sparkling-rose / sparkling-red / fortified / flavored）を指定してください"})
	return style
}

/** 評価下限を解釈する。未指定は null、0〜5 外はエラー（006 D6）。 */
function resolveMinRating(raw: unknown, errors: FieldError[]): number | null {
	if (raw === undefined || raw === null) return null
	if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 5) {
		errors.push({field: "minRating", message: "minRating は 0〜5 の数値である必要があります"})
		return null
	}
	return raw
}

/** 構造条件の color を解釈する。未指定は null、指定が white/red 以外はエラー。 */
function resolveColor(raw: unknown, errors: FieldError[]): WineColor | null {
	if (raw === undefined || raw === null || raw === "") return null
	const color = parseWineColor(raw)
	if (color === null) errors.push({field: "color", message: 'color は "white" または "red" を指定してください'})
	return color
}

function resolveLimit(raw: unknown, errors: FieldError[]): number {
	if (raw === undefined || raw === null) return DEFAULT_LIMIT
	if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
		errors.push({field: "limit", message: "limit は 1 以上の整数である必要があります"})
		return DEFAULT_LIMIT
	}
	return raw
}

/**
 * 検索クエリ（型不定）を検証・正規化する。
 * 観点表現（appearance/aroma/taste）・overall または構造条件
 * （region/vintage/color/grapeVariety/style/minRating/drankPlace）の**最低ひとつ**が必須（FR-009・006 D6）。
 * 全フィールドのエラーを収集して返す。構造条件の正規化・型は 001 ドメインを再利用する。
 */
export function validateSearchQuery(input: unknown): SearchQueryResult {
	const errors: FieldError[] = []
	const obj = asRecord(input)

	const appearance = cleanOptionalString(obj["appearance"])
	const aroma = cleanOptionalString(obj["aroma"])
	const taste = cleanOptionalString(obj["taste"])

	const region = normalizeRegion(obj["region"])

	let vintage: Vintage = null
	try {
		vintage = normalizeVintage(obj["vintage"])
	} catch (e) {
		errors.push({field: "vintage", message: e instanceof Error ? e.message : "不正なヴィンテージです"})
	}

	const color = resolveColor(obj["color"], errors)
	const grapeVariety = cleanOptionalString(obj["grapeVariety"])
	const style = resolveStyle(obj["style"], errors)
	const minRating = resolveMinRating(obj["minRating"], errors)
	const drankPlace = cleanOptionalString(obj["drankPlace"])
	const overall = cleanOptionalString(obj["overall"])
	const {weights, overallWeight} = resolveWeights(obj["weights"], errors)
	const limit = resolveLimit(obj["limit"], errors)

	const hasAspect = appearance !== null || aroma !== null || taste !== null
	const hasStructural = regionToParts(region).length > 0 || vintage !== null || color !== null || grapeVariety !== null || style !== null || minRating !== null || drankPlace !== null
	if (!hasAspect && overall === null && !hasStructural) {
		errors.push({field: "query", message: "観点表現（外観/香り/味わい）・overall または構造条件（産地/ヴィンテージ/色/品種/スタイル/評価下限/飲んだ場所）を最低ひとつ指定してください"})
	}

	if (errors.length > 0) return {ok: false, errors}

	return {ok: true, value: {appearance, aroma, taste, region, vintage, color, grapeVariety, style, minRating, drankPlace, overall, weights, overallWeight, limit}}
}
