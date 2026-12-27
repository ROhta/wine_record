import {createHash} from "node:crypto"
import {join, resolve} from "node:path"
import {loadConfig, type Config} from "../config.js"
import type {VectorStore} from "../storage/vectorStore.js"
import {CsvParseError, parsePostsCsv} from "./csv.js"
import {createImportPlan, type ImportPlan} from "./importPlan.js"
import {applyImport, findExistingIds, ImportApplyError, ImportProbeError, ImportRollbackError, ImportValidationError, probeImport, rollbackImport} from "./importRunner.js"
import {unconvertedByRecordFromPlan, type ImportReport} from "./report.js"

/**
 * インポート CLI の引数解析・表示・モード振り分け（contracts/import-cli.md）。
 * 入口 `scripts/import-vinica.ts` は実ファイル・環境変数・VectorStore を渡すだけの薄い殻で、
 * ロジックはここに置く。計画生成は importPlan、実行は importRunner が担い、
 * この層は表示と終了コード（成功 0 / 失敗 1）の契約だけを持つ。
 * ワイン以外の 2 件は除外で確定したため `--include-non-wine` は実装しない（未知オプションとして拒否）。
 */

export const IMPORT_CLI_USAGE = [
	"使い方:",
	"  pnpm run import:vinica -- <入力CSV>                     # dry-run（既定・書き込みなし）",
	"  pnpm run import:vinica -- <入力CSV> --probe             # 実機確認（品種付き先頭1件の保存と復元確認）",
	"  pnpm run import:vinica -- <入力CSV> --apply             # 本番書き込み",
	"  pnpm run import:vinica -- --rollback <レポートJSON>     # インポート分の取り消し",
	"",
	"共通オプション:",
	"  --report <path>   レポート JSON の出力先（既定: カレントに import-report-<日時>.json。dry-run は指定時のみ書き出す）",
	"",
	"--probe / --apply / --rollback は環境変数 UPSTASH_VECTOR_REST_URL / UPSTASH_VECTOR_REST_TOKEN が必須。",
	"dry-run は認証情報なしで実行できる（ある場合は既存 ID と照合しスキップ見込みを表示する）。",
].join("\n")

export type ImportCliMode = "dry-run" | "probe" | "apply" | "rollback"

export type ImportCliArgs = {mode: "dry-run" | "probe" | "apply"; inputPath: string; reportPath: string | undefined} | {mode: "rollback"; rollbackReportPath: string; reportPath: string | undefined} | {mode: "help"}

/** 引数の形が契約に合わない。使い方とともに表示して終了コード 1 にする。 */
export class ImportCliUsageError extends Error {
	constructor(message: string) {
		super(message)
		this.name = "ImportCliUsageError"
	}
}

export function parseImportCliArgs(rawArgv: readonly string[]): ImportCliArgs {
	// 契約の実行形式 `pnpm run import:vinica -- ...` では pnpm が `--` をそのまま渡すため、
	// 先頭の `--` だけは区切りとして読み飛ばす（2 つ目以降は通常の「以降は位置引数」として扱う）
	const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv
	// クロージャ経由で書き換えるため、オブジェクトに持って型の絞り込みを避ける
	const state: {mode: ImportCliMode} = {mode: "dry-run"}
	let modeSeen = false
	let inputPath: string | undefined
	let rollbackReportPath: string | undefined
	let reportPath: string | undefined
	let positionalOnly = false

	const setMode = (next: ImportCliMode): void => {
		if (modeSeen) throw new ImportCliUsageError(`モード指定が競合しています（--probe / --apply / --rollback は 1 つだけ）`)
		state.mode = next
		modeSeen = true
	}
	const takeValue = (option: string, inline: string | undefined, index: number): {value: string; nextIndex: number} => {
		if (inline !== undefined) {
			if (inline === "") throw new ImportCliUsageError(`${option} の値が空です`)
			return {value: inline, nextIndex: index}
		}
		const value = argv[index + 1]
		if (value === undefined) throw new ImportCliUsageError(`${option} には値が必要です`)
		return {value, nextIndex: index + 1}
	}

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i] as string
		if (!positionalOnly && arg === "--") {
			positionalOnly = true
			continue
		}
		if (!positionalOnly && (arg === "--help" || arg === "-h")) {
			if (argv.length !== 1) throw new ImportCliUsageError("--help は単独で指定してください")
			return {mode: "help"}
		}
		if (!positionalOnly && arg.startsWith("--")) {
			const eq = arg.indexOf("=")
			const option = eq === -1 ? arg : arg.slice(0, eq)
			const inline = eq === -1 ? undefined : arg.slice(eq + 1)
			if (option === "--probe" || option === "--apply") {
				if (inline !== undefined) throw new ImportCliUsageError(`${option} は値を取りません`)
				setMode(option === "--probe" ? "probe" : "apply")
			} else if (option === "--rollback") {
				setMode("rollback")
				const taken = takeValue(option, inline, i)
				rollbackReportPath = taken.value
				i = taken.nextIndex
			} else if (option === "--report") {
				if (reportPath !== undefined) throw new ImportCliUsageError("--report は 1 回だけ指定できます")
				const taken = takeValue(option, inline, i)
				reportPath = taken.value
				i = taken.nextIndex
			} else {
				throw new ImportCliUsageError(`未知のオプションです: ${option}`)
			}
			continue
		}
		if (inputPath !== undefined) throw new ImportCliUsageError(`位置引数が多すぎます: ${arg}`)
		inputPath = arg
	}

	if (state.mode === "rollback") {
		if (inputPath !== undefined) throw new ImportCliUsageError("--rollback では入力 CSV を指定しません（取り消し元レポートだけを指定）")
		// rollbackReportPath は --rollback の値として必ず入っている
		return {mode: state.mode, rollbackReportPath: rollbackReportPath as string, reportPath}
	}
	if (inputPath === undefined) throw new ImportCliUsageError("入力 CSV が指定されていません")
	return {mode: state.mode, inputPath, reportPath}
}

/** 既定レポートファイル名（カレント直下、`.gitignore` の `import-report-*.json` 対象）。 */
export function defaultImportReportPath(now: Date): string {
	const pad = (value: number): string => String(value).padStart(2, "0")
	const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
	const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
	return `import-report-${date}-${time}.json`
}

/** 計画の表示（dry-run の本体。probe / apply の検証エラー時にも使う）。 */
export function formatImportPlan(plan: ImportPlan): string[] {
	const lines: string[] = []
	lines.push(`入力: ${plan.inputCount} 件 / 対象: ${plan.targets.length} 件 / 除外: ${plan.excluded.length} 件 / 検証エラー: ${plan.errors.length} 件`)
	lines.push("除外:")
	if (plan.excluded.length === 0) lines.push("  なし")
	for (const row of plan.excluded) lines.push(`  - ${row.rowNumber} 行目: ${row.name === "" ? "（ワイン名なし）" : row.name} — ${row.reason}`)
	lines.push("検証エラー:")
	if (plan.errors.length === 0) lines.push("  なし")
	for (const row of plan.errors) {
		for (const error of row.errors) lines.push(`  - ${row.rowNumber} 行目: ${row.name === "" ? "（ワイン名なし）" : row.name} — ${error.field}: ${error.message}`)
	}
	const {aromaTotal, aromaByWord, fruitinessTotal} = plan.unconvertedSummary
	const byWord = Object.entries(aromaByWord)
		.map(([word, count]) => `${word}×${count}`)
		.join(", ")
	lines.push("未変換:")
	lines.push(`  香り: 延べ ${aromaTotal} 語${byWord === "" ? "" : `（${byWord}）`}`)
	lines.push(`  果実味: ${fruitinessTotal} 件`)
	lines.push(`推定色: ${plan.inferredColors.length} 件`)
	for (const row of plan.inferredColors) lines.push(`  - ${row.rowNumber} 行目: ${row.name} → ${row.color}`)
	return lines
}

/** 実行レポートの件数内訳表示。 */
export function formatImportReport(report: ImportReport, reportPath: string): string[] {
	const c = report.counts
	const lines: string[] = []
	if (report.mode === "rollback") {
		lines.push(`削除対象: ${c.targets} 件（4 namespace）/ 対象から外した ID: ${c.skipped} 件`)
	} else {
		lines.push(`入力: ${c.input} 件 / 対象: ${c.targets} 件 / 新規保存: ${c.saved} 件 / スキップ（既存）: ${c.skipped} 件 / 観点補完: ${c.repaired} 件 / 除外: ${c.excluded} 件 / エラー: ${c.errors} 件`)
	}
	lines.push(`レポート: ${reportPath}`)
	return lines
}

/**
 * dry-run の計画レポート（`--report` 指定時のみ書き出す）。
 * 実行レポートと同じ内訳を持ち、`savedIds` は空（取り消し元には使えない形）。
 */
export interface DryRunImportReport extends Omit<ImportReport, "mode"> {
	mode: "dry-run"
	/** 対象行の wineId 一覧（計画の照合用）。 */
	targetIds: string[]
}

/** 取り消し元レポートの形の検証。壊れた・別種の JSON では削除に進まない。 */
export function parseSourceImportReport(text: string): ImportReport {
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		throw new Error("レポート JSON を解釈できません")
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("レポートの形が不正です（オブジェクトではありません）")
	const report = parsed as Record<string, unknown>
	const invalid = (field: string): Error => new Error(`レポートの形が不正です（${field}）`)
	if (report["mode"] !== "apply" && report["mode"] !== "probe" && report["mode"] !== "rollback") throw invalid("mode は apply / probe / rollback のいずれか")
	if (typeof report["executedAt"] !== "string") throw invalid("executedAt")
	if (typeof report["inputSha256"] !== "string") throw invalid("inputSha256")
	const counts = report["counts"]
	if (typeof counts !== "object" || counts === null || Array.isArray(counts)) throw invalid("counts")
	for (const key of ["input", "targets", "saved", "skipped", "repaired", "excluded", "errors"]) {
		if (typeof (counts as Record<string, unknown>)[key] !== "number") throw invalid(`counts.${key}`)
	}
	for (const key of ["savedIds", "skippedIds", "repairedIds"]) {
		const value = report[key]
		if (!Array.isArray(value) || value.some(id => typeof id !== "string")) throw invalid(`${key} は文字列の配列`)
	}
	for (const key of ["excluded", "errors", "unconvertedByRecord", "inferredColors"]) {
		if (!Array.isArray(report[key])) throw invalid(key)
	}
	const summary = report["unconvertedSummary"]
	if (typeof summary !== "object" || summary === null || Array.isArray(summary)) throw invalid("unconvertedSummary")
	if (report["failure"] !== null && typeof report["failure"] !== "string") throw invalid("failure")
	return report as unknown as ImportReport
}

export interface ImportCliDeps {
	env: Record<string, string | undefined>
	readFile: (path: string) => Promise<Buffer>
	/** dry-run の計画レポート書き出し用（probe / apply / rollback のレポートは実行系が書く）。 */
	writeFile: (path: string, contents: string) => Promise<void>
	createStore: (config: Config) => VectorStore
	stdout: (line: string) => void
	stderr: (line: string) => void
	/** テスト用の差し替え口。既定は現在時刻。 */
	now?: () => Date
	/** 既定レポートパスの置き場所と、パス同一性判定の基準。既定はカレント。 */
	cwd?: string
	/** テスト用の差し替え口（実行系のリトライ待ち）。 */
	sleep?: (ms: number) => Promise<void>
	/** probe の復元確認リトライ間隔（ms）。既定は実行系の既定値。 */
	verifyDelayMs?: number
}

function errorMessage(error: unknown): string {
	return Error.isError(error) ? error.message : String(error)
}

/**
 * CLI 本体。終了コードを返す（成功 0、検証エラー・入力形式不正・認証情報欠落・
 * probe 失敗・書き込み失敗は 1。contracts/import-cli.md）。
 * 認証情報の値は表示しない（loadConfig のエラーはフィールド名のみ）。
 */
export async function runImportCli(argv: readonly string[], deps: ImportCliDeps): Promise<number> {
	let args: ImportCliArgs
	try {
		args = parseImportCliArgs(argv)
	} catch (error) {
		deps.stderr(errorMessage(error))
		deps.stderr(IMPORT_CLI_USAGE)
		return 1
	}
	if (args.mode === "help") {
		deps.stdout(IMPORT_CLI_USAGE)
		return 0
	}

	const now = deps.now?.() ?? new Date()
	const reportPath = args.reportPath ?? join(deps.cwd ?? ".", defaultImportReportPath(now))
	const samePath = (a: string, b: string): boolean => resolve(deps.cwd ?? ".", a) === resolve(deps.cwd ?? ".", b)

	/** 認証情報を読み store を作る。欠落時はフィールド名のみ表示して null を返す。 */
	const loadStore = (): VectorStore | null => {
		try {
			return deps.createStore(loadConfig(deps.env))
		} catch (error) {
			deps.stderr(errorMessage(error))
			return null
		}
	}

	if (args.mode === "rollback") {
		if (samePath(reportPath, args.rollbackReportPath)) {
			deps.stderr("レポート出力先が取り消し元レポートと同じです（上書きを避けるため別のパスを指定してください）")
			return 1
		}
		let sourceReport: ImportReport
		try {
			sourceReport = parseSourceImportReport((await deps.readFile(args.rollbackReportPath)).toString("utf8"))
		} catch (error) {
			deps.stderr(`取り消し元レポートを読めません（${args.rollbackReportPath}）: ${errorMessage(error)}`)
			return 1
		}
		const store = loadStore()
		if (store === null) return 1
		deps.stdout("モード: rollback（インポート分の取り消し）")
		try {
			const report = await rollbackImport({
				store,
				sourceReport,
				reportPath,
				sleep: deps.sleep,
				onWarning: id => deps.stderr(`警告: vinica- 接頭辞を持たない ID を削除対象から外しました: ${id}`),
				onBeforeDelete: ({targetIds}) => deps.stdout(`削除対象: ${targetIds.length} 件（4 namespace）`),
			})
			for (const line of formatImportReport(report, reportPath)) deps.stdout(line)
			deps.stdout("rollback が完了しました")
			return 0
		} catch (error) {
			deps.stderr(errorMessage(error))
			if (error instanceof ImportRollbackError) for (const line of formatImportReport(error.report, reportPath)) deps.stdout(line)
			return 1
		}
	}

	// dry-run / probe / apply: 入力を読み、計画を生成する（書き込みはまだ行わない）
	let inputBytes: Buffer
	try {
		inputBytes = await deps.readFile(args.inputPath)
	} catch (error) {
		deps.stderr(`入力 CSV を読めません（${args.inputPath}）: ${errorMessage(error)}`)
		return 1
	}
	const inputSha256 = createHash("sha256").update(inputBytes).digest("hex")
	let plan: ImportPlan
	try {
		plan = createImportPlan(parsePostsCsv(inputBytes.toString("utf8")))
	} catch (error) {
		if (error instanceof CsvParseError) {
			deps.stderr(`入力 CSV の形式が不正です: ${error.message}`)
			return 1
		}
		throw error
	}
	if ((args.mode !== "dry-run" || args.reportPath !== undefined) && samePath(reportPath, args.inputPath)) {
		deps.stderr("レポート出力先が入力 CSV と同じです（上書きを避けるため別のパスを指定してください）")
		return 1
	}

	if (args.mode === "dry-run") {
		deps.stdout("モード: dry-run（書き込みなし）")
		for (const line of formatImportPlan(plan)) deps.stdout(line)
		let skippedIds: string[] = []
		const hasCredentials = Boolean(deps.env["UPSTASH_VECTOR_REST_URL"]) || Boolean(deps.env["UPSTASH_VECTOR_REST_TOKEN"])
		if (hasCredentials) {
			const store = loadStore()
			if (store === null) return 1
			try {
				const existing = await findExistingIds(
					store,
					"overall",
					plan.targets.map(t => t.wineId),
					{sleep: deps.sleep},
				)
				skippedIds = plan.targets.filter(t => existing.has(t.wineId)).map(t => t.wineId)
			} catch (error) {
				deps.stderr(`既存 ID の照合に失敗しました: ${errorMessage(error)}`)
				return 1
			}
			deps.stdout(`既存 ID との照合: スキップ見込み: ${skippedIds.length} 件 / 新規見込み: ${plan.targets.length - skippedIds.length} 件`)
		} else {
			deps.stdout("認証情報が無いため既存 ID との照合は行っていません")
		}
		if (args.reportPath !== undefined) {
			const report: DryRunImportReport = {
				mode: "dry-run",
				executedAt: now.toISOString(),
				inputSha256,
				counts: {input: plan.inputCount, targets: plan.targets.length, saved: 0, skipped: skippedIds.length, repaired: 0, excluded: plan.excluded.length, errors: plan.errors.length},
				savedIds: [],
				skippedIds,
				repairedIds: [],
				excluded: plan.excluded,
				errors: plan.errors,
				unconvertedSummary: plan.unconvertedSummary,
				unconvertedByRecord: unconvertedByRecordFromPlan(plan),
				inferredColors: plan.inferredColors,
				failure: null,
				targetIds: plan.targets.map(t => t.wineId),
			}
			try {
				await deps.writeFile(args.reportPath, `${JSON.stringify(report, null, "\t")}\n`)
			} catch (error) {
				deps.stderr(`レポートを書き出せません（${args.reportPath}）: ${errorMessage(error)}`)
				return 1
			}
			deps.stdout(`レポート: ${args.reportPath}`)
		}
		return plan.errors.length === 0 ? 0 : 1
	}

	// probe / apply
	deps.stdout(args.mode === "probe" ? "モード: probe（品種付き先頭1件の保存と復元確認）" : "モード: apply（本番書き込み）")
	deps.stdout(`入力: ${plan.inputCount} 件 / 対象: ${plan.targets.length} 件 / 除外: ${plan.excluded.length} 件 / 検証エラー: ${plan.errors.length} 件`)
	if (plan.errors.length > 0) {
		for (const line of formatImportPlan(plan)) deps.stdout(line)
		deps.stderr(`検証エラーが ${plan.errors.length} 件あるため ${args.mode} を拒否しました。データまたは写像を直して dry-run し直してください`)
		return 1
	}
	const store = loadStore()
	if (store === null) return 1
	try {
		const report = args.mode === "probe" ? await probeImport({store, plan, inputSha256, reportPath, sleep: deps.sleep, verifyDelayMs: deps.verifyDelayMs}) : await applyImport({store, plan, inputSha256, reportPath, sleep: deps.sleep})
		for (const line of formatImportReport(report, reportPath)) deps.stdout(line)
		deps.stdout(args.mode === "probe" ? "probe が成功しました（保存した 1 件は後続の --apply でスキップされます）" : "apply が完了しました")
		return 0
	} catch (error) {
		deps.stderr(errorMessage(error))
		if (error instanceof ImportApplyError || error instanceof ImportProbeError) {
			for (const line of formatImportReport(error.report, reportPath)) deps.stdout(line)
		} else if (error instanceof ImportValidationError) {
			for (const line of formatImportPlan(plan)) deps.stdout(line)
		}
		return 1
	}
}
