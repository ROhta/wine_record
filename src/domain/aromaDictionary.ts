import type {WineColor} from "./taxonomy.js"
import type {UnconvertedConversion} from "./wineRecord.js"
import rawDictionary from "../data/aroma-dictionary.json" with {type: "json"}

/** 香りの語 → JSA 香り語彙。正本は specs/006-record-columns/contracts/conversion-tables.md。 */
export const AROMA_DICTIONARY: Record<string, Record<WineColor, string | null>> = rawDictionary.entries

const normalizeWord = (word: string): string => word.trim().replaceAll(/\s+/g, " ").toLowerCase()

const NORMALIZED = new Map(Object.entries(AROMA_DICTIONARY).map(([word, entry]) => [normalizeWord(word), entry]))

export function lookupAromaTerm(word: string, color: WineColor): string | null {
	return NORMALIZED.get(normalizeWord(word))?.[color] ?? null
}

/** 各要素のカンマ区切りも分解して変換する。 */
export function convertAromaDescriptors(descriptors: readonly string[], color: WineColor): {terms: string[]; unconverted: UnconvertedConversion[]} {
	const terms = new Set<string>()
	const unconverted: UnconvertedConversion[] = []
	for (const part of descriptors.flatMap(d => d.split(","))) {
		const value = part.trim()
		if (value === "") continue
		const term = lookupAromaTerm(value, color)
		if (term === null) unconverted.push({field: "aromaDescriptors", value, reason: "no-mapping"})
		else terms.add(term)
	}
	return {terms: [...terms], unconverted}
}
