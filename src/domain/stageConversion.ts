import type {ExpressionCategory, WineColor} from "./taxonomy.js"
import type {TasteStages, UnconvertedConversion} from "./wineRecord.js"

/**
 * 味わいの段階表現（vinica 体系）→ JSA 語彙の変換（spec 006 FR-004）。
 * 変換表の正本は specs/006-record-columns/contracts/conversion-tables.md。
 * 表を変更する場合は contracts を先に直し、突合テスト
 * （tests/unit/stageConversion.test.ts）を追随させる。
 */

/** 段階表現の軸（実体リスト。ランタイムの反復・型の双方の単一の真実源）。 */
export const TASTE_STAGE_AXES = ["volume", "sweetness", "fruitiness", "astringency", "acidity"] as const

/** 段階表現の軸。 */
export type TasteStageAxis = (typeof TASTE_STAGE_AXES)[number]

/** 軸ごとの段階ラベル値域（5 段階。「不明」は未入力として別扱い）。 */
export const STAGE_LABELS: Record<TasteStageAxis, readonly string[]> = {
	volume: ["軽い", "やや軽い", "普通", "やや重い", "重い"],
	sweetness: ["辛い", "やや辛い", "普通", "やや甘い", "甘い"],
	fruitiness: ["スパイシー", "ややスパイシー", "普通", "ややフルーティ", "フルーティ"],
	astringency: ["控えめ", "やや控えめ", "普通", "やや強い", "強い"],
	acidity: ["まろやか", "ややまろやか", "普通", "ややシャープ", "シャープ"],
}

/** 未入力を表す段階ラベル。変換も未変換提示もしない。 */
export const UNKNOWN_STAGE_LABEL = "不明"

export type StageConversionResult =
	| {
			status: "converted"
			axis: TasteStageAxis
			label: string
			category: ExpressionCategory
			subcategory: string
			term: string
	  }
	| {status: "unconverted"; axis: TasteStageAxis; label: string; reason: "no-mapping"}
	| {status: "ignored"; axis: TasteStageAxis; label: string}

interface ConversionCell {
	category: ExpressionCategory
	subcategory: string
	/** STAGE_LABELS と同順の変換先（null は変換なし）。 */
	terms: readonly (string | null)[]
}

/** contracts の段階変換全セル表の符号化。 */
const CONVERSION_TABLE: Record<TasteStageAxis, Record<WineColor, ConversionCell>> = {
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

/**
 * 段階表現 1 軸分を JSA 語彙へ変換する。
 * 「不明」は ignored、変換先が無いセル（果実味の普通・スパイシー側）は unconverted。
 * 値域外ラベルは呼び出し側の検証漏れとして例外にする。
 */
export function convertTasteStage(axis: TasteStageAxis, label: string, color: WineColor): StageConversionResult {
	if (label === UNKNOWN_STAGE_LABEL) return {status: "ignored", axis, label}
	const index = STAGE_LABELS[axis].indexOf(label)
	if (index === -1) {
		throw new Error(`段階表現の値域外ラベルです: ${axis}=${label}`)
	}
	const cell = CONVERSION_TABLE[axis][color]
	const term = cell.terms[index]
	if (term === null || term === undefined) {
		return {status: "unconverted", axis, label, reason: "no-mapping"}
	}
	return {status: "converted", axis, label, category: cell.category, subcategory: cell.subcategory, term}
}

/** 変換済みの段階表現 1 件（対象サブカテゴリ付き。明示優先判定に使う）。 */
export type ConvertedStage = Extract<StageConversionResult, {status: "converted"}>

/**
 * 段階表現の全軸を変換する。未指定軸と「不明」は結果に含めず、
 * 変換先が無いものは未変換一覧（field: `tasteStages.<軸>`）へ回す。
 */
export function convertTasteStages(stages: TasteStages, color: WineColor): {converted: ConvertedStage[]; unconverted: UnconvertedConversion[]} {
	const converted: ConvertedStage[] = []
	const unconverted: UnconvertedConversion[] = []
	for (const axis of TASTE_STAGE_AXES) {
		const label = stages[axis]
		if (label === undefined) continue
		const result = convertTasteStage(axis, label, color)
		if (result.status === "converted") {
			converted.push(result)
		} else if (result.status === "unconverted") {
			unconverted.push({field: `tasteStages.${axis}`, value: label, reason: result.reason})
		}
	}
	return {converted, unconverted}
}
