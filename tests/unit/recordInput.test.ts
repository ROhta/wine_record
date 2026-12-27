import {describe, it, expect} from "vite-plus/test"
import {validateRecordInput} from "../../src/domain/recordInput.js"
import type {ExpressionTaxonomy} from "../../src/domain/taxonomy.js"
import rawTaxonomy from "../../src/data/jsa-taxonomy.json" with {type: "json"}
import {parseTaxonomy} from "../../src/domain/taxonomyLoader.js"

const tax: ExpressionTaxonomy = {
	version: "test",
	white: {
		appearance: [{name: "清澄度", selectCount: 1, terms: ["澄んだ", "濁った"]}],
		aroma: [{name: "第一印象", selectCount: 1, terms: ["閉じている"]}],
		taste: [{name: "アタック", selectCount: 1, terms: ["軽い"]}],
	},
	red: {
		appearance: [{name: "清澄度", selectCount: 1, terms: ["澄んだ"]}],
		aroma: [{name: "第一印象", selectCount: 1, terms: ["閉じている"]}],
		taste: [{name: "タンニン分", selectCount: 1, terms: ["緻密"]}],
	},
}
const BASE = "https://img.example.com"

const validInput = {
	name: " Chablis ",
	color: "white",
	vintage: "2020",
	region: {country: "France", region: "Bourgogne"},
	appearanceTerms: ["澄んだ"],
	aromaTerms: ["閉じている"],
	tasteTerms: ["軽い"],
	imageUrl: "https://img.example.com/labels/abc.jpg",
}

describe("validateRecordInput", () => {
	it("妥当な入力を正規化して受理する", () => {
		const r = validateRecordInput(validInput, tax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.name).toBe("Chablis")
			expect(r.value.color).toBe("white")
			expect(r.value.vintage).toBe(2020)
			expect(r.value.region.country).toBe("France")
			expect(r.value.imageUrl).toBe("https://img.example.com/labels/abc.jpg")
		}
	})

	it("name 欠落・color 不正・imageUrl 不正を全件収集する（color 不正時は語彙照合スキップ）", () => {
		const r = validateRecordInput({color: "rose", aromaTerms: ["未知の香り"], imageUrl: "http://evil.example.com/x.jpg"}, tax, BASE)
		expect(r.ok).toBe(false)
		if (!r.ok) {
			const fields = r.errors.map(e => e.field)
			expect(fields).toContain("name")
			expect(fields).toContain("color")
			expect(fields).toContain("imageUrl")
			expect(fields).not.toContain("aromaTerms")
		}
	})

	it("color 妥当なら JSA 語彙外の用語を弾く", () => {
		const r = validateRecordInput({...validInput, aromaTerms: ["存在しない香り"]}, tax, BASE)
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.some(e => e.field === "aromaTerms")).toBe(true)
	})

	it('vintage "NV" を受理する', () => {
		const r = validateRecordInput({...validInput, vintage: "NV"}, tax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.value.vintage).toBe("NV")
	})

	it("imageUrl はホスト完全一致を要求し、サフィックス偽装ドメインを弾く", () => {
		const evil = validateRecordInput({...validInput, imageUrl: "https://img.example.com.evil.com/x.jpg"}, tax, BASE)
		expect(evil.ok).toBe(false)
		if (!evil.ok) expect(evil.errors.some(e => e.field === "imageUrl")).toBe(true)

		const okr = validateRecordInput({...validInput, imageUrl: "https://img.example.com/labels/abc.jpg"}, tax, BASE)
		expect(okr.ok).toBe(true)
	})
})

/**
 * spec 006 T007: 拡張項目の検証・color 導出・段階/香り変換マージ。
 * 変換先タグの実在を前提にするため実タクソノミーで検証する（quickstart 2・3）。
 */
const realTax = parseTaxonomy(rawTaxonomy)

const extendedInput = {
	name: "ロゼワイン",
	style: "rose",
	grapeVarieties: [
		{nameEn: "Grenache", nameJa: "グルナッシュ"},
		{nameEn: "Syrah", nameJa: null},
		{nameEn: null, nameJa: "ムールヴェードル"},
	],
	rating: 4.5,
	alcoholPercent: 13.5,
	drankAt: "2026-01-02",
	purchasedAt: "2025-12-20",
	drankPlace: " アカデミーデュバン ",
	impression: "果実味が豊か",
	memo: "再購入したい",
	nameAlt: "Rosé Wine",
	producerAlt: "ドメーヌ・X",
}

describe("validateRecordInput 拡張項目（spec 006）", () => {
	it("拡張項目の全項目を受理し正規化する（color は style から導出）", () => {
		const r = validateRecordInput(extendedInput, realTax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.color).toBe("red")
			expect(r.value.style).toBe("rose")
			expect(r.value.grapeVarieties).toEqual([
				{nameEn: "Grenache", nameJa: "グルナッシュ"},
				{nameEn: "Syrah", nameJa: null},
				{nameEn: null, nameJa: "ムールヴェードル"},
			])
			expect(r.value.rating).toBe(4.5)
			expect(r.value.alcoholPercent).toBe(13.5)
			expect(r.value.drankAt).toBe("2026-01-02")
			expect(r.value.purchasedAt).toBe("2025-12-20")
			expect(r.value.drankPlace).toBe("アカデミーデュバン")
			expect(r.value.impression).toBe("果実味が豊か")
			expect(r.value.memo).toBe("再購入したい")
			expect(r.value.nameAlt).toBe("Rosé Wine")
			expect(r.value.producerAlt).toBe("ドメーヌ・X")
			expect(r.unconverted).toEqual([])
		}
	})

	it("拡張項目なし・一部のみでも受理し、未入力は null / 空配列になる", () => {
		const none = validateRecordInput({name: "W", color: "white"}, realTax, BASE)
		expect(none.ok).toBe(true)
		if (none.ok) {
			expect(none.value.style).toBeNull()
			expect(none.value.grapeVarieties).toEqual([])
			expect(none.value.rating).toBeNull()
			expect(none.value.alcoholPercent).toBeNull()
			expect(none.value.drankAt).toBeNull()
			expect(none.value.purchasedAt).toBeNull()
			expect(none.value.drankPlace).toBeNull()
			expect(none.value.impression).toBeNull()
			expect(none.value.memo).toBeNull()
			expect(none.value.nameAlt).toBeNull()
			expect(none.value.producerAlt).toBeNull()
			expect(none.unconverted).toEqual([])
		}
		const partial = validateRecordInput({name: "W", color: "red", rating: 0, drankPlace: "  "}, realTax, BASE)
		expect(partial.ok).toBe(true)
		if (partial.ok) {
			expect(partial.value.rating).toBe(0)
			expect(partial.value.drankPlace).toBeNull()
		}
	})

	it.each([
		["評価が範囲外（5 超）", {rating: 5.5}, "rating"],
		["評価が範囲外（負数）", {rating: -0.5}, "rating"],
		["評価が 0.5 刻みでない", {rating: 3.3}, "rating"],
		["未知のスタイル", {style: "orange"}, "style"],
		["品種が 6 件", {grapeVarieties: Array.from({length: 6}, (_, i) => ({nameEn: `V${String(i)}`, nameJa: null}))}, "grapeVarieties"],
		["品種ペアが両方空", {grapeVarieties: [{nameEn: " ", nameJa: null}]}, "grapeVarieties"],
		["アルコール度数が 0", {alcoholPercent: 0}, "alcoholPercent"],
		["アルコール度数が 100 超", {alcoholPercent: 101}, "alcoholPercent"],
		["アルコール度数が文字列", {alcoholPercent: "13"}, "alcoholPercent"],
		["飲んだ日の形式不正", {drankAt: "2026/01/02"}, "drankAt"],
		["飲んだ日が実在しない日付", {drankAt: "2026-02-30"}, "drankAt"],
		["買った日が実在しない日付", {purchasedAt: "2026-13-01"}, "purchasedAt"],
		["段階ラベルが値域外", {tasteStages: {acidity: "強い"}}, "tasteStages.acidity"],
	])("項目単位エラー: %s", (_label, patch, field) => {
		const r = validateRecordInput({name: "W", color: "white", ...patch}, realTax, BASE)
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.map(e => e.field)).toContain(field)
	})

	it.each([
		["red", "red"],
		["white", "white"],
		["rose", "red"],
		["sparkling-white", "white"],
		["sparkling-rose", "red"],
		["sparkling-red", "red"],
		["fortified", "white"],
		["flavored", "red"],
	])("color 省略時は style %s から %s を導出する", (style, color) => {
		const r = validateRecordInput({name: "W", style}, realTax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.value.color).toBe(color)
	})

	it("明示 color が style からの導出より優先される", () => {
		const r = validateRecordInput({name: "W", style: "rose", color: "white"}, realTax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.value.color).toBe("white")
	})

	it("color と style の両方省略はエラーになる", () => {
		const r = validateRecordInput({name: "W"}, realTax, BASE)
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.map(e => e.field)).toContain("color")
	})

	it("段階表現を軸・色ごとに JSA タグへ変換してマージする", () => {
		const r = validateRecordInput(
			{
				name: "W",
				color: "red",
				tasteStages: {volume: "重い", sweetness: "甘い", fruitiness: "フルーティ", astringency: "強い", acidity: "シャープ"},
			},
			realTax,
			BASE,
		)
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.tasteTerms).toEqual(expect.arrayContaining(["インパクトのある", "残糖がある", "収斂性のある", "ストレートな"]))
			expect(r.value.aromaTerms).toContain("第1アロマが強い")
			expect(r.unconverted).toEqual([])
		}
	})

	it("果実味の普通・スパイシー側は未変換一覧に載り、「不明」は無視される", () => {
		const r = validateRecordInput({name: "W", color: "white", tasteStages: {fruitiness: "普通", astringency: "不明"}}, realTax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.aromaTerms).not.toContain("第1アロマが強い")
			expect(r.unconverted).toEqual([{field: "tasteStages.fruitiness", value: "普通", reason: "no-mapping"}])
		}
	})

	it("香り自由記述を辞書引きして変換し、変換できない語を未変換一覧に載せる", () => {
		const r = validateRecordInput({name: "W", color: "white", aromaDescriptors: ["Lemon, Grapefruit", "UnknownWord"]}, realTax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.aromaTerms).toEqual(["柑橘類"])
			expect(r.unconverted).toEqual([{field: "aromaDescriptors", value: "UnknownWord", reason: "no-mapping"}])
		}
		const red = validateRecordInput({name: "W", color: "red", aromaDescriptors: ["Lemon"]}, realTax, BASE)
		expect(red.ok).toBe(true)
		if (red.ok) expect(red.unconverted).toEqual([{field: "aromaDescriptors", value: "Lemon", reason: "no-mapping"}])
	})

	it("構造化形式の明示タグは当該サブカテゴリの変換のみ抑制する（superseded-by-explicit）", () => {
		const r = validateRecordInput(
			{
				name: "W",
				color: "red",
				tasteTerms: [{subcategory: "酸味", term: "力強い"}],
				tasteStages: {acidity: "まろやか", astringency: "控えめ"},
			},
			realTax,
			BASE,
		)
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.tasteTerms).toContain("力強い")
			expect(r.value.tasteTerms).toContain("溶け込んだ")
			expect(r.value.tasteTerms).not.toContain("円みのある")
			expect(r.unconverted).toEqual([{field: "tasteStages.acidity", value: "まろやか", reason: "superseded-by-explicit"}])
		}
	})

	it("従来形式の曖昧な文字列タグは変換を抑制しない", () => {
		const r = validateRecordInput({name: "W", color: "red", tasteTerms: ["力強い"], tasteStages: {acidity: "まろやか", astringency: "控えめ"}}, realTax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.tasteTerms).toEqual(expect.arrayContaining(["力強い", "円みのある", "溶け込んだ"]))
			expect(r.unconverted).toEqual([])
		}
	})

	it.each([
		["不正なサブカテゴリ", {subcategory: "存在しない", term: "力強い"}],
		["サブカテゴリ内に無いタグ", {subcategory: "酸味", term: "溶け込んだ"}],
	])("構造化形式の明示タグが不正なら項目エラー: %s", (_label, term) => {
		const r = validateRecordInput({name: "W", color: "red", tasteTerms: [term]}, realTax, BASE)
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.errors.map(e => e.field)).toContain("tasteTerms")
	})

	it("変換タグが明示タグと同一なら重複排除で吸収し未変換に載せない", () => {
		const r = validateRecordInput({name: "W", color: "red", tasteTerms: ["溶け込んだ"], tasteStages: {astringency: "控えめ"}}, realTax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.value.tasteTerms).toEqual(["溶け込んだ"])
			expect(r.unconverted).toEqual([])
		}
	})

	it("selectCount を超える変換タグも切り捨てない", () => {
		// 白「特徴（果実・花・植物）」の selectCount は 4。6 語変換されても全て残る
		const r = validateRecordInput({name: "W", color: "white", aromaDescriptors: ["Pear", "Green apple", "White peach", "Muscat", "Apricot", "Lychee"]}, realTax, BASE)
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.value.aromaTerms).toHaveLength(6)
	})
})
