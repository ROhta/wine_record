import {describe, it, expect} from "vite-plus/test"
import {convertTasteStage, convertTasteStages, TASTE_STAGE_AXES, STAGE_LABELS} from "../../src/domain/stageConversion.js"
import type {TasteStageAxis} from "../../src/domain/stageConversion.js"
import type {ExpressionCategory, WineColor} from "../../src/domain/taxonomy.js"
import rawTaxonomy from "../../src/data/jsa-taxonomy.json" with {type: "json"}
import {parseTaxonomy} from "../../src/domain/taxonomyLoader.js"

/**
 * spec 006 T001: 段階表現 → JSA 変換表の contracts 突合。
 * オラクルは specs/006-record-columns/contracts/conversion-tables.md の全セル表。
 * 変換先タグがタクソノミーの当該 color・カテゴリ・サブカテゴリ内に
 * 存在することも併せて担保する。
 */
const taxonomy = parseTaxonomy(rawTaxonomy)

/** 軸ごとの段階ラベル（値域。contracts の表の行順）。 */
const LABELS: Record<TasteStageAxis, readonly string[]> = {
	volume: ["軽い", "やや軽い", "普通", "やや重い", "重い"],
	sweetness: ["辛い", "やや辛い", "普通", "やや甘い", "甘い"],
	fruitiness: ["スパイシー", "ややスパイシー", "普通", "ややフルーティ", "フルーティ"],
	astringency: ["控えめ", "やや控えめ", "普通", "やや強い", "強い"],
	acidity: ["まろやか", "ややまろやか", "普通", "ややシャープ", "シャープ"],
}

interface ExpectedCell {
	category: ExpressionCategory
	subcategory: string
	/** 段階ラベル順の変換先（null は変換なし = 未変換 no-mapping）。 */
	terms: readonly (string | null)[]
}

/** contracts の段階変換全セル表（軸 × color）。 */
const EXPECTED: Record<TasteStageAxis, Record<WineColor, ExpectedCell>> = {
	volume: {
		white: {category: "taste", subcategory: "アタック", terms: ["軽い", "やや軽い", "やや強い", "強い", "インパクトのある"]},
		red: {category: "taste", subcategory: "アタック", terms: ["軽い", "やや軽い", "やや強い", "強い", "インパクトのある"]},
	},
	sweetness: {
		white: {category: "taste", subcategory: "甘味", terms: ["ドライ", "ソフトな", "まろやか", "豊かな", "残糖がある"]},
		red: {category: "taste", subcategory: "甘味", terms: ["ドライ", "ソフトな", "まろやかな", "豊かな", "残糖がある"]},
	},
	fruitiness: {
		white: {category: "aroma", subcategory: "香りの印象", terms: [null, null, null, "第1アロマが強い", "第1アロマが強い"]},
		red: {category: "aroma", subcategory: "香りの印象", terms: [null, null, null, "第1アロマが強い", "第1アロマが強い"]},
	},
	astringency: {
		white: {
			category: "taste",
			subcategory: "苦味",
			terms: ["控えめ", "穏やかな", "コク(深み)を与える", "旨味をともなった", "強い(突出した)"],
		},
		red: {
			category: "taste",
			subcategory: "タンニン分",
			terms: ["溶け込んだ", "シルキーな", "サラサラとした", "力強い", "収斂性のある"],
		},
	},
	acidity: {
		white: {category: "taste", subcategory: "酸味", terms: ["やさしい", "爽やかな", "しっかりとした", "力強い", "ストレートな"]},
		red: {category: "taste", subcategory: "酸味", terms: ["円みのある", "なめらかな", "爽やかな", "シャープな", "ストレートな"]},
	},
}

describe("段階表現 → JSA 変換（spec 006 T001 / FR-004）", () => {
	it("軸の一覧と段階ラベル値域が contracts どおりである", () => {
		expect(TASTE_STAGE_AXES.toSorted()).toEqual(Object.keys(LABELS).toSorted())
		for (const axis of TASTE_STAGE_AXES) {
			expect(STAGE_LABELS[axis]).toEqual(LABELS[axis])
		}
	})

	for (const axis of Object.keys(LABELS) as TasteStageAxis[]) {
		for (const color of ["white", "red"] as const) {
			it(`${axis} × ${color} の全セルが contracts どおりに変換される`, () => {
				const expected = EXPECTED[axis][color]
				for (const [i, label] of LABELS[axis].entries()) {
					const result = convertTasteStage(axis, label, color)
					const term = expected.terms[i]
					if (term === null || term === undefined) {
						expect(result).toEqual({status: "unconverted", axis, label, reason: "no-mapping"})
					} else {
						expect(result).toEqual({
							status: "converted",
							axis,
							label,
							category: expected.category,
							subcategory: expected.subcategory,
							term,
						})
					}
				}
			})

			it(`${axis} × ${color} の変換先タグがタクソノミーの当該サブカテゴリ内に存在する`, () => {
				const expected = EXPECTED[axis][color]
				const sub = taxonomy[color][expected.category].find(s => s.name === expected.subcategory)
				expect(sub, `${color}/${expected.category}/${expected.subcategory}`).toBeDefined()
				for (const label of LABELS[axis]) {
					const result = convertTasteStage(axis, label, color)
					if (result.status === "converted") {
						expect(sub?.terms).toContain(result.term)
					}
				}
			})
		}
	}

	it("「不明」は未入力として無視され、未変換にも載らない", () => {
		for (const axis of TASTE_STAGE_AXES) {
			expect(convertTasteStage(axis, "不明", "white")).toEqual({status: "ignored", axis, label: "不明"})
			expect(convertTasteStage(axis, "不明", "red")).toEqual({status: "ignored", axis, label: "不明"})
		}
		const batch = convertTasteStages({volume: "不明", acidity: "不明"}, "red")
		expect(batch.converted).toEqual([])
		expect(batch.unconverted).toEqual([])
	})

	it("果実味の普通・スパイシー側は未変換（no-mapping）になる", () => {
		for (const label of ["スパイシー", "ややスパイシー", "普通"]) {
			expect(convertTasteStage("fruitiness", label, "white").status).toBe("unconverted")
			expect(convertTasteStage("fruitiness", label, "red").status).toBe("unconverted")
		}
	})

	it("値域外のラベルは例外になる（検証は呼び出し側の責務）", () => {
		expect(() => convertTasteStage("volume", "とても重い", "red")).toThrow()
		expect(() => convertTasteStage("acidity", "軽い", "white")).toThrow()
	})

	it("複数軸の一括変換は変換済みと未変換一覧を返す", () => {
		const batch = convertTasteStages({volume: "重い", fruitiness: "普通", astringency: "控えめ"}, "red")
		expect(batch.converted.map(c => c.term)).toEqual(["インパクトのある", "溶け込んだ"])
		expect(batch.unconverted).toEqual([{field: "tasteStages.fruitiness", value: "普通", reason: "no-mapping"}])
	})
})
