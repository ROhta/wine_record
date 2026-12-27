import type {ExpressionCategory, WineColor} from "./taxonomy.js"

export const TASTE_STAGE_AXES = ["volume", "sweetness", "fruitiness", "astringency", "acidity"] as const
export type TasteStageAxis = (typeof TASTE_STAGE_AXES)[number]

export const STAGE_LABELS: Record<TasteStageAxis, readonly string[]> = {
	volume: ["軽い", "やや軽い", "普通", "やや重い", "重い"],
	sweetness: ["辛い", "やや辛い", "普通", "やや甘い", "甘い"],
	fruitiness: ["スパイシー", "ややスパイシー", "普通", "ややフルーティ", "フルーティ"],
	astringency: ["控えめ", "やや控えめ", "普通", "やや強い", "強い"],
	acidity: ["まろやか", "ややまろやか", "普通", "ややシャープ", "シャープ"],
}

/** 未入力として扱うラベル。 */
export const UNKNOWN_STAGE_LABEL = "不明"

interface ConversionCell {
	category: ExpressionCategory
	subcategory: string
	/** STAGE_LABELS と同じ順の変換先。null は変換先なし。 */
	terms: readonly (string | null)[]
}

const ATTACK: ConversionCell = {category: "taste", subcategory: "アタック", terms: ["軽い", "やや軽い", "やや強い", "強い", "インパクトのある"]}
const AROMA_IMPRESSION: ConversionCell = {category: "aroma", subcategory: "香りの印象", terms: [null, null, null, "第1アロマが強い", "第1アロマが強い"]}

/** 正本は specs/006-record-columns/contracts/conversion-tables.md。 */
const CONVERSION_TABLE: Record<TasteStageAxis, Record<WineColor, ConversionCell>> = {
	volume: {white: ATTACK, red: ATTACK},
	sweetness: {
		white: {category: "taste", subcategory: "甘味", terms: ["ドライ", "ソフトな", "まろやか", "豊かな", "残糖がある"]},
		red: {category: "taste", subcategory: "甘味", terms: ["ドライ", "ソフトな", "まろやかな", "豊かな", "残糖がある"]},
	},
	fruitiness: {white: AROMA_IMPRESSION, red: AROMA_IMPRESSION},
	astringency: {
		white: {category: "taste", subcategory: "苦味", terms: ["控えめ", "穏やかな", "コク(深み)を与える", "旨味をともなった", "強い(突出した)"]},
		red: {category: "taste", subcategory: "タンニン分", terms: ["溶け込んだ", "シルキーな", "サラサラとした", "力強い", "収斂性のある"]},
	},
	acidity: {
		white: {category: "taste", subcategory: "酸味", terms: ["やさしい", "爽やかな", "しっかりとした", "力強い", "ストレートな"]},
		red: {category: "taste", subcategory: "酸味", terms: ["円みのある", "なめらかな", "爽やかな", "シャープな", "ストレートな"]},
	},
}

export interface StageTerm {
	category: ExpressionCategory
	subcategory: string
	term: string
}

/** 段階表現を JSA 語彙へ変換する。変換先が無ければ null。label は STAGE_LABELS の値であること。 */
export function convertTasteStage(axis: TasteStageAxis, label: string, color: WineColor): StageTerm | null {
	const {category, subcategory, terms} = CONVERSION_TABLE[axis][color]
	const term = terms[STAGE_LABELS[axis].indexOf(label)] ?? null
	return term === null ? null : {category, subcategory, term}
}
