import {mkdtemp, readFile, stat} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {describe, expect, it, vi} from "vite-plus/test"
import {createImportPlan, type ImportPlan} from "../../src/import/importPlan.js"
import {applyImport, ImportApplyError, ImportValidationError} from "../../src/import/importRunner.js"
import type {ImportReport} from "../../src/import/report.js"
import {buildAspectUpserts, buildOverallUpsert} from "../../src/storage/recordMapping.js"
import type {Namespace, UpsertItem, VectorStore} from "../../src/storage/vectorStore.js"
import {makePostsRow} from "../fixtures/postsRow.js"
import {makeStatefulStore, type StatefulStore} from "../fixtures/vectorStore.js"

const INPUT_SHA256 = "a".repeat(64)
const NOW = "2026-12-27T00:00:00.000Z"

/** 香り・味わいの観点表現を持つ合成行。名前と投稿日時で ID を変える。 */
function planOf(rows: Parameters<typeof makePostsRow>[0][]): ImportPlan {
	return createImportPlan(rows.map(overrides => makePostsRow({香り: "Blackberry", ボリューム: "軽い", ...overrides})))
}

function apply(store: VectorStore, plan: ImportPlan, extra: Partial<Parameters<typeof applyImport>[0]> = {}): Promise<ImportReport> {
	return applyImport({store, plan, inputSha256: INPUT_SHA256, now: () => NOW, sleep: () => Promise.resolve(), ...extra})
}

async function tempReportPath(): Promise<string> {
	return join(await mkdtemp(join(tmpdir(), "wine-import-")), "report.json")
}

/** 指定した呼び出しでエラーを投げるラッパー。shouldFail が真の間だけ失敗させる。 */
function failingStore(base: StatefulStore, shouldFail: (call: {method: string; namespace: Namespace; ids: string[]}) => Error | null): {store: VectorStore; attempts: {method: string; namespace: Namespace; ids: string[]}[]} {
	const attempts: {method: string; namespace: Namespace; ids: string[]}[] = []
	const wrap =
		<A extends unknown[], R>(method: string, namespaceOf: (...args: A) => Namespace, idsOf: (...args: A) => string[], fn: (...args: A) => Promise<R>) =>
		async (...args: A): Promise<R> => {
			const call = {method, namespace: namespaceOf(...args), ids: idsOf(...args)}
			attempts.push(call)
			const error = shouldFail(call)
			if (error !== null) throw error
			return fn(...args)
		}
	const store: VectorStore = {
		upsert: wrap(
			"upsert",
			ns => ns,
			(_ns, item) => [item.id],
			(ns: Namespace, item: UpsertItem) => base.store.upsert(ns, item),
		),
		upsertMany: wrap(
			"upsertMany",
			ns => ns,
			(_ns, items) => items.map(i => i.id),
			(ns: Namespace, items: readonly UpsertItem[]) => base.store.upsertMany(ns, items),
		),
		deleteMany: wrap(
			"deleteMany",
			ns => ns,
			(_ns, ids) => [...ids],
			(ns: Namespace, ids: readonly string[]) => base.store.deleteMany(ns, ids),
		),
		fetch: wrap(
			"fetch",
			ns => ns,
			(_ns, ids) => [...ids],
			(ns: Namespace, ids: readonly string[]) => base.store.fetch(ns, ids),
		),
		query: (ns, opts) => base.store.query(ns, opts),
		scan: ns => base.store.scan(ns),
	}
	return {store, attempts}
}

function httpError(status: number): Error {
	return Object.assign(new Error(`Request failed with status ${status}`), {status})
}

/** 既存記録として overall（と指定観点）をセンチネル内容で置く。 */
function seedExisting(state: StatefulStore, plan: ImportPlan, index: number, aspects: Namespace[]): string {
	const target = plan.targets[index]
	if (target === undefined) throw new Error("target がありません")
	const overall = buildOverallUpsert(target.record)
	state.data.get("overall")?.set(target.wineId, {...overall, data: "既存 overall", metadata: {...overall.metadata, name: "既存の名前"}})
	for (const {namespace, item} of buildAspectUpserts(target.record)) {
		if (aspects.includes(namespace)) state.data.get(namespace)?.set(target.wineId, {...item, data: `既存 ${namespace}`})
	}
	return target.wineId
}

describe("apply: 新規保存（overall → 観点別、現行保存形）", () => {
	it("overall を先に、観点別を後に保存し、表現が空の観点はスキップする", async () => {
		const plan = planOf([{}, {"ワイン名(名称1)": "香りなし", 投稿日時: "2024/01/16 21:30", 香り: "", ボリューム: ""}])
		const state = makeStatefulStore()
		const report = await apply(state.store, plan)

		expect(report.counts).toEqual({input: 2, targets: 2, saved: 2, skipped: 0, repaired: 0, excluded: 0, errors: 0})
		expect(report.savedIds).toEqual(plan.targets.map(t => t.wineId))
		// overall のバッチが観点別より先
		expect(state.batchUpserts.map(b => b.namespace)).toEqual(["overall", "aroma", "taste"])
		// 保存形は既存 recordMapping そのまま（インポート由来のメタデータキーを追加しない）
		const first = plan.targets[0]
		if (first === undefined) throw new Error("target がありません")
		expect(state.data.get("overall")?.get(first.wineId)).toEqual(buildOverallUpsert(first.record))
		expect(Object.keys(state.data.get("overall")?.get(first.wineId)?.metadata ?? {}).sort()).toEqual(Object.keys(buildOverallUpsert(first.record).metadata).sort())
		for (const {namespace, item} of buildAspectUpserts(first.record)) {
			expect(state.data.get(namespace)?.get(first.wineId)).toEqual(item)
		}
		// 香り・味わいが空の 2 件目は観点別に保存されない。外観は posts に対応が無く常に対象外
		const second = plan.targets[1]
		expect(state.data.get("aroma")?.has(second?.wineId ?? "")).toBe(false)
		expect(state.data.get("taste")?.has(second?.wineId ?? "")).toBe(false)
		expect(state.data.get("appearance")?.size).toBe(0)
	})

	it("namespace ごとに 100 件単位でバッチ分割する", async () => {
		const rows = Array.from({length: 205}, (_, i) => ({"ワイン名(名称1)": `ワイン${i}`, 投稿日時: `2024/01/15 21:${String(i % 60).padStart(2, "0")}`})).map((r, i) => (i < 60 ? r : {...r, 投稿日時: `2024/01/${String(15 + Math.floor(i / 60)).padStart(2, "0")} 21:${String(i % 60).padStart(2, "0")}`}))
		const plan = planOf(rows)
		expect(plan.targets).toHaveLength(205)
		const state = makeStatefulStore()
		await apply(state.store, plan)
		for (const namespace of ["overall", "aroma", "taste"] as const) {
			expect(state.batchUpserts.filter(b => b.namespace === namespace).map(b => b.items.length)).toEqual([100, 100, 5])
		}
	})
})

describe("apply: 既存記録の保護と観点補完（FR-008 / research D2）", () => {
	it("既存 ID はスキップされ上書きされない", async () => {
		const plan = planOf([{}, {"ワイン名(名称1)": "新規ワイン", 投稿日時: "2024/01/16 21:30"}])
		const state = makeStatefulStore()
		const existingId = seedExisting(state, plan, 0, ["aroma", "taste"])
		const report = await apply(state.store, plan)

		expect(report.counts).toMatchObject({saved: 1, skipped: 1, repaired: 0})
		expect(report.skippedIds).toEqual([existingId])
		expect(report.savedIds).toEqual([plan.targets[1]?.wineId])
		expect(state.data.get("overall")?.get(existingId)?.metadata["name"]).toBe("既存の名前")
		expect(state.data.get("aroma")?.get(existingId)?.data).toBe("既存 aroma")
		expect(state.batchUpserts.flatMap(b => b.items.map(i => i.id))).not.toContain(existingId)
	})

	it("overall のみ存在し観点が欠ける記録は欠けた観点だけ補完される", async () => {
		const plan = planOf([{}])
		const state = makeStatefulStore()
		// aroma だけ既存、taste が欠けている状態
		const existingId = seedExisting(state, plan, 0, ["aroma"])
		const report = await apply(state.store, plan)

		expect(report.counts).toMatchObject({saved: 0, skipped: 1, repaired: 1})
		expect(report.repairedIds).toEqual([existingId])
		expect(state.batchUpserts.map(b => b.namespace)).toEqual(["taste"])
		expect(state.data.get("overall")?.get(existingId)?.metadata["name"]).toBe("既存の名前")
		expect(state.data.get("aroma")?.get(existingId)?.data).toBe("既存 aroma")
		const taste = buildAspectUpserts(plan.targets[0]?.record ?? ({} as never)).find(a => a.namespace === "taste")
		expect(state.data.get("taste")?.get(existingId)).toEqual(taste?.item)
	})

	it("同じ入力の再実行で新規保存 0 件・スキップ = 対象件数になる（SC-003）", async () => {
		const plan = planOf([{}, {"ワイン名(名称1)": "別のワイン", 投稿日時: "2024/01/16 21:30"}])
		const state = makeStatefulStore()
		await apply(state.store, plan)
		const batchesAfterFirst = state.batchUpserts.length
		const report = await apply(state.store, plan)
		expect(report.counts).toMatchObject({saved: 0, skipped: 2, repaired: 0})
		expect(report.savedIds).toEqual([])
		expect(state.batchUpserts).toHaveLength(batchesAfterFirst)
		expect(state.data.get("overall")?.size).toBe(2)
	})
})

describe("apply: 途中失敗と再開（SC-003）", () => {
	it("overall の途中失敗で即時停止しレポートを書き出し、再実行で不足分だけ入る", async () => {
		const plan = planOf([{}, {"ワイン名(名称1)": "二つ目", 投稿日時: "2024/01/16 21:30"}, {"ワイン名(名称1)": "三つ目", 投稿日時: "2024/01/17 21:30"}])
		const state = makeStatefulStore()
		const reportPath = await tempReportPath()
		let overallBatches = 0
		const {store} = failingStore(state, call => {
			if (call.method === "upsertMany" && call.namespace === "overall") {
				overallBatches += 1
				if (overallBatches === 2) return httpError(401)
			}
			return null
		})
		const error = await apply(store, plan, {batchSize: 2, reportPath}).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportApplyError)
		const failureReport = (error as ImportApplyError).report
		expect(failureReport.counts).toMatchObject({targets: 3, saved: 2, skipped: 0})
		expect(failureReport.savedIds).toEqual(plan.targets.slice(0, 2).map(t => t.wineId))
		expect(failureReport.failure).toContain("401")
		// そこまでのレポートがファイルに書き出されている
		expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual(failureReport)
		// 失敗したバッチ以降（観点別）は送られていない
		expect(state.batchUpserts.map(b => b.namespace)).toEqual(["overall"])

		const report = await apply(state.store, plan, {batchSize: 2})
		expect(report.counts).toMatchObject({saved: 1, skipped: 2, repaired: 2})
		expect(state.data.get("overall")?.size).toBe(3)
		expect(state.data.get("aroma")?.size).toBe(3)
		expect(state.data.get("taste")?.size).toBe(3)
	})

	it("観点別の失敗でも overall 保存分は savedIds に残り、再実行で補完される", async () => {
		const plan = planOf([{}])
		const state = makeStatefulStore()
		const {store} = failingStore(state, call => (call.method === "upsertMany" && call.namespace === "aroma" ? httpError(403) : null))
		const error = await apply(store, plan).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportApplyError)
		expect((error as ImportApplyError).report.savedIds).toEqual([plan.targets[0]?.wineId])

		const report = await apply(state.store, plan)
		expect(report.counts).toMatchObject({saved: 0, skipped: 1, repaired: 1})
		expect(state.data.get("aroma")?.size).toBe(1)
		expect(state.data.get("taste")?.size).toBe(1)
	})
})

describe("apply: リトライ（429 / 5xx の指数バックオフ、恒常的失敗は即時停止）", () => {
	it("429 が続いてもバックオフ付きでリトライして成功する", async () => {
		const plan = planOf([{}])
		const state = makeStatefulStore()
		let failures = 0
		const {store, attempts} = failingStore(state, call => {
			if (call.method === "upsertMany" && call.namespace === "overall" && failures < 2) {
				failures += 1
				return httpError(429)
			}
			return null
		})
		const sleep = vi.fn((_ms: number) => Promise.resolve())
		const report = await apply(store, plan, {sleep, baseDelayMs: 100})
		expect(report.counts.saved).toBe(1)
		expect(attempts.filter(a => a.method === "upsertMany" && a.namespace === "overall")).toHaveLength(3)
		expect(sleep.mock.calls.map(c => c[0])).toEqual([100, 200])
	})

	it("5xx（fetch 含む）もリトライする", async () => {
		const plan = planOf([{}])
		const state = makeStatefulStore()
		let failures = 0
		const {store} = failingStore(state, call => {
			if (call.method === "fetch" && failures < 1) {
				failures += 1
				return httpError(503)
			}
			return null
		})
		const report = await apply(store, plan)
		expect(report.counts.saved).toBe(1)
	})

	it("恒常的失敗（401）はリトライせず即時停止し、レポートを書き出す", async () => {
		const plan = planOf([{}])
		const state = makeStatefulStore()
		const reportPath = await tempReportPath()
		const {store, attempts} = failingStore(state, call => (call.method === "upsertMany" ? httpError(401) : null))
		const error = await apply(store, plan, {reportPath}).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportApplyError)
		expect(attempts.filter(a => a.method === "upsertMany")).toHaveLength(1)
		expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual((error as ImportApplyError).report)
	})

	it("429 がリトライ上限を超えたら停止してレポートを書き出す", async () => {
		const plan = planOf([{}])
		const state = makeStatefulStore()
		const {store, attempts} = failingStore(state, call => (call.method === "upsertMany" && call.namespace === "overall" ? httpError(429) : null))
		const sleep = vi.fn((_ms: number) => Promise.resolve())
		const error = await apply(store, plan, {sleep, baseDelayMs: 100, maxRetries: 2}).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportApplyError)
		expect(attempts.filter(a => a.method === "upsertMany" && a.namespace === "overall")).toHaveLength(3)
		expect(sleep.mock.calls.map(c => c[0])).toEqual([100, 200])
		expect((error as ImportApplyError).report.counts.saved).toBe(0)
	})
})

describe("apply: 検証エラーありの計画の拒否", () => {
	it("検証エラーが 1 件でもあれば書き込まず、fetch もしない", async () => {
		const plan = planOf([{}, {"ワイン名(名称1)": "判定表に無いワイン", スタイル: "不明", 投稿日時: "2024/01/16 21:30"}])
		expect(plan.errors).toHaveLength(1)
		const state = makeStatefulStore()
		const reportPath = await tempReportPath()
		const {store, attempts} = failingStore(state, () => null)
		const error = await apply(store, plan, {reportPath}).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportValidationError)
		expect(attempts).toEqual([])
		expect(state.data.get("overall")?.size).toBe(0)
		await expect(stat(reportPath)).rejects.toThrow()
	})
})

describe("apply: レポート（data-model.md ImportReport）", () => {
	it("内訳・保存 ID 一覧・除外・未変換・推定色が正しく、JSON に書き出される", async () => {
		const plan = planOf([
			{香り: "Blackberry, Alcohol", 果実味: "普通"},
			{"ワイン名(名称1)": "既存ワイン", 投稿日時: "2024/01/16 21:30"},
			{"ワイン名(名称1)": "補完ワイン", 投稿日時: "2024/01/17 21:30"},
			{"ワイン名(名称1)": "Romio Chianti", スタイル: "不明", 投稿日時: "2024/01/18 21:30"},
			{"ワイン名(名称1)": "", スタイル: "不明", 投稿日時: "2024/01/19 21:30"},
			{"ワイン名(名称1)": "ワイン以外の飲料", スタイル: "不明", 投稿日時: "2024/01/20 21:30"},
		])
		const state = makeStatefulStore()
		const skippedId = seedExisting(state, plan, 1, ["aroma", "taste"])
		const repairedId = seedExisting(state, plan, 2, [])
		const reportPath = await tempReportPath()
		const report = await apply(state.store, plan, {reportPath})

		expect(report.mode).toBe("apply")
		expect(report.executedAt).toBe(NOW)
		expect(report.inputSha256).toBe(INPUT_SHA256)
		expect(report.failure).toBeNull()
		expect(report.counts).toEqual({input: 6, targets: 4, saved: 2, skipped: 2, repaired: 1, excluded: 2, errors: 0})
		expect(report.savedIds).toEqual([plan.targets[0]?.wineId, plan.targets[3]?.wineId])
		expect(report.skippedIds).toEqual([skippedId, repairedId])
		expect(report.repairedIds).toEqual([repairedId])
		expect(report.excluded.map(e => e.reason)).toEqual(["ワイン名が空", "ワイン以外の飲料"])
		expect(report.errors).toEqual([])
		expect(report.unconvertedSummary).toEqual(plan.unconvertedSummary)
		expect(report.unconvertedByRecord).toEqual([
			{
				rowNumber: 2,
				wineId: plan.targets[0]?.wineId,
				name: "テストワイン",
				unconverted: expect.arrayContaining([
					{field: "aromaDescriptors", value: "Alcohol", reason: "no-mapping"},
					{field: "tasteStages.fruitiness", value: "普通", reason: "no-mapping"},
				]),
			},
		])
		expect(report.inferredColors).toEqual([{rowNumber: 5, name: "Romio Chianti", color: "red"}])
		expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual(report)
		// 認証情報らしきキーを含めない（FR-010）
		expect(JSON.stringify(report)).not.toMatch(/token|UPSTASH/i)
	})
})

describe("apply: 保存成功後のレポート書き出し失敗", () => {
	it("書き出しに失敗しても保存結果を ImportApplyError.report に保持する", async () => {
		const plan = planOf([{}])
		const state = makeStatefulStore()
		const reportPath = join(tmpdir(), `wine-record-import-missing-${Date.now()}`, "report.json")
		const error = await apply(state.store, plan, {reportPath}).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportApplyError)
		const report = (error as ImportApplyError).report
		expect(report.counts.saved).toBe(1)
		expect(report.savedIds).toEqual([plan.targets[0]?.wineId])
		expect(report.failure).toContain("レポート")
		expect((error as ImportApplyError).cause).toBeInstanceOf(Error)
		// 保存自体は完了している（再実行では skipped になるため、今回分の ID が要る）
		expect(state.data.get("overall")?.size).toBe(1)
	})
})

describe("VectorStore バッチ拡張（フェイクのセマンティクス）", () => {
	it("upsertMany / deleteMany が namespace ごとに効き、空配列は no-op", async () => {
		const state = makeStatefulStore()
		const item: UpsertItem = {id: "vinica-x", data: "d", metadata: {wineId: "vinica-x"}}
		await state.store.upsertMany("overall", [])
		expect(state.batchUpserts).toEqual([])
		await state.store.upsertMany("overall", [item])
		await state.store.upsertMany("aroma", [item])
		expect(await state.store.fetch("overall", ["vinica-x", "vinica-none"])).toEqual([{id: "vinica-x", metadata: {wineId: "vinica-x"}}])
		expect(await state.store.deleteMany("overall", [])).toBe(0)
		expect(await state.store.deleteMany("overall", ["vinica-x", "vinica-none"])).toBe(1)
		expect(state.data.get("overall")?.size).toBe(0)
		expect(state.data.get("aroma")?.size).toBe(1)
	})
})
