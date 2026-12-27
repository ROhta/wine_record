import {EXPRESSION_CATEGORIES, type ExpressionCategory} from "../domain/taxonomy.js"
import {buildAspectUpserts, buildOverallUpsert} from "../storage/recordMapping.js"
import type {Namespace, UpsertItem, VectorStore} from "../storage/vectorStore.js"
import type {ImportPlan, ImportRowError} from "./importPlan.js"
import {unconvertedByRecordFromPlan, writeImportReport, type ImportReport} from "./report.js"

/** namespace ごとのバッチ件数（research D6）。 */
export const IMPORT_BATCH_SIZE = 100

/** 検証エラーありの計画を apply / probe が拒否した。書き込みも既存照合も行っていない。 */
export class ImportValidationError extends Error {
	readonly errors: ImportRowError[]

	constructor(errors: ImportRowError[], mode: "apply" | "probe" = "apply") {
		super(`検証エラーが ${errors.length} 件あるため ${mode} を拒否しました。データまたは写像を直して dry-run し直してください`)
		this.name = "ImportValidationError"
		this.errors = errors
	}
}

/** 書き込み途中の恒常的失敗（またはリトライ上限到達）で停止した。そこまでのレポートを持つ。保存完了後のレポート書き出し失敗でも、保存結果を持つレポートを載せて投げる。 */
export class ImportApplyError extends Error {
	readonly report: ImportReport
	override readonly cause: unknown

	constructor(report: ImportReport, cause: unknown) {
		super(`インポートが途中で失敗しました: ${report.failure ?? "不明なエラー"}。再実行すれば不足分だけが入ります`)
		this.name = "ImportApplyError"
		this.report = report
		this.cause = cause
	}
}

export interface ImportRetryOptions {
	/** 429 / 5xx の最大リトライ回数（初回を除く）。既定 5。 */
	maxRetries?: number
	/** 指数バックオフの初回待ち時間（ms）。既定 500。以降 2 倍ずつ。 */
	baseDelayMs?: number
	/** テスト用の差し替え口。既定は setTimeout。 */
	sleep?: (ms: number) => Promise<void>
}

/**
 * 429 / 5xx かどうか。Upstash SDK は HTTP ステータスをエラーオブジェクトに残さず
 * メッセージに含める場合があるため、status プロパティとメッセージの両方を見る。
 */
export function isRetryableImportError(error: unknown): boolean {
	if (typeof error === "object" && error !== null) {
		for (const key of ["status", "statusCode"] as const) {
			const value = (error as Record<string, unknown>)[key]
			if (typeof value === "number") return value === 429 || value >= 500
		}
	}
	const message = Error.isError(error) ? error.message : String(error)
	if (/too many requests|rate.?limit/i.test(message)) return true
	const statusMatch = /\bstatus(?:\s+code)?\s*[:=]?\s*(\d{3})\b/i.exec(message) ?? /^\s*(\d{3})\b/.exec(message)
	if (statusMatch?.[1] === undefined) return false
	const status = Number(statusMatch[1])
	return status === 429 || status >= 500
}

/** 429 / 5xx を指数バックオフでリトライする。恒常的失敗はそのまま投げる。 */
export async function withImportRetry<T>(operation: () => Promise<T>, options: ImportRetryOptions = {}): Promise<T> {
	const maxRetries = options.maxRetries ?? 5
	const baseDelayMs = options.baseDelayMs ?? 500
	if (!Number.isInteger(maxRetries) || maxRetries < 0) throw new RangeError(`maxRetries は 0 以上の整数でなければなりません: ${maxRetries}`)
	if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0) throw new RangeError(`baseDelayMs は 0 以上の数でなければなりません: ${baseDelayMs}`)
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await operation()
		} catch (error) {
			if (attempt >= maxRetries || !isRetryableImportError(error)) throw error
			await sleep(baseDelayMs * 2 ** attempt)
		}
	}
}

function chunk<T>(items: readonly T[], size: number): T[][] {
	const chunks: T[][] = []
	for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size))
	return chunks
}

/**
 * namespace 内に存在する ID の集合を返す（バッチ fetch + リトライ付き）。
 * dry-run のスキップ見込み照合（Phase 4）でも使う。
 */
export async function findExistingIds(store: VectorStore, namespace: Namespace, ids: readonly string[], options: ImportRetryOptions & {batchSize?: number} = {}): Promise<Set<string>> {
	const batchSize = options.batchSize ?? IMPORT_BATCH_SIZE
	if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError(`batchSize は 1 以上の整数でなければなりません: ${batchSize}`)
	const existing = new Set<string>()
	for (const batch of chunk(ids, batchSize)) {
		const fetched = await withImportRetry(() => store.fetch(namespace, batch), options)
		for (const record of fetched) existing.add(record.id)
	}
	return existing
}

export interface ApplyImportOptions extends ImportRetryOptions {
	store: VectorStore
	plan: ImportPlan
	/** 入力 CSV の sha256（レポートに記録する）。 */
	inputSha256: string
	/** 指定時は成功・途中失敗のどちらでもレポート JSON を書き出す。 */
	reportPath?: string
	/** テスト用の差し替え口。既定は現在時刻（UTC ISO 8601）。 */
	now?: () => string
	/** namespace ごとのバッチ件数。既定 100（research D6）。 */
	batchSize?: number
}

/**
 * 計画を保存する（research D2・D6）。
 * 書き込み前に overall を fetch し、既存 ID はスキップ（上書きしない）、
 * 観点の欠けだけ補完し、新規分だけを overall → 観点別の順にバッチ保存する。
 * 保存形は既存 recordMapping そのままで、メタデータにインポート由来のキーは足さない。
 * 検証エラーが 1 件でもある計画は拒否し、一切書き込まない。
 * 恒常的失敗では即時停止し、そこまでのレポートを書き出して ImportApplyError を投げる。
 * 再実行すれば不足分だけが入る（冪等・再開可能）。
 */
export async function applyImport(options: ApplyImportOptions): Promise<ImportReport> {
	const {store, plan} = options
	if (plan.errors.length > 0) throw new ImportValidationError(plan.errors)

	const batchSize = options.batchSize ?? IMPORT_BATCH_SIZE
	if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError(`batchSize は 1 以上の整数でなければなりません: ${batchSize}`)
	const savedIds: string[] = []
	const skippedIds: string[] = []
	/** 補完が必要な観点と、補完が完了した観点（記録ごと）。 */
	const repairNeeded = new Map<string, Set<ExpressionCategory>>()
	const repairDone = new Map<string, Set<ExpressionCategory>>()

	const buildReport = (failure: string | null): ImportReport => {
		const repairedIds = plan.targets
			.filter(target => {
				const needed = repairNeeded.get(target.wineId)
				return needed !== undefined && needed.size > 0 && [...needed].every(ns => repairDone.get(target.wineId)?.has(ns) === true)
			})
			.map(target => target.wineId)
		return {
			mode: "apply",
			executedAt: options.now?.() ?? Temporal.Now.instant().toString({smallestUnit: "millisecond"}),
			inputSha256: options.inputSha256,
			counts: {
				input: plan.inputCount,
				targets: plan.targets.length,
				saved: savedIds.length,
				skipped: skippedIds.length,
				repaired: repairedIds.length,
				excluded: plan.excluded.length,
				errors: plan.errors.length,
			},
			savedIds: [...savedIds],
			skippedIds: [...skippedIds],
			repairedIds,
			excluded: plan.excluded,
			errors: plan.errors,
			unconvertedSummary: plan.unconvertedSummary,
			unconvertedByRecord: unconvertedByRecordFromPlan(plan),
			inferredColors: plan.inferredColors,
			failure,
		}
	}

	try {
		const existingOverall = await findExistingIds(
			store,
			"overall",
			plan.targets.map(t => t.wineId),
			{...options, batchSize},
		)
		const existingTargets = plan.targets.filter(t => existingOverall.has(t.wineId))
		const newTargets = plan.targets.filter(t => !existingOverall.has(t.wineId))
		skippedIds.push(...existingTargets.map(t => t.wineId))

		// 既存記録の観点欠けを調べる（表現が空の観点は現行どおり保存対象にしない）
		const aspectItems = new Map<ExpressionCategory, UpsertItem[]>(EXPRESSION_CATEGORIES.map(ns => [ns, []]))
		const pushAspect = (namespace: ExpressionCategory, item: UpsertItem): void => {
			aspectItems.get(namespace)?.push(item)
		}
		for (const category of EXPRESSION_CATEGORIES) {
			const needing = existingTargets.filter(t => buildAspectUpserts(t.record).some(a => a.namespace === category))
			if (needing.length === 0) continue
			const existingAspect = await findExistingIds(
				store,
				category,
				needing.map(t => t.wineId),
				{...options, batchSize},
			)
			for (const target of needing) {
				if (existingAspect.has(target.wineId)) continue
				const aspect = buildAspectUpserts(target.record).find(a => a.namespace === category)
				if (aspect === undefined) continue
				pushAspect(category, aspect.item)
				const needed = repairNeeded.get(target.wineId) ?? new Set<ExpressionCategory>()
				needed.add(category)
				repairNeeded.set(target.wineId, needed)
			}
		}
		for (const target of newTargets) {
			for (const {namespace, item} of buildAspectUpserts(target.record)) pushAspect(namespace, item)
		}

		// overall（正本）を先に保存する。バッチ成功分が savedIds になる
		for (const batch of chunk(newTargets, batchSize)) {
			const items = batch.map(t => buildOverallUpsert(t.record))
			await withImportRetry(() => store.upsertMany("overall", items), options)
			savedIds.push(...batch.map(t => t.wineId))
		}
		// 観点別は新規分と補完分をまとめて namespace ごとに送る
		for (const category of EXPRESSION_CATEGORIES) {
			for (const batch of chunk(aspectItems.get(category) ?? [], batchSize)) {
				await withImportRetry(() => store.upsertMany(category, batch), options)
				for (const item of batch) {
					if (!repairNeeded.get(item.id)?.has(category)) continue
					const done = repairDone.get(item.id) ?? new Set<ExpressionCategory>()
					done.add(category)
					repairDone.set(item.id, done)
				}
			}
		}
	} catch (error) {
		const report = buildReport(Error.isError(error) ? error.message : String(error))
		if (options.reportPath !== undefined) {
			try {
				await writeImportReport(options.reportPath, report)
			} catch {
				// レポート書き出しの失敗で本来の失敗を覆い隠さない（レポート自体は例外に載る）
			}
		}
		throw new ImportApplyError(report, error)
	}

	const report = buildReport(null)
	if (options.reportPath !== undefined) {
		try {
			await writeImportReport(options.reportPath, report)
		} catch (error) {
			// 保存は完了している。再実行では savedIds が skippedIds に移り今回分を復元できないため、
			// 書き出し失敗でも保存結果を持つレポートを例外に載せて呼び出し元へ渡す
			const message = Error.isError(error) ? error.message : String(error)
			throw new ImportApplyError(buildReport(`レポートの書き出しに失敗しました（保存自体は完了）: ${message}`), error)
		}
	}
	return report
}

/** probe が失敗した（品種付き対象なし・保存失敗・復元不一致）。そこまでのレポートを持つ。 */
export class ImportProbeError extends Error {
	readonly report: ImportReport
	override readonly cause: unknown

	constructor(report: ImportReport, cause?: unknown) {
		super(`probe が失敗しました: ${report.failure ?? "不明なエラー"}`)
		this.name = "ImportProbeError"
		this.report = report
		this.cause = cause
	}
}

/** rollback の削除途中で停止した。そこまでのレポートを持つ。再実行すれば残りが消える。 */
export class ImportRollbackError extends Error {
	readonly report: ImportReport
	override readonly cause: unknown

	constructor(report: ImportReport, cause: unknown) {
		super(`rollback が途中で失敗しました: ${report.failure ?? "不明なエラー"}。再実行すれば残りが消えます`)
		this.name = "ImportRollbackError"
		this.report = report
		this.cause = cause
	}
}

/** 4 namespace 全て（overall が正本、残りは観点別）。削除・後始末の対象範囲。 */
const ALL_NAMESPACES: readonly Namespace[] = ["overall", ...EXPRESSION_CATEGORIES]

/** vinica- 接頭辞（research D1）。インポート分の判別はこれだけに依る。 */
const IMPORT_ID_PREFIX = "vinica-"

/** 失敗レポートを書き出す。書き出し失敗で本来の失敗を覆い隠さない（レポート自体は例外に載る）。 */
async function writeFailureReport(path: string | undefined, report: ImportReport): Promise<void> {
	if (path === undefined) return
	try {
		await writeImportReport(path, report)
	} catch {
		// 握りつぶす（apply の途中失敗と同じ扱い）
	}
}

export interface ProbeImportOptions extends ImportRetryOptions {
	store: VectorStore
	plan: ImportPlan
	/** 入力 CSV の sha256（レポートに記録する）。 */
	inputSha256: string
	/** 指定時は成功・失敗のどちらでもレポート JSON を書き出す。 */
	reportPath?: string
	/** テスト用の差し替え口。既定は現在時刻（UTC ISO 8601）。 */
	now?: () => string
	/** 復元確認の最大試行回数（結果整合性の遅延対策）。既定 5。 */
	verifyMaxAttempts?: number
	/** 復元確認のリトライ間隔（ms）。既定 1000。 */
	verifyDelayMs?: number
}

/** 復元された grapeVarieties が保存したオブジェクト配列と完全一致するか。 */
function grapeVarietiesRestored(actual: unknown, expected: readonly {nameEn: string | null; nameJa: string | null}[]): boolean {
	if (!Array.isArray(actual) || actual.length !== expected.length) return false
	return expected.every((variety, i) => {
		const restored: unknown = actual[i]
		if (typeof restored !== "object" || restored === null || Array.isArray(restored)) return false
		const keys = Object.keys(restored).sort()
		if (keys.length !== 2 || keys[0] !== "nameEn" || keys[1] !== "nameJa") return false
		const record = restored as Record<string, unknown>
		return record["nameEn"] === variety.nameEn && record["nameJa"] === variety.nameJa
	})
}

/**
 * 本番書き込み前の実機確認（FR-011、research D5）。
 * 品種を持つ先頭 1 件を本番経路（overall → 観点別）で保存し、fetch / scan 両経路で
 * grapeVarieties がオブジェクト配列のまま復元されることを、結果整合性の遅延に備えた
 * リトライ付きで確認する。成功すればその 1 件はインポート済みとして残り、後続 apply で
 * スキップされる。失敗すれば今回保存した分を 4 namespace 全てから削除して停止する
 * （spec 006 T028 の代替を実施してから再試行する分岐）。
 * 既に存在する記録は書き換えず復元確認だけ行う。その復元が一致しない場合も失敗として
 * 報告するが、既存記録は削除しない（FR-008。削除は今回保存した分だけに限る）。
 * 検証エラーがある計画は apply と同様に拒否する。
 */
export async function probeImport(options: ProbeImportOptions): Promise<ImportReport> {
	const {store, plan} = options
	if (plan.errors.length > 0) throw new ImportValidationError(plan.errors, "probe")
	const verifyMaxAttempts = options.verifyMaxAttempts ?? 5
	const verifyDelayMs = options.verifyDelayMs ?? 1000
	if (!Number.isInteger(verifyMaxAttempts) || verifyMaxAttempts < 1) throw new RangeError(`verifyMaxAttempts は 1 以上の整数でなければなりません: ${verifyMaxAttempts}`)
	if (!Number.isFinite(verifyDelayMs) || verifyDelayMs < 0) throw new RangeError(`verifyDelayMs は 0 以上の数でなければなりません: ${verifyDelayMs}`)
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))

	const target = plan.targets.find(t => t.record.grapeVarieties.length > 0)
	let saved = false
	let skipped = false
	const buildReport = (failure: string | null): ImportReport => ({
		mode: "probe",
		executedAt: options.now?.() ?? Temporal.Now.instant().toString({smallestUnit: "millisecond"}),
		inputSha256: options.inputSha256,
		counts: {
			input: plan.inputCount,
			targets: plan.targets.length,
			saved: saved && failure === null ? 1 : 0,
			skipped: skipped ? 1 : 0,
			repaired: 0,
			excluded: plan.excluded.length,
			errors: plan.errors.length,
		},
		savedIds: saved && failure === null && target !== undefined ? [target.wineId] : [],
		skippedIds: skipped && target !== undefined ? [target.wineId] : [],
		repairedIds: [],
		excluded: plan.excluded,
		errors: plan.errors,
		unconvertedSummary: plan.unconvertedSummary,
		unconvertedByRecord: unconvertedByRecordFromPlan(plan),
		inferredColors: plan.inferredColors,
		failure,
	})
	const fail = async (failure: string, cause?: unknown): Promise<never> => {
		const report = buildReport(failure)
		await writeFailureReport(options.reportPath, report)
		throw new ImportProbeError(report, cause)
	}

	if (target === undefined) {
		return fail("品種を持つ対象行が無いため probe できません。入力を確認してください")
	}

	// 既存判定。ここで失敗したら状態不明のため、削除などの後始末はしない
	let existing: Set<string>
	try {
		existing = await findExistingIds(store, "overall", [target.wineId], options)
	} catch (error) {
		return fail(`既存判定に失敗しました: ${Error.isError(error) ? error.message : String(error)}`, error)
	}
	skipped = existing.has(target.wineId)

	if (!skipped) {
		try {
			await withImportRetry(() => store.upsertMany("overall", [buildOverallUpsert(target.record)]), options)
			// overall の保存が受理された時点から、失敗時は後始末の削除対象になる
			saved = true
			for (const {namespace, item} of buildAspectUpserts(target.record)) {
				await withImportRetry(() => store.upsertMany(namespace, [item]), options)
			}
		} catch (error) {
			const cleanupFailure = await deleteFromAllNamespaces(store, [target.wineId], options)
			const detail = Error.isError(error) ? error.message : String(error)
			return fail(cleanupFailure === null ? `保存に失敗しました: ${detail}` : `保存に失敗しました: ${detail}（後始末の削除も失敗: ${cleanupFailure}）`, error)
		}
	}

	// fetch / scan 両経路の復元確認。遅延で見えない・一致しない間はリトライする
	const expected = target.record.grapeVarieties
	let mismatch = "復元確認が完了しませんでした"
	for (let attempt = 1; attempt <= verifyMaxAttempts; attempt += 1) {
		try {
			const fetched = await withImportRetry(() => store.fetch("overall", [target.wineId]), options)
			const fetchedVarieties = fetched.find(r => r.id === target.wineId)?.metadata?.["grapeVarieties"]
			if (!grapeVarietiesRestored(fetchedVarieties, expected)) {
				mismatch = `fetch 経路で grapeVarieties がオブジェクト配列のまま復元されませんでした（期待: ${JSON.stringify(expected)}、実際: ${JSON.stringify(fetchedVarieties ?? null)}）`
			} else {
				const scanned = await withImportRetry(() => store.scan("overall"), options)
				const scannedVarieties = scanned.find(r => r.id === target.wineId)?.metadata?.["grapeVarieties"]
				if (grapeVarietiesRestored(scannedVarieties, expected)) {
					const report = buildReport(null)
					if (options.reportPath !== undefined) await writeImportReport(options.reportPath, report)
					return report
				}
				mismatch = `scan 経路で grapeVarieties がオブジェクト配列のまま復元されませんでした（期待: ${JSON.stringify(expected)}、実際: ${JSON.stringify(scannedVarieties ?? null)}）`
			}
		} catch (error) {
			mismatch = `復元確認に失敗しました: ${Error.isError(error) ? error.message : String(error)}`
			// 429 / 5xx は withImportRetry が吸収済み。恒常的失敗は繰り返しても直らない
			if (attempt === verifyMaxAttempts || !isRetryableImportError(error)) {
				if (!skipped) {
					const cleanupFailure = await deleteFromAllNamespaces(store, [target.wineId], options)
					if (cleanupFailure !== null) mismatch += `（後始末の削除も失敗: ${cleanupFailure}）`
				}
				return fail(mismatch, error)
			}
		}
		if (attempt < verifyMaxAttempts) await sleep(verifyDelayMs)
	}

	if (!skipped) {
		const cleanupFailure = await deleteFromAllNamespaces(store, [target.wineId], options)
		if (cleanupFailure !== null) mismatch += `（後始末の削除も失敗: ${cleanupFailure}）`
	}
	return fail(mismatch)
}

/** 4 namespace 全てから削除する。全て成功すれば null、失敗があればその内容（全 namespace を試みる）。 */
async function deleteFromAllNamespaces(store: VectorStore, ids: readonly string[], options: ImportRetryOptions & {batchSize?: number}): Promise<string | null> {
	const failures: string[] = []
	for (const namespace of ALL_NAMESPACES) {
		try {
			for (const batch of chunk(ids, options.batchSize ?? IMPORT_BATCH_SIZE)) {
				await withImportRetry(() => store.deleteMany(namespace, batch), options)
			}
		} catch (error) {
			failures.push(`${namespace}: ${Error.isError(error) ? error.message : String(error)}`)
		}
	}
	return failures.length === 0 ? null : failures.join(" / ")
}

export interface RollbackImportOptions extends ImportRetryOptions {
	store: VectorStore
	/** 取り消し元のレポート。その savedIds のうち vinica- 接頭辞のものだけを削除する。 */
	sourceReport: ImportReport
	/** 指定時は削除前と完了・失敗時のどちらでもレポート JSON を書き出す。 */
	reportPath?: string
	/** テスト用の差し替え口。既定は現在時刻（UTC ISO 8601）。 */
	now?: () => string
	/** namespace ごとのバッチ件数。既定 100（research D6）。 */
	batchSize?: number
	/** vinica- 接頭辞を持たず対象から外した ID ごとの警告（CLI の表示用）。 */
	onWarning?: (rejectedId: string) => void
	/** レポート書き出し後・削除開始前の通知（削除件数の提示用）。 */
	onBeforeDelete?: (info: {targetIds: string[]; rejectedIds: string[]}) => void | Promise<void>
}

/**
 * インポート分の取り消し（US4、research D7）。
 * 元レポートの savedIds から vinica- 接頭辞の ID のみを 4 namespace 全てから
 * バッチ削除する。接頭辞を持たない ID は警告して対象から外すため、レポートの
 * 改変や誤指定でも通常利用の記録（UUID）は消えない。
 * 契約どおり、削除前にレポートを書き出して件数を提示（onBeforeDelete）してから削除する。
 * 途中失敗では失敗内容をレポートへ上書きして ImportRollbackError を投げる。
 * 削除は冪等なため、同じ元レポートで再実行すれば残りが消える。
 * レポートを失った場合の接頭辞走査による ID 再構成は手順（quickstart）として残し、
 * コード化はしない（原則 V）。
 */
export async function rollbackImport(options: RollbackImportOptions): Promise<ImportReport> {
	const {store, sourceReport} = options
	const batchSize = options.batchSize ?? IMPORT_BATCH_SIZE
	if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError(`batchSize は 1 以上の整数でなければなりません: ${batchSize}`)

	const targetIds: string[] = []
	const rejectedIds: string[] = []
	for (const id of sourceReport.savedIds) {
		if (id.startsWith(IMPORT_ID_PREFIX)) {
			if (!targetIds.includes(id)) targetIds.push(id)
		} else if (!rejectedIds.includes(id)) {
			rejectedIds.push(id)
		}
	}
	for (const id of rejectedIds) options.onWarning?.(id)

	const buildReport = (failure: string | null): ImportReport => ({
		mode: "rollback",
		executedAt: options.now?.() ?? Temporal.Now.instant().toString({smallestUnit: "millisecond"}),
		inputSha256: sourceReport.inputSha256,
		counts: {
			input: sourceReport.savedIds.length,
			targets: targetIds.length,
			saved: 0,
			skipped: rejectedIds.length,
			repaired: 0,
			excluded: 0,
			errors: 0,
		},
		savedIds: [...targetIds],
		skippedIds: [...rejectedIds],
		repairedIds: [],
		excluded: [],
		errors: [],
		unconvertedSummary: {aromaTotal: 0, aromaByWord: {}, fruitinessTotal: 0},
		unconvertedByRecord: [],
		inferredColors: [],
		failure,
	})

	// 削除前にレポートを書き出す（契約）。書き出しに失敗したら削除しない
	const report = buildReport(null)
	if (options.reportPath !== undefined) await writeImportReport(options.reportPath, report)
	await options.onBeforeDelete?.({targetIds: [...targetIds], rejectedIds: [...rejectedIds]})

	try {
		for (const namespace of ALL_NAMESPACES) {
			for (const batch of chunk(targetIds, batchSize)) {
				await withImportRetry(() => store.deleteMany(namespace, batch), options)
			}
		}
	} catch (error) {
		const failureReport = buildReport(Error.isError(error) ? error.message : String(error))
		await writeFailureReport(options.reportPath, failureReport)
		throw new ImportRollbackError(failureReport, error)
	}

	if (options.reportPath !== undefined) await writeImportReport(options.reportPath, report)
	return report
}
