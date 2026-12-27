import type {RegionPath} from "./region.js"
import type {WineColor} from "./taxonomy.js"

/**
 * 収穫年。
 * - `number`: 収穫年
 * - `"NV"`: ノン・ヴィンテージ（意図的に年が無いワイン）
 * - `null`: ヴィンテージ不明
 *
 * `"NV"` と `null` は別状態として区別する（潰すと後で復元できない）。
 */
export type Vintage = number | "NV" | null

/** JSA 表現タグの配列（値は JSA タクソノミー内のもののみ。検証は別レイヤ）。 */
export type ExpressionTerms = readonly string[]

/**
 * ワインのスタイル（spec 006 / data-model.md）。color（白用/赤用の JSA 用語セット選択子）
 * とは独立したカラムで、color 省略時は style から導出する（導出規則は data-model.md D1）。
 */
export type WineStyle = "red" | "white" | "rose" | "sparkling-white" | "sparkling-rose" | "sparkling-red" | "fortified" | "flavored"

/** 品種（英名・日本語名のペア。少なくとも一方が非空であることは検証レイヤが担保する）。 */
export interface GrapeVariety {
	nameEn: string | null
	nameJa: string | null
}

/**
 * 味わいの段階表現（vinica 体系の変換入力。記録には保持せず、格納時に JSA 語彙へ
 * 変換する。spec 006 FR-004）。各値は軸ごとの日本語ラベル（値域は stageConversion の
 * STAGE_LABELS。「不明」は未入力として無視する）。
 */
export interface TasteStages {
	volume?: string
	sweetness?: string
	fruitiness?: string
	astringency?: string
	acidity?: string
}

/**
 * 明示指定する味わいタグの入力形。従来形式の文字列に加え、サブカテゴリを特定する
 * 構造化形式を受け付ける（spec 006 contracts 共通規則）。保存形は従来どおり文字列。
 */
export type TasteTermInput = string | {subcategory: string; term: string}

/** 変換できなかった入力 1 件（preview でのみ提示する。data-model.md D7）。 */
export interface UnconvertedConversion {
	field: string
	value: string
	reason: "no-mapping" | "superseded-by-explicit"
}

/**
 * ワイン 1 件の記録。Upstash Vector の `overall` namespace のメタデータが正本。
 * data-model.md 準拠。拡張フィールド（spec 006）はすべて任意入力で、
 * 未入力は null（品種のみ空配列）。
 */
export interface WineRecord {
	/** 一意キー（UUID）。全 namespace で共通。 */
	wineId: string
	/** ワイン名（必須・非空）。 */
	name: string
	/** ワインの色。タップ選択する JSA 用語セット（白用/赤用）を決める。 */
	color: WineColor
	producer: string | null
	region: RegionPath
	vintage: Vintage
	importer: string | null
	store: string | null
	appearanceTerms: ExpressionTerms
	aromaTerms: ExpressionTerms
	tasteTerms: ExpressionTerms
	/** ラベル画像の参照（自ストレージの https URL）。未保存は null。 */
	imageUrl: string | null
	/** 記録日時（ISO 8601）。 */
	recordedAt: string
	/** スタイル（spec 006）。color とは独立。 */
	style: WineStyle | null
	/** 品種（最大 5 件、順序保持。割合は持たない）。 */
	grapeVarieties: readonly GrapeVariety[]
	/** 評価（0〜5、0.5 刻み）。 */
	rating: number | null
	/** アルコール度数（%）。 */
	alcoholPercent: number | null
	/** 飲んだ日（YYYY-MM-DD）。 */
	drankAt: string | null
	/** 買った日（YYYY-MM-DD）。 */
	purchasedAt: string | null
	/** 飲んだ場所。 */
	drankPlace: string | null
	/** 飲んだ感想。 */
	impression: string | null
	/** メモ。 */
	memo: string | null
	/** ワイン名の別表記。 */
	nameAlt: string | null
	/** 生産者の別表記。 */
	producerAlt: string | null
}
