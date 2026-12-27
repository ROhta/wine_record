import {createHash} from "node:crypto"
import type {FieldError} from "../domain/fieldReader.js"
import {validateRecordInput} from "../domain/recordInput.js"
import {JSA_TAXONOMY, type ExpressionTaxonomy, type WineColor} from "../domain/taxonomy.js"
import type {UnconvertedConversion, WineRecord} from "../domain/wineRecord.js"
import {classifyPostsRow, type PostsRow} from "./postsRow.js"

/**
 * 記録 ID の導出（research D1）。投稿日時は変換結果ではなく入力文字列そのままを使うことで、
 * recordedAt の変換規則が将来変わっても ID が変わらない。vinica- 接頭辞で通常利用の UUID と
 * 衝突せず、インポート分の特定・取り消しも接頭辞で判別できる。
 */
export function deriveWineId(postedAt: string, name: string): string {
	const naturalKey = `${postedAt.trim()}\n${name.trim()}`
	return `vinica-${createHash("sha256").update(naturalKey).digest("hex").slice(0, 32)}`
}

/**
 * 投稿日時 `YYYY/MM/DD HH:mm`（日本時間の壁時計時刻）を UTC ISO 8601（ミリ秒）へ変換する。
 * 形式が合わない・実在しない日時は null（黙って補正しない）。ツール契約には開かず、
 * インポート層が WineRecord.recordedAt へ直接設定する（FR-004）。
 */
export function parseRecordedAt(postedAt: string): string | null {
	const match = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})$/.exec(postedAt.trim())
	if (match === null) return null
	const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number]
	try {
		// overflow: "reject" が無いと 2/30 や 25 時が丸められてしまう
		const wallClock = Temporal.PlainDateTime.from({year, month, day, hour, minute}, {overflow: "reject"})
		return wallClock.toZonedDateTime("Asia/Tokyo").toInstant().toString({smallestUnit: "millisecond"})
	} catch {
		return null
	}
}

/** 対象行。写像・検証済みの記録と、その行の未変換一覧を持つ。 */
export interface ImportTarget {
	/** ヘッダ行を 1 とする CSV の行番号。 */
	rowNumber: number
	wineId: string
	record: WineRecord
	unconverted: UnconvertedConversion[]
	/** 推定色で対象化された行のみ非 null（style は null）。 */
	inferredColor: WineColor | null
}

export interface ExcludedRow {
	rowNumber: number
	name: string
	reason: string
}

export interface ImportRowError {
	rowNumber: number
	name: string
	errors: FieldError[]
}

/** 未変換の集計（FR-005）。香りは延べ件数と語別件数、果実味は件数。 */
export interface UnconvertedSummary {
	aromaTotal: number
	aromaByWord: Record<string, number>
	fruitinessTotal: number
}

export interface InferredColorRow {
	rowNumber: number
	name: string
	color: WineColor
}

/**
 * dry-run と apply が共有するインポート計画（research D3）。
 * 件数の不変条件: inputCount = targets + excluded + errors。
 * 検証エラーが 1 件でもある計画は apply を拒否する（Phase 2）。
 */
export interface ImportPlan {
	inputCount: number
	targets: ImportTarget[]
	excluded: ExcludedRow[]
	errors: ImportRowError[]
	unconvertedSummary: UnconvertedSummary
	inferredColors: InferredColorRow[]
}

/**
 * 全行の写像・除外判定・ID 導出・検証・JSA 変換・未変換収集を行い計画を生成する純粋処理。
 * 書き込みも認証情報も要らないため、dry-run はこの計画の表示だけで本番結果を予告できる。
 */
export function createImportPlan(rows: readonly PostsRow[], taxonomy: ExpressionTaxonomy = JSA_TAXONOMY): ImportPlan {
	const targets: ImportTarget[] = []
	const excluded: ExcludedRow[] = []
	const errors: ImportRowError[] = []
	const inferredColors: InferredColorRow[] = []
	const firstRowByWineId = new Map<string, number>()

	rows.forEach((row, index) => {
		const rowNumber = index + 2
		const name = row["ワイン名(名称1)"].trim()
		const classification = classifyPostsRow(row)
		if (classification.kind === "excluded") {
			excluded.push({rowNumber, name: classification.name, reason: classification.reason})
			return
		}

		const rowErrors: FieldError[] = classification.kind === "error" ? [...classification.errors] : []
		const recordedAt = parseRecordedAt(row["投稿日時"])
		if (recordedAt === null) {
			rowErrors.push({field: "投稿日時", message: `投稿日時を解釈できません（YYYY/MM/DD HH:mm 形式の実在する日時）: ${row["投稿日時"].trim()}`})
		}

		let target: ImportTarget | null = null
		if (classification.kind === "target") {
			// imageUrl は posts に対応カラムが無く常に入力されないため、許可ベース URL は使われない
			const validated = validateRecordInput(classification.input, taxonomy, "https://invalid.example")
			if (validated.ok && recordedAt !== null) {
				const wineId = deriveWineId(row["投稿日時"], name)
				target = {
					rowNumber,
					wineId,
					record: {...validated.value, wineId, recordedAt},
					unconverted: validated.unconverted,
					inferredColor: classification.inferredColor,
				}
			} else if (!validated.ok) {
				rowErrors.push(...validated.errors)
			}
		}

		if (target === null) {
			errors.push({rowNumber, name, errors: rowErrors})
			return
		}
		const firstRow = firstRowByWineId.get(target.wineId)
		if (firstRow !== undefined) {
			errors.push({
				rowNumber,
				name,
				errors: [{field: "wineId", message: `同一自然キー（投稿日時 + ワイン名）の行が重複しています（${firstRow} 行目と同一 ID: ${target.wineId}）`}],
			})
			return
		}
		firstRowByWineId.set(target.wineId, rowNumber)
		targets.push(target)
		if (target.inferredColor !== null) inferredColors.push({rowNumber, name, color: target.inferredColor})
	})

	return {
		inputCount: rows.length,
		targets,
		excluded,
		errors,
		unconvertedSummary: summarizeUnconverted(targets),
		inferredColors,
	}
}

function summarizeUnconverted(targets: readonly ImportTarget[]): UnconvertedSummary {
	const aromaByWord = new Map<string, number>()
	let aromaTotal = 0
	let fruitinessTotal = 0
	for (const target of targets) {
		for (const unconverted of target.unconverted) {
			if (unconverted.field === "aromaDescriptors") {
				aromaTotal += 1
				aromaByWord.set(unconverted.value, (aromaByWord.get(unconverted.value) ?? 0) + 1)
			} else if (unconverted.field === "tasteStages.fruitiness") {
				fruitinessTotal += 1
			}
		}
	}
	// レポートの再現性のため件数降順・語の昇順で並べる
	const sorted = [...aromaByWord.entries()].sort(([aWord, aCount], [bWord, bCount]) => bCount - aCount || aWord.localeCompare(bWord))
	return {aromaTotal, aromaByWord: Object.fromEntries(sorted), fruitinessTotal}
}
