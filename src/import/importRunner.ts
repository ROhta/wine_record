import {EXPRESSION_CATEGORIES, type ExpressionCategory} from "../domain/taxonomy.js"
import {buildAspectUpserts, buildOverallUpsert} from "../storage/recordMapping.js"
import type {Namespace, UpsertItem, VectorStore} from "../storage/vectorStore.js"
import type {ImportPlan, ImportRowError} from "./importPlan.js"
import {unconvertedByRecordFromPlan, writeImportReport, type ImportReport} from "./report.js"

/** namespace ごとのバッチ件数（research D6）。 */
export const IMPORT_BATCH_SIZE = 100

/** 検証エラーありの計画を apply が拒否した。書き込みも既存照合も行っていない。 */
export class ImportValidationError extends Error {
	readonly errors: ImportRowError[]

	constructor(errors: ImportRowError[]) {
		super(`検証エラーが ${errors.length} 件あるため apply を拒否しました。データまたは写像を直して dry-run し直してください`)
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
