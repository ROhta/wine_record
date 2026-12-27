import {writeFile} from "node:fs/promises"
import type {UnconvertedConversion} from "../domain/wineRecord.js"
import type {ExcludedRow, ImportPlan, ImportRowError, InferredColorRow, UnconvertedSummary} from "./importPlan.js"

/** レポートを出す実行モード（data-model.md）。 */
export type ImportMode = "apply" | "probe" | "rollback"

/**
 * 件数内訳（FR-009 の照合根拠）。
 * 成功した apply では saved + skipped = targets、input = targets + excluded + errors。
 * repaired は skipped の内数（overall は既存で観点だけ補完した記録数）。
 * 途中失敗時は saved + skipped < targets になりうる（未到達分）。
 * probe では計画全体の内訳のうち saved / skipped が probe 対象 1 件の結果になる。
 * rollback では input = 元レポートの savedIds 件数、targets = 削除対象
 * （vinica- 接頭辞）件数、skipped = 接頭辞が無く対象から外した件数、saved = 0。
 */
export interface ImportReportCounts {
	input: number
	targets: number
	saved: number
	skipped: number
	repaired: number
	excluded: number
	errors: number
}

/** 未変換の記録別一覧（FR-005）。未変換のある対象行だけを載せる。 */
export interface UnconvertedByRecord {
	rowNumber: number
	wineId: string
	name: string
	unconverted: UnconvertedConversion[]
}

/**
 * 実行結果レポート（research D7）。照合と取り消しの根拠になる。
 * ワイン名等の個人データを含むためリポジトリにコミットしない。
 * 認証情報は含めない（FR-010）。
 */
export interface ImportReport {
	mode: ImportMode
	/** 実行日時（UTC ISO 8601）。 */
	executedAt: string
	/** 入力 CSV の sha256（rollback 時は元レポートから引き継ぐ）。 */
	inputSha256: string
	counts: ImportReportCounts
	/**
	 * 今回新規保存した wineId 一覧（取り消しの対象）。overall の保存に成功した分。
	 * rollback では削除対象（vinica- 接頭辞）の ID 一覧になる。
	 */
	savedIds: string[]
	/**
	 * 既存のためスキップした wineId 一覧（repairedIds を含む）。
	 * rollback では接頭辞が無く対象から外した ID 一覧になる。
	 */
	skippedIds: string[]
	/** 観点の欠けを補完した wineId 一覧（skippedIds の内数）。 */
	repairedIds: string[]
	excluded: ExcludedRow[]
	errors: ImportRowError[]
	unconvertedSummary: UnconvertedSummary
	unconvertedByRecord: UnconvertedByRecord[]
	inferredColors: InferredColorRow[]
	/** 途中失敗で停止した場合の失敗内容。成功時は null。 */
	failure: string | null
}

/** 計画から未変換の記録別一覧を作る（未変換のある対象行のみ、行順）。 */
export function unconvertedByRecordFromPlan(plan: ImportPlan): UnconvertedByRecord[] {
	return plan.targets.filter(target => target.unconverted.length > 0).map(target => ({rowNumber: target.rowNumber, wineId: target.wineId, name: target.record.name, unconverted: target.unconverted}))
}

/** レポートを JSON ファイルへ書き出す。 */
export async function writeImportReport(path: string, report: ImportReport): Promise<void> {
	await writeFile(path, `${JSON.stringify(report, null, "\t")}\n`, "utf8")
}
