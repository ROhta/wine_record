import type {Result} from "../../src/domain/fieldReader.js"

export function expectOk<T>(result: Result<T>): T {
	if (!result.ok) throw new Error(`検証に失敗: ${JSON.stringify(result.errors)}`)
	return result
}

export function errorFields(result: Result<unknown>): string[] {
	return result.ok ? [] : result.errors.map(e => e.field)
}
