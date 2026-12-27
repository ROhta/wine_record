import {z} from "zod"
import type {WineColor} from "./taxonomy.js"
import type {UnconvertedConversion} from "./wineRecord.js"
import {zodFieldNames} from "../zodFieldNames.js"
import rawDictionary from "../data/aroma-dictionary.json" with {type: "json"}

/**
 * 香りの自由記述（vinica 語彙）→ JSA 香り語彙の変換（spec 006 FR-006）。
 * 辞書の正本は specs/006-record-columns/contracts/conversion-tables.md、
 * 符号化は src/data/aroma-dictionary.json（タクソノミー JSON と同じ方式で
 * import しバンドルへ取り込む）。辞書を変更する場合は contracts を先に直し、
 * 突合テスト（tests/unit/aromaDictionary.test.ts）を追随させる。
 */

/** 辞書 1 語分の変換先（null は当該 color で変換なし）。 */
export interface AromaDictionaryEntry {
	white: string | null
	red: string | null
}

/** 香り辞書全体（vinica 語 → color 別変換先）。 */
export interface AromaDictionary {
	entries: Readonly<Record<string, AromaDictionaryEntry>>
}

const DictionarySchema = z.object({
	entries: z.record(
		z.string().min(1),
		z.object({
			white: z.string().min(1).nullable(),
			red: z.string().min(1).nullable(),
		}),
	),
})

/** 任意のオブジェクトを検証して AromaDictionary にする。不正なら不正フィールド名を列挙して throw。 */
export function parseAromaDictionary(raw: unknown): AromaDictionary {
	const result = DictionarySchema.safeParse(raw)
	if (!result.success) {
		throw new Error(`香り辞書が不正です: ${zodFieldNames(result.error).join(", ")}`)
	}
	return result.data
}

/** バンドル済み香り辞書（起動時に検証済み）。 */
export const AROMA_DICTIONARY: AromaDictionary = parseAromaDictionary(rawDictionary)

/** 照合用に正規化したキー → エントリ（大文字小文字・前後空白・連続空白を吸収）。 */
const NORMALIZED_ENTRIES: ReadonlyMap<string, AromaDictionaryEntry> = new Map(Object.entries(AROMA_DICTIONARY.entries).map(([word, entry]) => [normalizeWord(word), entry]))

function normalizeWord(word: string): string {
	return word.trim().replaceAll(/\s+/g, " ").toLowerCase()
}

/**
 * 香りの語 1 件を辞書引きする。照合は大文字小文字・前後空白を正規化して行い、
 * 辞書に無い語と当該 color で変換先が無い語は null を返す。
 */
export function lookupAromaTerm(word: string, color: WineColor): string | null {
	return NORMALIZED_ENTRIES.get(normalizeWord(word))?.[color] ?? null
}

/**
 * 香り自由記述を JSA 香りタグへ変換する。各要素内のカンマ区切りも分解し、
 * 変換先タグは初出順で重複排除する。変換できない語は未変換一覧
 * （field: `aromaDescriptors`、value は入力どおりの語）へ回す。空要素は無視する。
 */
export function convertAromaDescriptors(descriptors: readonly string[], color: WineColor): {terms: string[]; unconverted: UnconvertedConversion[]} {
	const terms: string[] = []
	const seen = new Set<string>()
	const unconverted: UnconvertedConversion[] = []
	for (const descriptor of descriptors) {
		for (const part of descriptor.split(",")) {
			const word = part.trim()
			if (word === "") continue
			const term = lookupAromaTerm(word, color)
			if (term === null) {
				unconverted.push({field: "aromaDescriptors", value: word, reason: "no-mapping"})
			} else if (!seen.has(term)) {
				seen.add(term)
				terms.push(term)
			}
		}
	}
	return {terms, unconverted}
}
