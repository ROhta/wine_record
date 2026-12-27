import {describe, it, expect} from "vite-plus/test"
import {combineScores} from "../../src/search/combineScores.js"

const equal = {appearance: 1, aroma: 1, taste: 1, overall: 1}

describe("combineScores", () => {
	it("スコアが無い軸も分母に残し、両軸を満たすワインを片方のみより上位にする", () => {
		const r = combineScores(
			[
				{wineId: "tasteOnly", scores: {taste: 0.9}},
				{wineId: "both", scores: {appearance: 0.8, taste: 0.8}},
			],
			["appearance", "taste"],
			equal,
		)
		expect(r).toEqual([
			{wineId: "both", score: 0.8, scores: {appearance: 0.8, taste: 0.8}},
			{wineId: "tasteOnly", score: 0.45, scores: {taste: 0.9}},
		])
	})

	it.each(["taste", "overall"] as const)("%s の重みが順位に反映される", axis => {
		const r = combineScores(
			[
				{wineId: "a", scores: {appearance: 0.9, [axis]: 0.3}}, // (0.9 + 2*0.3)/3
				{wineId: "b", scores: {appearance: 0.3, [axis]: 0.9}}, // (0.3 + 2*0.9)/3
			],
			["appearance", axis],
			{...equal, [axis]: 2},
		)
		expect(r.map(x => [x.wineId, x.score])).toEqual([
			["b", 0.7],
			["a", 0.5],
		])
	})

	it("同点は入力順に依らず wineId の昇順", () => {
		const r = combineScores(
			["b", "a", "c"].map(wineId => ({wineId, scores: {taste: 0.5}})),
			["taste"],
			equal,
		)
		expect(r.map(x => x.wineId)).toEqual(["a", "b", "c"])
	})
})
