import type {RegionPath} from "./region.js"
import type {WineColor} from "./taxonomy.js"

/** 収穫年。`"NV"`（年が無いワイン）と `null`（不明）は区別する。 */
export type Vintage = number | "NV" | null

export const WINE_STYLE_LABELS = {
	red: "赤ワイン",
	white: "白ワイン",
	rose: "ロゼワイン",
	"sparkling-white": "スパークリングワイン（白）",
	"sparkling-rose": "スパークリングワイン（ロゼ）",
	"sparkling-red": "スパークリングワイン（赤）",
	fortified: "酒精強化ワイン",
	flavored: "フレーバードワイン",
} as const

export type WineStyle = keyof typeof WINE_STYLE_LABELS

export const WINE_STYLE_LIST: string = Object.keys(WINE_STYLE_LABELS).join(" / ")

export function parseWineStyle(raw: unknown): WineStyle | null {
	return typeof raw === "string" && Object.hasOwn(WINE_STYLE_LABELS, raw) ? (raw as WineStyle) : null
}

/** ロゼは香りの語彙が赤用にしか無いため red、酒精強化は実例の多い白に寄せる。 */
export function deriveColorFromStyle(style: WineStyle): WineColor {
	return ["white", "sparkling-white", "fortified"].includes(style) ? "white" : "red"
}

/** 英名と日本語名の少なくとも一方は非空。 */
export interface GrapeVariety {
	nameEn: string | null
	nameJa: string | null
}

export interface UnconvertedConversion {
	field: string
	value: string
	reason: "no-mapping" | "superseded-by-explicit"
}

/** ワイン 1 件の記録。`overall` namespace のメタデータが正本。日付は YYYY-MM-DD、`recordedAt` は ISO 8601。 */
export interface WineRecord {
	wineId: string
	name: string
	color: WineColor
	producer: string | null
	region: RegionPath
	vintage: Vintage
	importer: string | null
	store: string | null
	appearanceTerms: string[]
	aromaTerms: string[]
	tasteTerms: string[]
	imageUrl: string | null
	recordedAt: string
	style: WineStyle | null
	grapeVarieties: GrapeVariety[]
	rating: number | null
	alcoholPercent: number | null
	drankAt: string | null
	purchasedAt: string | null
	drankPlace: string | null
	impression: string | null
	memo: string | null
	nameAlt: string | null
	producerAlt: string | null
}
