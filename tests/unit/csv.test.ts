import {describe, it, expect} from "vite-plus/test"
import {CsvParseError, parseCsv, parsePostsCsv} from "../../src/import/csv.js"

/** 写像表の 35 カラム（specs/006-record-columns/data-model.md）。実装側の定数とは独立にここへ書き、写し間違いを検出する。 */
const EXPECTED_COLUMNS = [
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
]

const HEADER = EXPECTED_COLUMNS.join(",")

/** 35 フィールドの行を作る（指定位置だけ値を入れる）。 */
function dataRow(values: Record<number, string> = {}): string {
	return EXPECTED_COLUMNS.map((_, i) => values[i] ?? "").join(",")
}

describe("parseCsv（最小 CSV パーサ）", () => {
	it("引用符内のカンマ・改行・二重引用符のエスケープを読む", () => {
		expect(parseCsv('a,"b,c","d\ne","f""g"')).toEqual([["a", "b,c", "d\ne", 'f"g']])
	})

	it("CRLF と LF のどちらも行区切りとして読む", () => {
		expect(parseCsv("a,b\r\nc,d\ne,f\r\n")).toEqual([
			["a", "b"],
			["c", "d"],
			["e", "f"],
		])
	})

	it("末尾改行の有無で結果が変わらない", () => {
		expect(parseCsv("a,b\nc,d\n")).toEqual(parseCsv("a,b\nc,d"))
	})

	it("空行は読み飛ばす（末尾の空行・途中の空行）", () => {
		expect(parseCsv("a,b\n\nc,d\n\n")).toEqual([
			["a", "b"],
			["c", "d"],
		])
	})

	it("空フィールドと引用符で囲まれた空フィールドを読む", () => {
		expect(parseCsv('a,,"",d')).toEqual([["a", "", "", "d"]])
	})

	it("閉じていない引用符はエラーになる", () => {
		expect(() => parseCsv('a,"b')).toThrow(CsvParseError)
	})

	it("閉じ引用符の直後に区切り以外があるとエラーになる", () => {
		expect(() => parseCsv('a,"b"x')).toThrow(CsvParseError)
	})
})

describe("parsePostsCsv（ヘッダ照合と行への写像）", () => {
	it("ヘッダが 35 カラムと一致すればカラム名をキーとする行を返す", () => {
		const rows = parsePostsCsv(`${HEADER}\n${dataRow({0: "2024/01/15 21:30", 1: "テストワイン", 4: "赤ワイン"})}\n`)
		expect(rows).toHaveLength(1)
		expect(rows[0]?.["投稿日時"]).toBe("2024/01/15 21:30")
		expect(rows[0]?.["ワイン名(名称1)"]).toBe("テストワイン")
		expect(rows[0]?.["スタイル"]).toBe("赤ワイン")
		expect(rows[0]?.["メモ"]).toBe("")
		expect(Object.keys(rows[0] ?? {})).toEqual(EXPECTED_COLUMNS)
	})

	it("引用符内の改行を含む感想が 1 行として読める", () => {
		const impression = '"1行目\n2行目, 続き"'
		const fields = EXPECTED_COLUMNS.map((_, i) => (i === 22 ? impression : ""))
		const rows = parsePostsCsv(`${HEADER}\n${fields.join(",")}\n`)
		expect(rows).toHaveLength(1)
		expect(rows[0]?.["飲んだ感想"]).toBe("1行目\n2行目, 続き")
	})

	it("BOM 付きでも読める", () => {
		expect(parsePostsCsv(`\uFEFF${HEADER}\n${dataRow()}`)).toHaveLength(1)
	})

	it("ヘッダのみ（データ行なし）は空配列を返す", () => {
		expect(parsePostsCsv(`${HEADER}\n`)).toEqual([])
	})

	it("末尾の空フィールドが省略された行は空文字で補う", () => {
		const short = EXPECTED_COLUMNS.slice(0, 31)
			.map((_, i) => (i === 1 ? "テストワイン" : ""))
			.join(",")
		const rows = parsePostsCsv(`${HEADER}\n${short}`)
		expect(rows[0]?.["ワイン名(名称1)"]).toBe("テストワイン")
		expect(rows[0]?.["メモ"]).toBe("")
	})

	it("フィールド数が 35 を超える行はエラーになる", () => {
		expect(() => parsePostsCsv(`${HEADER}\n${dataRow()},extra`)).toThrow(CsvParseError)
	})

	it("ヘッダに不足カラムがあると検出する", () => {
		const header = EXPECTED_COLUMNS.filter(c => c !== "メモ").join(",")
		expect(() => parsePostsCsv(`${header}\n${dataRow()}`)).toThrow(/メモ/)
	})

	it("ヘッダに余分なカラムがあると検出する", () => {
		expect(() => parsePostsCsv(`${HEADER},余分\n${dataRow()},x`)).toThrow(/余分/)
	})

	it("ヘッダの順序違いを検出する", () => {
		const swapped = [...EXPECTED_COLUMNS]
		;[swapped[1], swapped[2]] = [swapped[2] as string, swapped[1] as string]
		expect(() => parsePostsCsv(`${swapped.join(",")}\n${dataRow()}`)).toThrow(CsvParseError)
	})

	it("空入力はヘッダ無しとしてエラーになる", () => {
		expect(() => parsePostsCsv("")).toThrow(CsvParseError)
		expect(() => parsePostsCsv("\n\n")).toThrow(CsvParseError)
	})
})
