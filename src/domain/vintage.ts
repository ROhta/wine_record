import type {Vintage} from "./wineRecord.js"

const MIN_YEAR = 1900

/** 全角数字や "nv" などの表記揺れを吸収する。解釈できない値と範囲外の年は throw する。 */
export function normalizeVintage(raw: unknown): Vintage {
	if (raw === null || raw === undefined) return null
	if (typeof raw !== "number" && typeof raw !== "string") throw new Error("ヴィンテージの型が不正です")

	const text = String(raw).normalize("NFKC").trim()
	if (text === "") return null
	if (text.toUpperCase() === "NV") return "NV"
	if (typeof raw === "string" && !/^\d{1,4}$/.test(text)) throw new Error(`ヴィンテージを解釈できません: ${text}`)

	const year = Number(text)
	if (Number.isInteger(year) && year >= MIN_YEAR && year <= Temporal.Now.plainDateISO().year + 1) return year
	throw new Error(`不正なヴィンテージ年です: ${text}（${MIN_YEAR}〜翌年）`)
}
