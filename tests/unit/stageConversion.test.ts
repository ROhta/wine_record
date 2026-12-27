import {describe, it, expect} from "vite-plus/test"
import {STAGE_LABELS, TASTE_STAGE_AXES, convertTasteStage, type TasteStageAxis} from "../../src/domain/stageConversion.js"
import {JSA_TAXONOMY, type WineColor} from "../../src/domain/taxonomy.js"

/** specs/006-record-columns/contracts/conversion-tables.md の全セル表。 */
const LABELS: Record<TasteStageAxis, readonly string[]> = {
	volume: ["軽い", "やや軽い", "普通", "やや重い", "重い"],
	sweetness: ["辛い", "やや辛い", "普通", "やや甘い", "甘い"],
	fruitiness: ["スパイシー", "ややスパイシー", "普通", "ややフルーティ", "フルーティ"],
	astringency: ["控えめ", "やや控えめ", "普通", "やや強い", "強い"],
	acidity: ["まろやか", "ややまろやか", "普通", "ややシャープ", "シャープ"],
}
const EXPECTED: [TasteStageAxis, WineColor, "taste" | "aroma", string, (string | null)[]][] = [
	["volume", "white", "taste", "アタック", ["軽い", "やや軽い", "やや強い", "強い", "インパクトのある"]],
	["volume", "red", "taste", "アタック", ["軽い", "やや軽い", "やや強い", "強い", "インパクトのある"]],
	["sweetness", "white", "taste", "甘味", ["ドライ", "ソフトな", "まろやか", "豊かな", "残糖がある"]],
	["sweetness", "red", "taste", "甘味", ["ドライ", "ソフトな", "まろやかな", "豊かな", "残糖がある"]],
	["fruitiness", "white", "aroma", "香りの印象", [null, null, null, "第1アロマが強い", "第1アロマが強い"]],
	["fruitiness", "red", "aroma", "香りの印象", [null, null, null, "第1アロマが強い", "第1アロマが強い"]],
	["astringency", "white", "taste", "苦味", ["控えめ", "穏やかな", "コク(深み)を与える", "旨味をともなった", "強い(突出した)"]],
	["astringency", "red", "taste", "タンニン分", ["溶け込んだ", "シルキーな", "サラサラとした", "力強い", "収斂性のある"]],
	["acidity", "white", "taste", "酸味", ["やさしい", "爽やかな", "しっかりとした", "力強い", "ストレートな"]],
	["acidity", "red", "taste", "酸味", ["円みのある", "なめらかな", "爽やかな", "シャープな", "ストレートな"]],
]

describe("段階表現 → JSA 変換", () => {
	it("軸と段階ラベルが contracts どおりである", () => {
		expect(STAGE_LABELS).toEqual(LABELS)
		expect(TASTE_STAGE_AXES).toEqual(Object.keys(LABELS))
	})

	it.each(EXPECTED)("%s × %s の全セルが contracts どおりで、変換先はタクソノミーにある", (axis, color, category, subcategory, terms) => {
		expect(LABELS[axis].map(label => convertTasteStage(axis, label, color))).toEqual(terms.map(term => (term === null ? null : {category, subcategory, term})))
		expect(JSA_TAXONOMY[color][category].find(s => s.name === subcategory)?.terms).toEqual(expect.arrayContaining(terms.filter(t => t !== null)))
	})
})
