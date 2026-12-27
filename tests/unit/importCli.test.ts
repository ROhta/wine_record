import {createHash} from "node:crypto"
import {mkdtemp, readFile} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {describe, expect, it, vi} from "vite-plus/test"
import {defaultImportReportPath, ImportCliUsageError, parseImportCliArgs, runImportCli, type ImportCliDeps} from "../../src/import/importCli.js"
import {deriveWineId} from "../../src/import/importPlan.js"
import {POSTS_COLUMNS, type PostsRow} from "../../src/import/postsRow.js"
import type {ImportReport} from "../../src/import/report.js"
import type {VectorStore} from "../../src/storage/vectorStore.js"
import {makePostsRow} from "../fixtures/postsRow.js"
import {makeStatefulStore, type StatefulStore} from "../fixtures/vectorStore.js"

const CREDS = {UPSTASH_VECTOR_REST_URL: "https://example.invalid", UPSTASH_VECTOR_REST_TOKEN: "secret-token-value"}

function csvOf(rows: PostsRow[]): string {
	const escape = (value: string): string => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)
	return [POSTS_COLUMNS.join(","), ...rows.map(row => POSTS_COLUMNS.map(column => escape(row[column])).join(","))].join("\n") + "\n"
}

/** 対象 2 件（うち推定色 1 件）・除外 2 件（名前空・ワイン以外）・未変換ありの合成 CSV。 */
function sampleCsv(): string {
	return csvOf([
		makePostsRow({香り: "Blackberry, Alcohol", 果実味: "普通", "品種1(名称1)": "Pinot Noir", "品種1(名称2)": "ピノ・ノワール"}),
		makePostsRow({"ワイン名(名称1)": "Romio Chianti", 投稿日時: "2024/02/01 20:00", スタイル: "不明"}),
		makePostsRow({"ワイン名(名称1)": "", 投稿日時: "2024/02/02 20:00", スタイル: "不明"}),
		makePostsRow({"ワイン名(名称1)": "ワイン以外の飲料", 投稿日時: "2024/02/03 20:00", スタイル: "不明"}),
	])
}

interface Harness {
	deps: ImportCliDeps
	files: Map<string, Buffer>
	written: Map<string, string>
	stdout: string[]
	stderr: string[]
	stateful: StatefulStore
	createStore: ReturnType<typeof vi.fn>
}

function harness(options: {env?: Record<string, string | undefined>; store?: VectorStore; cwd?: string} = {}): Harness {
	const files = new Map<string, Buffer>([["posts.csv", Buffer.from(sampleCsv(), "utf8")]])
	const written = new Map<string, string>()
	const stdout: string[] = []
	const stderr: string[] = []
	const stateful = makeStatefulStore()
	const createStore = vi.fn(() => options.store ?? stateful.store)
	return {
		files,
		written,
		stdout,
		stderr,
		stateful,
		createStore,
		deps: {
			env: options.env ?? {},
			readFile: path => {
				const found = files.get(path)
				return found === undefined ? Promise.reject(Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {code: "ENOENT"})) : Promise.resolve(found)
			},
			writeFile: (path, contents) => {
				written.set(path, contents)
				return Promise.resolve()
			},
			createStore,
			stdout: line => stdout.push(line),
			stderr: line => stderr.push(line),
			now: () => new Date(2026, 11, 27, 16, 30, 5),
			cwd: options.cwd,
			sleep: () => Promise.resolve(),
			verifyDelayMs: 0,
		},
	}
}

async function tempDir(): Promise<string> {
	return mkdtemp(join(tmpdir(), "wine-import-cli-"))
}

describe("parseImportCliArgs", () => {
	it("既定は dry-run で、入力 CSV だけを受け取る", () => {
		expect(parseImportCliArgs(["posts.csv"])).toEqual({mode: "dry-run", inputPath: "posts.csv", reportPath: undefined})
	})

	it("--probe / --apply / --rollback / --report を解析する（= 形式も可）", () => {
		expect(parseImportCliArgs(["posts.csv", "--probe"])).toMatchObject({mode: "probe", inputPath: "posts.csv"})
		expect(parseImportCliArgs(["--apply", "posts.csv", "--report", "out.json"])).toEqual({mode: "apply", inputPath: "posts.csv", reportPath: "out.json"})
		expect(parseImportCliArgs(["--rollback=apply-report.json", "--report=rollback-report.json"])).toEqual({mode: "rollback", rollbackReportPath: "apply-report.json", reportPath: "rollback-report.json"})
	})

	it("pnpm がそのまま渡す先頭の -- は区切りとして読み飛ばす（契約の実行形式）", () => {
		expect(parseImportCliArgs(["--", "posts.csv", "--apply"])).toMatchObject({mode: "apply", inputPath: "posts.csv"})
		expect(parseImportCliArgs(["--", "--rollback", "r.json"])).toMatchObject({mode: "rollback", rollbackReportPath: "r.json"})
		expect(parseImportCliArgs(["--", "--help"])).toEqual({mode: "help"})
	})

	it("未知オプション（--include-non-wine を含む）はエラーになる", () => {
		expect(() => parseImportCliArgs(["posts.csv", "--include-non-wine"])).toThrow(ImportCliUsageError)
		expect(() => parseImportCliArgs(["posts.csv", "--force"])).toThrow(/未知のオプション/)
	})

	it("入力ファイル欠落・余分な位置引数・モード競合・値欠落はエラーになる", () => {
		expect(() => parseImportCliArgs([])).toThrow(/入力 CSV/)
		expect(() => parseImportCliArgs(["a.csv", "b.csv"])).toThrow(ImportCliUsageError)
		expect(() => parseImportCliArgs(["posts.csv", "--probe", "--apply"])).toThrow(ImportCliUsageError)
		expect(() => parseImportCliArgs(["posts.csv", "--rollback", "r.json"])).toThrow(ImportCliUsageError)
		expect(() => parseImportCliArgs(["posts.csv", "--report"])).toThrow(ImportCliUsageError)
		expect(() => parseImportCliArgs(["--rollback"])).toThrow(ImportCliUsageError)
		expect(() => parseImportCliArgs(["posts.csv", "--report", "a.json", "--report", "b.json"])).toThrow(ImportCliUsageError)
	})
})

describe("defaultImportReportPath", () => {
	it("import-report-<日時>.json 形式になる（.gitignore 対象）", () => {
		expect(defaultImportReportPath(new Date(2026, 11, 27, 16, 30, 5))).toBe("import-report-20261227-163005.json")
	})
})

describe("runImportCli: dry-run", () => {
	it("認証情報なしで実行でき、件数・除外理由・未変換集計・推定色を表示し、書き込まない", async () => {
		const h = harness()
		const code = await runImportCli(["posts.csv"], h.deps)
		expect(code).toBe(0)
		const out = h.stdout.join("\n")
		expect(out).toContain("dry-run")
		expect(out).toContain("入力: 4 件")
		expect(out).toContain("対象: 2 件")
		expect(out).toContain("除外: 2 件")
		expect(out).toContain("検証エラー: 0 件")
		expect(out).toContain("ワイン名が空")
		expect(out).toContain("ワイン以外の飲料")
		expect(out).toContain("Alcohol")
		expect(out).toContain("果実味")
		expect(out).toContain("Romio Chianti")
		expect(out).toContain("red")
		expect(h.createStore).not.toHaveBeenCalled()
		expect(h.written.size).toBe(0)
	})

	it("検証エラーがあると表示して終了コード 1 になる", async () => {
		const h = harness()
		h.files.set("posts.csv", Buffer.from(csvOf([makePostsRow({"ワイン名(名称1)": "判定表に無いワイン", スタイル: "不明"})]), "utf8"))
		const code = await runImportCli(["posts.csv"], h.deps)
		expect(code).toBe(1)
		expect(h.stdout.join("\n")).toContain("検証エラー: 1 件")
		expect(h.stdout.join("\n")).toContain("判定表に無い")
	})

	it("ヘッダ不一致は書き込まずに終了コード 1 になる", async () => {
		const h = harness({env: CREDS})
		h.files.set("posts.csv", Buffer.from("a,b,c\n1,2,3\n", "utf8"))
		const code = await runImportCli(["posts.csv", "--apply"], h.deps)
		expect(code).toBe(1)
		expect(h.stderr.join("\n")).toContain("35 カラム")
		expect(h.createStore).not.toHaveBeenCalled()
	})

	it("入力ファイルが無ければ終了コード 1 になる", async () => {
		const h = harness()
		const code = await runImportCli(["missing.csv"], h.deps)
		expect(code).toBe(1)
		expect(h.stderr.join("\n")).toContain("missing.csv")
	})

	it("認証情報がある場合は既存 ID と照合しスキップ見込みを表示する（書き込みなし）", async () => {
		const h = harness({env: CREDS})
		const existingId = deriveWineId("2024/01/15 21:30", "テストワイン")
		h.stateful.data.get("overall")?.set(existingId, {id: existingId, data: "x", metadata: {}})
		const code = await runImportCli(["posts.csv"], h.deps)
		expect(code).toBe(0)
		expect(h.stdout.join("\n")).toContain("スキップ見込み: 1 件")
		expect(h.stateful.batchUpserts).toEqual([])
		expect(h.stateful.deletes).toEqual([])
	})

	it("認証情報が一部だけある場合はフィールド名のみ示して終了コード 1 になる（値は出さない）", async () => {
		const h = harness({env: {UPSTASH_VECTOR_REST_TOKEN: "secret-token-value"}})
		const code = await runImportCli(["posts.csv"], h.deps)
		expect(code).toBe(1)
		expect(h.stderr.join("\n")).toContain("UPSTASH_VECTOR_REST_URL")
		expect(h.stderr.join("\n")).not.toContain("secret-token-value")
		expect(h.stdout.join("\n")).not.toContain("secret-token-value")
	})

	it("--report 指定時のみ計画レポートを書き出し、入力 sha256 を記録する", async () => {
		const h = harness()
		const code = await runImportCli(["posts.csv", "--report", "plan.json"], h.deps)
		expect(code).toBe(0)
		const report = JSON.parse(h.written.get("plan.json") ?? "{}") as Record<string, unknown>
		expect(report["mode"]).toBe("dry-run")
		expect(report["inputSha256"]).toBe(createHash("sha256").update(sampleCsv()).digest("hex"))
		expect(report["counts"]).toMatchObject({input: 4, targets: 2, saved: 0, excluded: 2, errors: 0})
		expect(report["savedIds"]).toEqual([])
	})
})

describe("runImportCli: apply / probe", () => {
	it("apply は認証情報欠落時にフィールド名のみ示して終了コード 1 になる", async () => {
		const h = harness()
		const code = await runImportCli(["posts.csv", "--apply"], h.deps)
		expect(code).toBe(1)
		expect(h.stderr.join("\n")).toContain("UPSTASH_VECTOR_REST_URL")
		expect(h.stderr.join("\n")).toContain("UPSTASH_VECTOR_REST_TOKEN")
		expect(h.createStore).not.toHaveBeenCalled()
	})

	it("apply 成功時は件数内訳とレポートパスを表示し、レポートを書き出す", async () => {
		const dir = await tempDir()
		const reportPath = join(dir, "apply.json")
		const h = harness({env: CREDS})
		const code = await runImportCli(["posts.csv", "--apply", "--report", reportPath], h.deps)
		expect(code).toBe(0)
		expect(h.stdout.join("\n")).toContain("新規保存: 2 件")
		expect(h.stdout.join("\n")).toContain(reportPath)
		const report = JSON.parse(await readFile(reportPath, "utf8")) as ImportReport
		expect(report.mode).toBe("apply")
		expect(report.counts).toMatchObject({input: 4, targets: 2, saved: 2, skipped: 0, excluded: 2, errors: 0})
		expect(report.inputSha256).toBe(createHash("sha256").update(sampleCsv()).digest("hex"))
	})

	it("apply は --report 省略時に既定パスのレポートを書き出す", async () => {
		const dir = await tempDir()
		const h = harness({env: CREDS, cwd: dir})
		const code = await runImportCli(["posts.csv", "--apply"], h.deps)
		expect(code).toBe(0)
		const report = JSON.parse(await readFile(join(dir, "import-report-20261227-163005.json"), "utf8")) as ImportReport
		expect(report.mode).toBe("apply")
	})

	it("検証エラーがある計画は apply を拒否し、store に触れない", async () => {
		const h = harness({env: CREDS})
		h.files.set("posts.csv", Buffer.from(csvOf([makePostsRow({"ワイン名(名称1)": "判定表に無いワイン", スタイル: "不明"})]), "utf8"))
		const code = await runImportCli(["posts.csv", "--apply"], h.deps)
		expect(code).toBe(1)
		expect(h.stdout.join("\n") + h.stderr.join("\n")).toContain("検証エラー")
		expect(h.createStore).not.toHaveBeenCalled()
	})

	it("書き込み失敗時は終了コード 1 で、そこまでのレポートが書き出される", async () => {
		const dir = await tempDir()
		const reportPath = join(dir, "apply.json")
		const stateful = makeStatefulStore()
		const failing: VectorStore = {
			...stateful.store,
			upsertMany: () => Promise.reject(Object.assign(new Error("Request failed with status 403"), {status: 403})),
		}
		const h = harness({env: CREDS, store: failing})
		const code = await runImportCli(["posts.csv", "--apply", "--report", reportPath], h.deps)
		expect(code).toBe(1)
		expect(h.stderr.join("\n")).toContain("403")
		const report = JSON.parse(await readFile(reportPath, "utf8")) as ImportReport
		expect(report.failure).toContain("403")
	})

	it("probe 成功時は 1 件保存して終了コード 0 になる", async () => {
		const dir = await tempDir()
		const reportPath = join(dir, "probe.json")
		const h = harness({env: CREDS})
		const code = await runImportCli(["posts.csv", "--probe", "--report", reportPath], h.deps)
		expect(code).toBe(0)
		const report = JSON.parse(await readFile(reportPath, "utf8")) as ImportReport
		expect(report.mode).toBe("probe")
		expect(report.counts.saved).toBe(1)
		expect(h.stateful.data.get("overall")?.size).toBe(1)
	})

	it("probe 失敗（復元不一致）時は終了コード 1 で、その ID が消える", async () => {
		const dir = await tempDir()
		const reportPath = join(dir, "probe.json")
		const stateful = makeStatefulStore()
		const corrupting: VectorStore = {
			...stateful.store,
			fetch: (namespace, ids) => stateful.store.fetch(namespace, ids).then(records => records.map(r => ({...r, metadata: {...r.metadata, grapeVarieties: "corrupted"}}))),
		}
		const h = harness({env: CREDS, store: corrupting})
		const code = await runImportCli(["posts.csv", "--probe", "--report", reportPath], h.deps)
		expect(code).toBe(1)
		expect(stateful.data.get("overall")?.size).toBe(0)
		const report = JSON.parse(await readFile(reportPath, "utf8")) as ImportReport
		expect(report.failure).not.toBeNull()
	})
})

describe("runImportCli: rollback", () => {
	function sourceReport(savedIds: string[]): string {
		return JSON.stringify({
			mode: "apply",
			executedAt: "2026-12-27T00:00:00.000Z",
			inputSha256: "a".repeat(64),
			counts: {input: 4, targets: 2, saved: savedIds.length, skipped: 0, repaired: 0, excluded: 2, errors: 0},
			savedIds,
			skippedIds: [],
			repairedIds: [],
			excluded: [],
			errors: [],
			unconvertedSummary: {aromaTotal: 0, aromaByWord: {}, fruitinessTotal: 0},
			unconvertedByRecord: [],
			inferredColors: [],
			failure: null,
		})
	}

	it("vinica- 接頭辞の ID だけを削除し、接頭辞なしは警告して外す", async () => {
		const dir = await tempDir()
		const reportPath = join(dir, "rollback.json")
		const h = harness({env: CREDS})
		const targetId = "vinica-0123456789abcdef0123456789abcdef"
		const uuid = "123e4567-e89b-12d3-a456-426614174000"
		for (const ns of ["overall", "appearance", "aroma", "taste"] as const) {
			h.stateful.data.get(ns)?.set(targetId, {id: targetId, data: "x", metadata: {}})
			h.stateful.data.get(ns)?.set(uuid, {id: uuid, data: "x", metadata: {}})
		}
		h.files.set("apply.json", Buffer.from(sourceReport([targetId, uuid]), "utf8"))
		const code = await runImportCli(["--rollback", "apply.json", "--report", reportPath], h.deps)
		expect(code).toBe(0)
		expect(h.stdout.join("\n") + h.stderr.join("\n")).toContain(uuid)
		expect(h.stdout.join("\n")).toContain("削除対象: 1 件")
		for (const ns of ["overall", "appearance", "aroma", "taste"] as const) {
			expect(h.stateful.data.get(ns)?.has(targetId)).toBe(false)
			expect(h.stateful.data.get(ns)?.has(uuid)).toBe(true)
		}
		const report = JSON.parse(await readFile(reportPath, "utf8")) as ImportReport
		expect(report.mode).toBe("rollback")
		expect(report.inputSha256).toBe("a".repeat(64))
	})

	it("レポートの形が不正なら削除せず終了コード 1 になる", async () => {
		const h = harness({env: CREDS})
		h.files.set("bad.json", Buffer.from(JSON.stringify({mode: "apply", savedIds: "vinica-x"}), "utf8"))
		expect(await runImportCli(["--rollback", "bad.json"], h.deps)).toBe(1)
		h.files.set("bad.json", Buffer.from("not json", "utf8"))
		expect(await runImportCli(["--rollback", "bad.json"], h.deps)).toBe(1)
		h.files.set("bad.json", Buffer.from(JSON.stringify({...JSON.parse(sourceReport([])), mode: "dry-run"}), "utf8"))
		expect(await runImportCli(["--rollback", "bad.json"], h.deps)).toBe(1)
		expect(h.createStore).not.toHaveBeenCalled()
		expect(h.stateful.deletes).toEqual([])
	})

	it("認証情報欠落時はフィールド名のみ示して終了コード 1 になる", async () => {
		const h = harness()
		h.files.set("apply.json", Buffer.from(sourceReport(["vinica-0123456789abcdef0123456789abcdef"]), "utf8"))
		const code = await runImportCli(["--rollback", "apply.json"], h.deps)
		expect(code).toBe(1)
		expect(h.stderr.join("\n")).toContain("UPSTASH_VECTOR_REST_TOKEN")
		expect(h.stateful.deletes).toEqual([])
	})

	it("レポート出力先が取り消し元と同じ場合は上書きを避けて終了コード 1 になる", async () => {
		const h = harness({env: CREDS})
		h.files.set("apply.json", Buffer.from(sourceReport(["vinica-0123456789abcdef0123456789abcdef"]), "utf8"))
		const code = await runImportCli(["--rollback", "apply.json", "--report", "apply.json"], h.deps)
		expect(code).toBe(1)
		expect(h.stateful.deletes).toEqual([])
	})

	it("既定レポートパスが取り消し元と衝突する場合も終了コード 1 になる", async () => {
		const dir = await tempDir()
		const sourcePath = join(dir, "import-report-20261227-163005.json")
		const h = harness({env: CREDS, cwd: dir})
		h.files.set(sourcePath, Buffer.from(sourceReport(["vinica-0123456789abcdef0123456789abcdef"]), "utf8"))
		const code = await runImportCli(["--rollback", sourcePath], h.deps)
		expect(code).toBe(1)
		expect(h.stateful.deletes).toEqual([])
	})
})

describe("runImportCli: その他", () => {
	it("--help は使い方を表示して終了コード 0 になる", async () => {
		const h = harness()
		expect(await runImportCli(["--help"], h.deps)).toBe(0)
		expect(h.stdout.join("\n")).toContain("import:vinica")
	})

	it("未知オプションは使い方とともに終了コード 1 になる", async () => {
		const h = harness()
		expect(await runImportCli(["posts.csv", "--include-non-wine"], h.deps)).toBe(1)
		expect(h.stderr.join("\n")).toContain("未知のオプション")
	})
})
