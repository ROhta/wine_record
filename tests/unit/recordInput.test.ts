import {describe, it, expect} from "vite-plus/test"
import {validateRecordInput, type ValidationResult} from "../../src/domain/recordInput.js"
import {JSA_TAXONOMY} from "../../src/domain/taxonomy.js"
import {errorFields, expectOk} from "../fixtures/result.js"

const validate = (input: unknown): ValidationResult => validateRecordInput(input, JSA_TAXONOMY, "https://img.example.com")
const white = {name: "W", color: "white"}
const red = {name: "W", color: "red"}

const EMPTY = {
	producer: null,
	region: {country: null, region: null, subregion: null, commune: null},
	vintage: null,
	importer: null,
	store: null,
	appearanceTerms: [],
	aromaTerms: [],
	tasteTerms: [],
	imageUrl: null,
	style: null,
	grapeVarieties: [],
	rating: null,
	alcoholPercent: null,
	drankAt: null,
	purchasedAt: null,
	drankPlace: null,
	impression: null,
	memo: null,
	nameAlt: null,
	producerAlt: null,
}

describe("validateRecordInput", () => {
	it("name と color だけで受理し、未入力は null / 空配列になる", () => {
		expect(expectOk(validate({...white, imageUrl: null, drankPlace: "  "}))).toEqual({ok: true, value: {...white, ...EMPTY}, unconverted: [], image: null})
	})

	it("全項目を正規化して受理する", () => {
		const input = {
			name: "Chablis",
			color: "white",
			vintage: "NV",
			region: {country: "France", region: "Bourgogne"},
			appearanceTerms: ["澄んだ"],
			aromaTerms: ["閉じている"],
			tasteTerms: ["軽い"],
			imageUrl: "https://img.example.com/labels/abc.jpg",
			style: "rose",
			grapeVarieties: [
				{nameEn: "Grenache", nameJa: "グルナッシュ"},
				{nameEn: null, nameJa: "ムールヴェードル"},
			],
			rating: 0,
			alcoholPercent: 13.5,
			drankAt: "2026-01-02",
			purchasedAt: "2025-12-20",
			drankPlace: "アカデミーデュバン",
			impression: "果実味が豊か",
			memo: "再購入したい",
			nameAlt: "Rosé Wine",
			producerAlt: "ドメーヌ・X",
		}
		expect(expectOk(validate({...input, name: " Chablis ", drankPlace: " アカデミーデュバン "})).value).toEqual({...EMPTY, ...input, region: {...EMPTY.region, ...input.region}})
	})

	it("エラーを全件集める（color が決まらなければ語彙は照合しない）", () => {
		expect(errorFields(validate({color: "rose", aromaTerms: ["未知の香り"], imageUrl: "http://evil.example.com/x.jpg"}))).toEqual(["name", "color", "imageUrl"])
	})

	it.each([
		["color と style の両方省略", {color: undefined}, "color"],
		["語彙外の用語", {aromaTerms: ["存在しない香り"]}, "aromaTerms"],
		["別 color の用語", {aromaTerms: ["ブラックベリー"]}, "aromaTerms"],
		["構造化タグの不正なサブカテゴリ", {tasteTerms: [{subcategory: "存在しない", term: "力強い"}]}, "tasteTerms"],
		["構造化タグのサブカテゴリに無い用語", {tasteTerms: [{subcategory: "酸味", term: "ドライ"}]}, "tasteTerms"],
		["サフィックス偽装ドメインの画像", {imageUrl: "https://img.example.com.evil.com/x.jpg"}, "imageUrl"],
		["評価が範囲外（5 超）", {rating: 5.5}, "rating"],
		["評価が範囲外（負数）", {rating: -0.5}, "rating"],
		["評価が 0.5 刻みでない", {rating: 3.3}, "rating"],
		["未知のスタイル", {style: "orange"}, "style"],
		["品種が 6 件", {grapeVarieties: Array.from({length: 6}, () => ({nameEn: "V"}))}, "grapeVarieties"],
		["品種ペアが両方空", {grapeVarieties: [{nameEn: " ", nameJa: null}]}, "grapeVarieties"],
		["アルコール度数が 0", {alcoholPercent: 0}, "alcoholPercent"],
		["アルコール度数が 100 超", {alcoholPercent: 101}, "alcoholPercent"],
		["アルコール度数が文字列", {alcoholPercent: "13"}, "alcoholPercent"],
		["飲んだ日の形式不正", {drankAt: "2026/01/02"}, "drankAt"],
		["飲んだ日が実在しない日付", {drankAt: "2026-02-30"}, "drankAt"],
		["買った日が実在しない日付", {purchasedAt: "2026-13-01"}, "purchasedAt"],
		["段階ラベルが値域外", {tasteStages: {acidity: "強い"}}, "tasteStages.acidity"],
		["段階表現の未知の軸", {tasteStages: {body: "強い"}}, "tasteStages"],
		["香りの自由記述が配列でない", {aromaDescriptors: "Lemon"}, "aromaDescriptors"],
	])("項目単位エラー: %s", (_label, patch, field) => {
		expect(errorFields(validate({...white, ...patch}))).toEqual([field])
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
		expect(expectOk(validate({name: "W", style})).value.color).toBe(color)
	})
})

describe("段階表現・香りの自由記述の変換", () => {
	it("段階表現を軸・色ごとに変換する", () => {
		const {value, unconverted} = expectOk(validate({...red, tasteStages: {volume: "重い", sweetness: "甘い", fruitiness: "フルーティ", astringency: "強い", acidity: "シャープ"}}))
		expect(value.tasteTerms).toEqual(["インパクトのある", "残糖がある", "収斂性のある", "ストレートな"])
		expect(value.aromaTerms).toEqual(["第1アロマが強い"])
		expect(unconverted).toEqual([])
	})

	it("変換先が無い段階と語は未変換に載せ、「不明」は無視する", () => {
		const {value, unconverted} = expectOk(validate({...white, tasteStages: {fruitiness: "普通", astringency: "不明"}, aromaDescriptors: ["Lemon, Grapefruit", "UnknownWord"]}))
		expect(value).toMatchObject({aromaTerms: ["柑橘類"], tasteTerms: []})
		expect(unconverted).toEqual([
			{field: "tasteStages.fruitiness", value: "普通", reason: "no-mapping"},
			{field: "aromaDescriptors", value: "UnknownWord", reason: "no-mapping"},
		])
	})

	it("構造化形式の明示タグは、同じサブカテゴリの変換だけを抑える", () => {
		const {value, unconverted} = expectOk(validate({...red, tasteTerms: [{subcategory: "酸味", term: "力強い"}], tasteStages: {acidity: "まろやか", astringency: "控えめ"}}))
		expect(value.tasteTerms).toEqual(["力強い", "溶け込んだ"])
		expect(unconverted).toEqual([{field: "tasteStages.acidity", value: "まろやか", reason: "superseded-by-explicit"}])
	})

	it("文字列の明示タグは変換を抑えず、変換結果と同じなら 1 つにまとめる", () => {
		const {value, unconverted} = expectOk(validate({...red, tasteTerms: ["力強い", "溶け込んだ"], tasteStages: {acidity: "まろやか", astringency: "控えめ"}}))
		expect(value.tasteTerms).toEqual(["力強い", "溶け込んだ", "円みのある"])
		expect(unconverted).toEqual([])
	})

	it("selectCount（白の果実・花・植物は 4）を超えても切り捨てない", () => {
		const {value} = expectOk(validate({...white, aromaDescriptors: ["Pear", "Green apple", "White peach", "Muscat", "Apricot", "Lychee"]}))
		expect(value.aromaTerms).toHaveLength(6)
	})
})
