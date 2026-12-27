import type {ExpressionCategory} from "../domain/taxonomy.js"
import type {AspectWeights} from "./searchQuery.js"

/** 1 候補の観点別素スコア（その観点で候補に出なかった観点は欠落＝0 扱い）。 */
export interface AspectScoreInput {
	wineId: string
	scores: Partial<Record<ExpressionCategory, number>>
	/** overall 軸の素スコア（overall 未指定時・候補に出なかった場合は欠落＝0 扱い。006 D6）。 */
	overallScore?: number
}

/** 合成結果（総合スコア＋観点別内訳）。 */
export interface CombinedResult {
	wineId: string
	score: number
	aspectScores: Partial<Record<ExpressionCategory, number>>
	/** overall 軸の内訳スコア（overall 指定時かつ候補に出た場合のみ。006 D6）。 */
	overallScore?: number
}

/** 決定性のためのスコア丸め精度（小数 6 桁）。float の最下位ビットの揺れを吸収する。 */
const PRECISION = 1e6

function roundScore(s: number): number {
	return Math.round(s * PRECISION) / PRECISION
}

/**
 * 観点別スコアを合成し、決定的順位で返す。
 *
 * 総合スコア = `Σ_a (w_a · s_a) / Σ_a (w_a)`（a は **queriedAspects** = クエリ指定の全観点）。
 * 候補がある観点の表現を持たない場合 `s_a = 0`、ただし**その観点の重み w_a は分母に残す**。
 * これにより「両観点を満たすワイン > 片方のみ」が保証される（SC-002）。
 *
 * 並び順は `(round(score) desc, wineId asc)` で決定的（同点も安定・FR-011/SC-006）。
 * 重みは検証で > 0（searchQuery）。
 *
 * overall 軸（006 D6）: `overallWeight` が渡された場合のみ、独立の第 4 軸として
 * 分子・分母に加える（候補に overall スコアが無ければ 0 扱い・重みは分母に残す）。
 * 未指定（undefined）の場合は観点別のみの従来合成と同一結果になる。
 * `queriedAspects` が空でも overall 軸があれば合成できる（overall 単独指定）。
 */
export function combineScores(candidates: AspectScoreInput[], queriedAspects: readonly ExpressionCategory[], weights: AspectWeights, overallWeight?: number): CombinedResult[] {
	const denom = queriedAspects.reduce((sum, a) => sum + weights[a], 0) + (overallWeight ?? 0)
	const results: CombinedResult[] = candidates.map(c => {
		const num = queriedAspects.reduce((sum, a) => sum + weights[a] * (c.scores[a] ?? 0), 0) + (overallWeight === undefined ? 0 : overallWeight * (c.overallScore ?? 0))
		const aspectScores: Partial<Record<ExpressionCategory, number>> = {}
		for (const a of queriedAspects) {
			const s = c.scores[a]
			if (s !== undefined) aspectScores[a] = roundScore(s)
		}
		const result: CombinedResult = {wineId: c.wineId, score: roundScore(num / denom), aspectScores}
		if (overallWeight !== undefined && c.overallScore !== undefined) result.overallScore = roundScore(c.overallScore)
		return result
	})
	return results.toSorted((a, b) => b.score - a.score || (a.wineId < b.wineId ? -1 : a.wineId > b.wineId ? 1 : 0))
}
