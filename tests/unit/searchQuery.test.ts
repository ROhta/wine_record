import {describe, it, expect} from "vite-plus/test"
import {validateSearchQuery} from "../../src/search/searchQuery.js"

describe("validateSearchQuery（FR-009 境界検証）", () => {
	it("観点表現のみ → ok・trim・既定値（limit=10・重み均等1）", () => {
		const r = validateSearchQuery({taste: "  なめらかなタンニン  "})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.taste).toBe("なめらかなタンニン")
			expect(r.value.appearance).toBeNull()
			expect(r.value.limit).toBe(10)
			expect(r.value.weights).toEqual({appearance: 1, aroma: 1, taste: 1})
			expect(r.value.color).toBeNull()
		}
	})

	it("構造条件のみ → ok（観点表現なしでも成立・FR-012）", () => {
		const r = validateSearchQuery({color: "red", region: {country: "スペイン"}})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.color).toBe("red")
			expect(r.value.region.country).toBe("スペイン")
		}
	})

	it("観点も構造も空 → エラー（最低ひとつ必須）", () => {
		const r = validateSearchQuery({taste: "   ", region: {}})
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.length).toBeGreaterThan(0)
	})

	it("weights が 0 → エラー（0 除算 NaN を排除・> 0 必須）", () => {
		const r = validateSearchQuery({taste: "x", weights: {taste: 0}})
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.some(e => e.field === "weights")).toBe(true)
	})

	it("weights が負 → エラー", () => {
		const r = validateSearchQuery({taste: "x", weights: {appearance: -1}})
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.some(e => e.field === "weights")).toBe(true)
	})

	it("limit < 1 → エラー", () => {
		const r = validateSearchQuery({taste: "x", limit: 0})
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.some(e => e.field === "limit")).toBe(true)
	})

	it("不正な color → エラー（指定されたが white/red 以外）", () => {
		const r = validateSearchQuery({color: "blue"})
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.some(e => e.field === "color")).toBe(true)
	})

	it("正の重みは反映、未指定観点は 1", () => {
		const r = validateSearchQuery({appearance: "a", taste: "t", weights: {taste: 2}})
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.value.weights).toEqual({appearance: 1, aroma: 1, taste: 2})
	})
})

describe("validateSearchQuery（006 Phase 3: 新規構造条件・overall）", () => {
	it("新規構造条件は各単独で検索が成立する（最低ひとつに含める）", () => {
		for (const input of [{grapeVariety: "Pinot Noir"}, {style: "rose"}, {minRating: 4}, {drankPlace: "家"}]) {
			expect(validateSearchQuery(input).ok).toBe(true)
		}
	})

	it("overall 単独で検索が成立し、trim される", () => {
		const r = validateSearchQuery({overall: "  海を思い出す感想  "})
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.value.overall).toBe("海を思い出す感想")
	})

	it("新規パラメータの正規化と既定値（未指定は null・overallWeight は 1）", () => {
		const r = validateSearchQuery({grapeVariety: " ピノ・ノワール ", style: "sparkling-rose", minRating: 3.5, drankPlace: " アカデミーデュバン "})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.grapeVariety).toBe("ピノ・ノワール")
			expect(r.value.style).toBe("sparkling-rose")
			expect(r.value.minRating).toBe(3.5)
			expect(r.value.drankPlace).toBe("アカデミーデュバン")
			expect(r.value.overall).toBeNull()
			expect(r.value.overallWeight).toBe(1)
		}
	})

	it("enum 外スタイル → 項目エラー", () => {
		const r = validateSearchQuery({style: "orange"})
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.some(e => e.field === "style")).toBe(true)
	})

	it("minRating が 0〜5 外 → 項目エラー（境界 0 / 5 は可）", () => {
		for (const bad of [-0.5, 5.5, Number.NaN]) {
			const r = validateSearchQuery({minRating: bad})
			expect(r.ok).toBe(false)
			if (!r.ok) expect(r.errors.some(e => e.field === "minRating")).toBe(true)
		}
		expect(validateSearchQuery({minRating: 0}).ok).toBe(true)
		expect(validateSearchQuery({minRating: 5}).ok).toBe(true)
	})

	it("weights.overall が 0 以下 → 項目エラー、正の値は反映", () => {
		const bad = validateSearchQuery({overall: "x", weights: {overall: 0}})
		expect(bad.ok).toBe(false)
		if (!bad.ok) expect(bad.errors.some(e => e.field === "weights")).toBe(true)
		const r = validateSearchQuery({overall: "x", weights: {overall: 2}})
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.value.overallWeight).toBe(2)
	})

	it("既存条件との組み合わせが成立する", () => {
		const r = validateSearchQuery({taste: "なめらか", overall: "感想", color: "red", grapeVariety: "Merlot", minRating: 4, weights: {taste: 2, overall: 0.5}})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.weights.taste).toBe(2)
			expect(r.value.overallWeight).toBe(0.5)
		}
	})
})
