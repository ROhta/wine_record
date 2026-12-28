import {POSTS_COLUMNS, type PostsRow} from "./postsRow.js"

/** CSV の形式不正（引用符の閉じ忘れ、ヘッダ不一致、フィールド数超過など）。 */
export class CsvParseError extends Error {
	constructor(message: string) {
		super(message)
		this.name = "CsvParseError"
	}
}

/**
 * 最小 CSV パーサ（research D8: 新規依存は入れない）。
 * 引用符内のカンマ・改行・二重引用符（""）に対応し、CRLF / LF のどちらも行区切りとして読む。
 * 空行は読み飛ばす。フィールド途中の裸の引用符は文字として扱う（Sheets のエクスポートは
 * 引用符を含むフィールド全体を引用符で囲むため、ここで厳密化しても得るものがない）。
 */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = []
	let row: string[] = []
	let field = ""
	let inQuotes = false
	let fieldQuoted = false
	let i = text.startsWith("\uFEFF") ? 1 : 0

	const endField = (): void => {
		row.push(field)
		field = ""
		fieldQuoted = false
	}
	const endRow = (): void => {
		endField()
		// 空行（フィールドが 1 つで空）は読み飛ばす。カンマのある行は全フィールド空でも行として残す。
		if (!(row.length === 1 && row[0] === "")) rows.push(row)
		row = []
	}

	while (i < text.length) {
		const ch = text[i] as string
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					field += '"'
					i += 2
				} else {
					inQuotes = false
					i += 1
				}
			} else {
				field += ch
				i += 1
			}
			continue
		}
		if (ch === '"' && field === "" && !fieldQuoted) {
			inQuotes = true
			fieldQuoted = true
			i += 1
		} else if (ch === ",") {
			endField()
			i += 1
		} else if (ch === "\n" || ch === "\r") {
			// CRLF は 1 つの行区切りとして読む
			i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1
			endRow()
		} else if (fieldQuoted) {
			throw new CsvParseError(`閉じ引用符の直後に区切り以外の文字があります: ${ch}`)
		} else {
			field += ch
			i += 1
		}
	}
	if (inQuotes) throw new CsvParseError("引用符が閉じていません")
	// 末尾改行が無い最終行を取り込む（末尾改行ありの場合は row も field も空で何もしない）
	if (field !== "" || row.length > 0 || fieldQuoted) endRow()
	return rows
}

/**
 * posts CSV を読み、ヘッダが写像表のカラム（POSTS_COLUMNS）と完全一致（不足・余分・順序違いなし）
 * することを照合してから、カラム名をキーとする行の配列を返す。一致しない入力は受け付けない（research D8）。
 * 末尾の空フィールドが省略された行は空文字で補い、カラム数を超える行は形式不正とする。
 */
export function parsePostsCsv(text: string): PostsRow[] {
	const rows = parseCsv(text)
	const header = rows[0]
	if (header === undefined) throw new CsvParseError("ヘッダ行がありません（空入力）")

	const expected: readonly string[] = POSTS_COLUMNS
	if (header.length !== expected.length || header.some((column, i) => column !== expected[i])) {
		const missing = expected.filter(column => !header.includes(column))
		const extra = header.filter(column => !expected.includes(column))
		const detail = [missing.length > 0 ? `不足: ${missing.join(", ")}` : null, extra.length > 0 ? `余分: ${extra.join(", ")}` : null, missing.length === 0 && extra.length === 0 ? "カラムの順序が写像表と違います" : null].filter(part => part !== null).join(" / ")
		throw new CsvParseError(`ヘッダが写像表の ${POSTS_COLUMNS.length} カラムと一致しません（${detail}）`)
	}

	return rows.slice(1).map((fields, index) => {
		if (fields.length > POSTS_COLUMNS.length) {
			throw new CsvParseError(`${index + 2} 行目のフィールド数が ${POSTS_COLUMNS.length} を超えています（${fields.length} 件）`)
		}
		return Object.fromEntries(POSTS_COLUMNS.map((column, i) => [column, fields[i] ?? ""])) as PostsRow
	})
}
