import {normalizeVintage} from "./vintage.js"
import type {Vintage} from "./wineRecord.js"

export interface FieldError {
	field: string
	message: string
}

export type Result<T> = ({ok: true} & T) | {ok: false; errors: FieldError[]}

/** 単一フィールドのエラーだけを持つ失敗 Result。 */
export function failResult<T>(field: string, message: string): Result<T> {
	return {ok: false, errors: [{field, message}]}
}

export function cleanOptionalString(v: unknown): string | null {
	return (typeof v === "string" && v.trim()) || null
}

export function asRecord(v: unknown): Record<string, unknown> {
	return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
}

export function isOmitted(v: unknown): boolean {
	return v === null || v === undefined || v === ""
}

/** 型不定の入力を読み、最初のエラーで止めずに全フィールドのエラーを集める。 */
export class FieldReader {
	readonly errors: FieldError[] = []
	readonly raw: Record<string, unknown>

	constructor(input: unknown) {
		this.raw = asRecord(input)
	}

	fail(field: string, message: string): null {
		this.errors.push({field, message})
		return null
	}

	text(field: string): string | null {
		return cleanOptionalString(this.raw[field])
	}

	/** 未入力なら null。parse が null を返したらエラーにする。 */
	optional<T>(field: string, message: string, parse: (raw: unknown) => T | null): T | null {
		const raw = this.raw[field]
		return isOmitted(raw) ? null : (parse(raw) ?? this.fail(field, message))
	}

	vintage(): Vintage {
		try {
			return normalizeVintage(this.raw["vintage"])
		} catch (e) {
			return this.fail("vintage", (e as Error).message)
		}
	}
}
