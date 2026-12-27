import {describe, it, expect} from "vite-plus/test"
import {validateSearchQuery} from "../../src/search/searchQuery.js"
import {errorFields, expectOk} from "../fixtures/result.js"

describe("validateSearchQuery", () => {
	it("未指定は既定値で埋め、文字列は trim する", () => {
		expect(expectOk(validateSearchQuery({taste: "  なめらかなタンニン  "})).value).toEqual({
			appearance: null,
			aroma: null,
			taste: "なめらかなタンニン",
			overall: null,
			region: {country: null, region: null, subregion: null, commune: null},
			vintage: null,
			color: null,
			grapeVariety: null,
			style: null,
			minRating: null,
			drankPlace: null,
			weights: {appearance: 1, aroma: 1, taste: 1, overall: 1},
			limit: 10,
		})
	})

	it("指定した条件を正規化して反映する", () => {
		const input = {overall: " 感想 ", color: "red", region: {country: "スペイン"}, grapeVariety: " ピノ・ノワール ", style: "sparkling-rose", minRating: 3.5, drankPlace: " 家 ", weights: {taste: 2, overall: 0.5}, limit: 3}
		expect(expectOk(validateSearchQuery(input)).value).toMatchObject({
			...input,
			overall: "感想",
			grapeVariety: "ピノ・ノワール",
			drankPlace: "家",
			weights: {appearance: 1, aroma: 1, taste: 2, overall: 0.5},
		})
	})

	it.each([{overall: "x"}, {vintage: "NV"}, {color: "red"}, {region: {commune: "x"}}, {grapeVariety: "Pinot Noir"}, {style: "rose"}, {minRating: 0}, {minRating: 5}, {drankPlace: "家"}])("%o だけでも検索できる", input => {
		expect(errorFields(validateSearchQuery(input))).toEqual([])
	})

	it.each([
		[{taste: "   ", region: {}}, "query"],
		[{taste: "x", weights: {taste: 0}}, "weights"],
		[{taste: "x", weights: {appearance: -1}}, "weights"],
		[{taste: "x", weights: {overall: 0}}, "weights"],
		[{taste: "x", limit: 0}, "limit"],
		[{taste: "x", color: "blue"}, "color"],
		[{taste: "x", style: "orange"}, "style"],
		[{taste: "x", vintage: "abc"}, "vintage"],
		[{taste: "x", minRating: -0.5}, "minRating"],
		[{taste: "x", minRating: 5.5}, "minRating"],
		[{taste: "x", minRating: Number.NaN}, "minRating"],
	])("%o は %s のエラーになる", (input, field) => {
		expect(errorFields(validateSearchQuery(input))).toEqual([field])
	})
})
