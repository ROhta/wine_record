import type {FieldError} from "../domain/fieldReader.js"
import type {WineColor} from "../domain/taxonomy.js"
import {WINE_STYLE_LABELS, type WineStyle} from "../domain/wineRecord.js"

/**
 * posts の 35 カラム名（specs/006-record-columns/data-model.md 写像表の左辺）。
 * 入力 CSV のヘッダはこの並びと完全一致しなければならない（research D8）。
 */
export const POSTS_COLUMNS = [
	"投稿日時",
	"ワイン名(名称1)",
	"ワイン名(名称2)",
	"ヴィンテージ",
	"スタイル",
	"アルコール度数",
	"生産者(名称1)",
	"生産者(名称2)",
	"生産国",
	"生産地域(大)",
	"生産地域(中)",
	"生産地域(小)",
	"品種1(名称1)",
	"品種1(名称2)",
	"品種2(名称1)",
	"品種2(名称2)",
	"品種3(名称1)",
	"品種3(名称2)",
	"品種4(名称1)",
	"品種4(名称2)",
	"品種5(名称1)",
	"品種5(名称2)",
	"飲んだ感想",
	"評価",
	"ボリューム",
	"甘み",
	"果実味",
	"渋み",
	"酸味",
	"香り",
	"飲んだ日",
	"買った日",
	"買った場所",
	"飲んだ場所",
	"メモ",
] as const

export type PostsColumn = (typeof POSTS_COLUMNS)[number]

/** posts CSV の 1 行。35 カラム名をキーとする文字列レコード。 */
export type PostsRow = Record<PostsColumn, string>

/**
 * 除外と推定色の判定表（specs/007-history-import/data-model.md、2026-12-27 オーナー決定で確定）。
 * ワイン以外の 2 件はインポート対象に含めない。スタイル「不明」のワイン 6 件は推定色で対象化する。
 */
export const NON_WINE_NAMES: ReadonlySet<string> = new Set(["ワイン以外の飲料", "alcohol free drink (not wine)"])

export const INFERRED_COLOR_BY_NAME: ReadonlyMap<string, WineColor> = new Map<string, WineColor>([
	["Romio Chianti", "red"],
	["Tokaji Aszú 5 Puttonyos", "white"],
	["Laseda Cava Brut", "white"],
	["Lion d'Or Rouge Sec", "red"],
	["Argatia Naoussa Single Vineyard", "red"],
	["Huis Ten Bosch Piemonte Barbera", "red"],
])

/**
 * posts 1 行の振り分け結果。
 * target の input は validateRecordInput へそのまま渡せる記録入力（投稿日時 → recordedAt と
 * wineId の設定は計画生成側の責務）。inferredColor が非 null の行は推定色で保存され style は未入力。
 */
export type PostsRowClassification = {kind: "target"; input: Record<string, unknown>; inferredColor: WineColor | null} | {kind: "excluded"; name: string; reason: string} | {kind: "error"; name: string; errors: FieldError[]}

/** スタイル日本語ラベル → WineStyle。 */
const STYLE_BY_LABEL: ReadonlyMap<string, WineStyle> = new Map(Object.entries(WINE_STYLE_LABELS).map(([style, label]) => [label, style as WineStyle]))

/** プレースホルダ「不明」と空文字を未入力（undefined）へ写像する。 */
function textOrUndefined(raw: string): string | undefined {
	const trimmed = raw.trim()
	return trimmed === "" || trimmed === "不明" ? undefined : trimmed
}

/**
 * posts 1 行を、写像表に基づく写像の前に除外・推定色の判定へかけ、対象行は記録入力へ写像する。
 * 写像表の形式に合わない値（ヴィンテージ・アルコール度数・評価・スタイル）は黙って落とさず検証エラーにする。
 * 段階表現・日付・評価の範囲など記録としての妥当性は validateRecordInput が検証する。
 */
export function classifyPostsRow(row: PostsRow): PostsRowClassification {
	const name = row["ワイン名(名称1)"].trim()
	if (name === "") return {kind: "excluded", name, reason: "ワイン名が空"}
	if (NON_WINE_NAMES.has(name)) return {kind: "excluded", name, reason: "ワイン以外の飲料"}

	const errors: FieldError[] = []
	const styleLabel = row["スタイル"].trim()
	let style: WineStyle | undefined
	let inferredColor: WineColor | null = null
	if (styleLabel === "" || styleLabel === "不明") {
		inferredColor = INFERRED_COLOR_BY_NAME.get(name) ?? null
		if (inferredColor === null) {
			errors.push({field: "スタイル", message: `スタイル「不明」で推定色の判定表に無いワインです（黙って色を決めません）: ${name}`})
		}
	} else {
		style = STYLE_BY_LABEL.get(styleLabel)
		if (style === undefined) errors.push({field: "スタイル", message: `未知のスタイルです: ${styleLabel}`})
	}

	const vintageRaw = row["ヴィンテージ"].trim()
	const vintageMatch = /^(\d{4})年$/.exec(vintageRaw)
	let vintage: number | undefined
	if (vintageMatch !== null) vintage = Number(vintageMatch[1])
	else if (vintageRaw !== "" && vintageRaw !== "年" && vintageRaw !== "不明") {
		errors.push({field: "ヴィンテージ", message: `ヴィンテージを解釈できません（YYYY年 形式）: ${vintageRaw}`})
	}

	const alcoholRaw = row["アルコール度数"].trim()
	const alcoholMatch = /^(\d+(?:\.\d+)?)%$/.exec(alcoholRaw)
	let alcoholPercent: number | undefined
	if (alcoholMatch !== null) alcoholPercent = Number(alcoholMatch[1])
	else if (alcoholRaw !== "" && alcoholRaw !== "%" && alcoholRaw !== "不明") {
		errors.push({field: "アルコール度数", message: `アルコール度数を解釈できません（数値% 形式）: ${alcoholRaw}`})
	}

	const ratingRaw = row["評価"].trim()
	let rating: number | undefined
	if (/^\d+(?:\.\d+)?$/.test(ratingRaw)) rating = Number(ratingRaw)
	else if (ratingRaw !== "" && ratingRaw !== "不明") {
		errors.push({field: "評価", message: `評価を解釈できません（数値）: ${ratingRaw}`})
	}

	if (errors.length > 0) return {kind: "error", name, errors}

	const grapeVarieties = [1, 2, 3, 4, 5]
		.map(slot => ({
			nameEn: textOrUndefined(row[`品種${slot}(名称1)` as PostsColumn]) ?? null,
			nameJa: textOrUndefined(row[`品種${slot}(名称2)` as PostsColumn]) ?? null,
		}))
		.filter(v => v.nameEn !== null || v.nameJa !== null)
	const aroma = textOrUndefined(row["香り"])

	return {
		kind: "target",
		inferredColor,
		input: {
			name,
			nameAlt: textOrUndefined(row["ワイン名(名称2)"]),
			vintage,
			// スタイル既知の行は style から color を導出させる（validateRecordInput の規則）。
			// 推定色の行だけ style 未入力のまま color を明示する。
			style,
			color: inferredColor ?? undefined,
			alcoholPercent,
			producer: textOrUndefined(row["生産者(名称1)"]),
			producerAlt: textOrUndefined(row["生産者(名称2)"]),
			region: {
				country: textOrUndefined(row["生産国"]),
				region: textOrUndefined(row["生産地域(大)"]),
				subregion: textOrUndefined(row["生産地域(中)"]),
				commune: textOrUndefined(row["生産地域(小)"]),
			},
			grapeVarieties,
			impression: textOrUndefined(row["飲んだ感想"]),
			rating,
			tasteStages: {
				volume: textOrUndefined(row["ボリューム"]),
				sweetness: textOrUndefined(row["甘み"]),
				fruitiness: textOrUndefined(row["果実味"]),
				astringency: textOrUndefined(row["渋み"]),
				acidity: textOrUndefined(row["酸味"]),
			},
			aromaDescriptors: aroma === undefined ? undefined : [row["香り"]],
			drankAt: textOrUndefined(row["飲んだ日"]),
			purchasedAt: textOrUndefined(row["買った日"]),
			store: textOrUndefined(row["買った場所"]),
			drankPlace: textOrUndefined(row["飲んだ場所"]),
			memo: textOrUndefined(row["メモ"]),
		},
	}
}
