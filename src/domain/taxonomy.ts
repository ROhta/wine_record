// 実行時の fs 読み込みはサーバーレスのバンドルに同梱されないため、import で取り込む。
import rawTaxonomy from "../data/jsa-taxonomy.json" with {type: "json"}

export type WineColor = "white" | "red"

export function parseWineColor(raw: unknown): WineColor | null {
	return raw === "white" || raw === "red" ? raw : null
}

export const EXPRESSION_CATEGORIES = ["appearance", "aroma", "taste"] as const
export type ExpressionCategory = (typeof EXPRESSION_CATEGORIES)[number]

export interface ExpressionSubcategory {
	name: string
	/** 試験での選択用語数。参考情報で、検証には使わない。 */
	selectCount: number
	terms: readonly string[]
}

export type ColorTaxonomy = Record<ExpressionCategory, readonly ExpressionSubcategory[]>

export interface ExpressionTaxonomy extends Record<WineColor, ColorTaxonomy> {
	version: string
}

/** JSA「テイスティング用語選択用紙」（白用・赤用）の語彙。 */
export const JSA_TAXONOMY: ExpressionTaxonomy = rawTaxonomy
