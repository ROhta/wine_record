import type {AxisWeights, SearchAxis} from "./searchQuery.js"

export type AxisScores = Partial<Record<SearchAxis, number>>

export interface ScoredWine {
	wineId: string
	scores: AxisScores
}

export const byWineId = (a: {wineId: string}, b: {wineId: string}): number => (a.wineId < b.wineId ? -1 : a.wineId > b.wineId ? 1 : 0)

/** 順位が浮動小数点の誤差で揺れないよう、小数 6 桁に丸める。 */
const roundScore = (score: number): number => Math.round(score * 1e6) / 1e6

/**
 * 軸ごとのスコアを重み付きで平均し、スコアの降順（同点は wineId の昇順）に並べる。
 * スコアが無い軸は 0 とし、重みは分母に残す。こうすると、全軸を満たすワインが片方だけのワインより上に来る。
 */
export function combineScores(candidates: readonly ScoredWine[], axes: readonly SearchAxis[], weights: AxisWeights): (ScoredWine & {score: number})[] {
	const sum = (value: (axis: SearchAxis) => number): number => axes.reduce((total, axis) => total + value(axis), 0)
	const totalWeight = sum(axis => weights[axis])
	return candidates
		.map(({wineId, scores}) => ({
			wineId,
			score: roundScore(sum(axis => weights[axis] * (scores[axis] ?? 0)) / totalWeight),
			scores: Object.fromEntries(Object.entries(scores).map(([axis, score]) => [axis, roundScore(score)])),
		}))
		.toSorted((a, b) => b.score - a.score || byWineId(a, b))
}
