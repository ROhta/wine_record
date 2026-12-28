import {mkdtemp, readFile, stat} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {describe, expect, it, vi} from "vite-plus/test"
import {createImportPlan, type ImportPlan} from "../../src/import/importPlan.js"
import {applyImport, ImportApplyError, ImportProbeError, ImportRollbackError, ImportValidationError, probeImport, rollbackImport} from "../../src/import/importRunner.js"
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
		scan: wrap(
			"scan",
			(ns: Namespace) => ns,
			(_ns: Namespace) => [],
			(ns: Namespace) => base.store.scan(ns),
		),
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

/** 品種を持つ合成行の上書き。 */
const VARIETY = {"品種1(名称1)": "Cabernet Sauvignon", "品種1(名称2)": "カベルネ・ソーヴィニヨン", "品種2(名称1)": "Merlot", "品種2(名称2)": "メルロー"} as const

function probe(store: VectorStore, plan: ImportPlan, extra: Partial<Parameters<typeof probeImport>[0]> = {}): Promise<ImportReport> {
	return probeImport({store, plan, inputSha256: INPUT_SHA256, now: () => NOW, sleep: () => Promise.resolve(), ...extra})
}

/** overall の grapeVarieties を JSON 文字列化して保存するラッパー（006 T028 が必要になる壊れ方の再現）。 */
function manglingStore(base: StatefulStore): VectorStore {
	return {
		...base.store,
		upsertMany: (ns, items) =>
			base.store.upsertMany(
				ns,
				items.map(item => (ns === "overall" ? {...item, metadata: {...item.metadata, grapeVarieties: JSON.stringify(item.metadata["grapeVarieties"])}} : item)),
			),
	}
}

describe("probe: 実機確認（FR-011 / research D5）", () => {
	it("品種を持つ先頭 1 件だけを保存し、fetch / scan 両経路で復元を確認して残す", async () => {
		const plan = planOf([
			{"ワイン名(名称1)": "品種なし", 投稿日時: "2024/01/15 21:30"},
			{"ワイン名(名称1)": "品種あり先頭", 投稿日時: "2024/01/16 21:30", ...VARIETY},
			{"ワイン名(名称1)": "品種あり次点", 投稿日時: "2024/01/17 21:30", ...VARIETY},
		])
		const state = makeStatefulStore()
		const reportPath = await tempReportPath()
		const {store, attempts} = failingStore(state, () => null)
		const report = await probe(store, plan, {reportPath})

		const probed = plan.targets[1]
		if (probed === undefined) throw new Error("target がありません")
		expect(report.mode).toBe("probe")
		expect(report.executedAt).toBe(NOW)
		expect(report.inputSha256).toBe(INPUT_SHA256)
		expect(report.failure).toBeNull()
		expect(report.counts).toEqual({input: 3, targets: 3, saved: 1, skipped: 0, repaired: 0, excluded: 0, errors: 0})
		expect(report.savedIds).toEqual([probed.wineId])
		expect(report.skippedIds).toEqual([])
		// 保存は probe 対象の 1 件だけ（overall + 表現のある観点）
		expect(state.data.get("overall")?.size).toBe(1)
		expect(state.data.get("overall")?.get(probed.wineId)).toEqual(buildOverallUpsert(probed.record))
		expect(state.data.get("aroma")?.has(probed.wineId)).toBe(true)
		expect(state.data.get("taste")?.has(probed.wineId)).toBe(true)
		// 復元確認は fetch と scan の両経路で行う
		expect(attempts.some(a => a.method === "fetch" && a.namespace === "overall")).toBe(true)
		expect(attempts.some(a => a.method === "scan" && a.namespace === "overall")).toBe(true)
		expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual(report)
	})

	it("成功した 1 件が残り、後続 apply でスキップされる（補完も不要）", async () => {
		const plan = planOf([
			{"ワイン名(名称1)": "品種あり", 投稿日時: "2024/01/15 21:30", ...VARIETY},
			{"ワイン名(名称1)": "別のワイン", 投稿日時: "2024/01/16 21:30"},
		])
		const state = makeStatefulStore()
		const probeReport = await probe(state.store, plan)
		const report = await apply(state.store, plan)
		expect(report.counts).toMatchObject({saved: 1, skipped: 1, repaired: 0})
		expect(report.skippedIds).toEqual(probeReport.savedIds)
		expect(state.data.get("overall")?.size).toBe(2)
	})

	it("復元が一致しない場合はその ID を 4 namespace 全てから削除し、失敗として報告する", async () => {
		const plan = planOf([{"ワイン名(名称1)": "品種あり", 投稿日時: "2024/01/15 21:30", ...VARIETY}])
		const state = makeStatefulStore()
		const reportPath = await tempReportPath()
		const error = await probe(manglingStore(state), plan, {reportPath}).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportProbeError)
		const report = (error as ImportProbeError).report
		expect(report.mode).toBe("probe")
		expect(report.failure).toContain("grapeVarieties")
		expect(report.counts.saved).toBe(0)
		expect(report.savedIds).toEqual([])
		for (const namespace of ["overall", "appearance", "aroma", "taste"] as const) {
			expect(state.data.get(namespace)?.size).toBe(0)
		}
		expect(state.deletes.map(d => d.namespace)).toEqual(["overall", "appearance", "aroma", "taste"])
		expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual(report)
	})

	it("scan 経路だけ復元が一致しない場合も失敗として削除する", async () => {
		const plan = planOf([{"ワイン名(名称1)": "品種あり", 投稿日時: "2024/01/15 21:30", ...VARIETY}])
		const state = makeStatefulStore()
		const store: VectorStore = {
			...state.store,
			scan: async ns => (await state.store.scan(ns)).map(r => ({...r, metadata: {...r.metadata, grapeVarieties: "壊れた値"}})),
		}
		const error = await probe(store, plan).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportProbeError)
		expect((error as ImportProbeError).report.failure).toContain("scan")
		expect(state.data.get("overall")?.size).toBe(0)
	})

	it("結果整合性の遅延では復元確認をリトライして成功する", async () => {
		const plan = planOf([{"ワイン名(名称1)": "品種あり", 投稿日時: "2024/01/15 21:30", ...VARIETY}])
		const state = makeStatefulStore()
		let fetchCalls = 0
		let scanCalls = 0
		const store: VectorStore = {
			...state.store,
			fetch: async (ns, ids) => {
				fetchCalls += 1
				// 1 回目は既存判定（保存前）、2・3 回目は復元確認だがまだ見えない
				if (fetchCalls === 2 || fetchCalls === 3) return []
				return state.store.fetch(ns, ids)
			},
			scan: async ns => {
				scanCalls += 1
				if (scanCalls === 1) return []
				return state.store.scan(ns)
			},
		}
		const sleep = vi.fn((_ms: number) => Promise.resolve())
		const report = await probe(store, plan, {sleep, verifyDelayMs: 250})
		expect(report.counts.saved).toBe(1)
		// fetch 遅延 2 回 + scan 遅延 1 回で、試行の合間に 3 回待つ
		expect(sleep.mock.calls.map(c => c[0])).toEqual([250, 250, 250])
		expect(state.data.get("overall")?.size).toBe(1)
	})

	it("保存途中の恒常的失敗でも保存済み分を全 namespace から削除して停止する", async () => {
		const plan = planOf([{"ワイン名(名称1)": "品種あり", 投稿日時: "2024/01/15 21:30", ...VARIETY}])
		const state = makeStatefulStore()
		const {store} = failingStore(state, call => (call.method === "upsertMany" && call.namespace === "aroma" ? httpError(401) : null))
		const error = await probe(store, plan).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportProbeError)
		expect((error as ImportProbeError).report.failure).toContain("401")
		expect(state.data.get("overall")?.size).toBe(0)
		expect(state.data.get("taste")?.size).toBe(0)
	})

	it("既に存在する記録は書き換えずに復元確認だけ行い、スキップとして報告する", async () => {
		const plan = planOf([{"ワイン名(名称1)": "品種あり", 投稿日時: "2024/01/15 21:30", ...VARIETY}])
		const state = makeStatefulStore()
		const existingId = seedExisting(state, plan, 0, ["aroma", "taste"])
		const report = await probe(state.store, plan)
		expect(report.counts).toMatchObject({saved: 0, skipped: 1})
		expect(report.savedIds).toEqual([])
		expect(report.skippedIds).toEqual([existingId])
		expect(state.batchUpserts).toEqual([])
		expect(state.data.get("overall")?.get(existingId)?.metadata["name"]).toBe("既存の名前")
	})

	it("既存記録の復元が一致しない場合は失敗として報告するが、既存記録は削除しない（FR-008）", async () => {
		const plan = planOf([{"ワイン名(名称1)": "品種あり", 投稿日時: "2024/01/15 21:30", ...VARIETY}])
		const state = makeStatefulStore()
		const existingId = seedExisting(state, plan, 0, ["aroma", "taste"])
		const seeded = state.data.get("overall")?.get(existingId)
		if (seeded === undefined) throw new Error("seed がありません")
		state.data.get("overall")?.set(existingId, {...seeded, metadata: {...seeded.metadata, grapeVarieties: JSON.stringify(seeded.metadata["grapeVarieties"])}})
		const error = await probe(state.store, plan).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportProbeError)
		expect(state.data.get("overall")?.has(existingId)).toBe(true)
		expect(state.deletes).toEqual([])
	})

	it("品種を持つ対象行が無い計画では書き込まずに失敗する", async () => {
		const plan = planOf([{}])
		const state = makeStatefulStore()
		const error = await probe(state.store, plan).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportProbeError)
		expect((error as ImportProbeError).report.failure).toContain("品種")
		expect(state.batchUpserts).toEqual([])
		expect(state.data.get("overall")?.size).toBe(0)
	})

	it("検証エラーがある計画は拒否し、store に触れない", async () => {
		const plan = planOf([{"ワイン名(名称1)": "判定表に無いワイン", スタイル: "不明", 投稿日時: "2024/01/16 21:30", ...VARIETY}])
		expect(plan.errors).toHaveLength(1)
		const state = makeStatefulStore()
		const {store, attempts} = failingStore(state, () => null)
		const error = await probe(store, plan).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportValidationError)
		expect(attempts).toEqual([])
	})
})

/** rollback の入力になる apply レポート（最小形）。 */
function sourceReport(savedIds: string[]): ImportReport {
	return {
		mode: "apply",
		executedAt: NOW,
		inputSha256: INPUT_SHA256,
		counts: {input: savedIds.length, targets: savedIds.length, saved: savedIds.length, skipped: 0, repaired: 0, excluded: 0, errors: 0},
		savedIds,
		skippedIds: [],
		repairedIds: [],
		excluded: [],
		errors: [],
		unconvertedSummary: {aromaTotal: 0, aromaByWord: {}, fruitinessTotal: 0},
		unconvertedByRecord: [],
		inferredColors: [],
		failure: null,
	}
}

function seedAllNamespaces(state: StatefulStore, ids: string[]): void {
	for (const namespace of ["overall", "appearance", "aroma", "taste"] as const) {
		for (const id of ids) state.data.get(namespace)?.set(id, {id, data: "d", metadata: {wineId: id}})
	}
}

function rollback(store: VectorStore, report: ImportReport, extra: Partial<Parameters<typeof rollbackImport>[0]> = {}): Promise<ImportReport> {
	return rollbackImport({store, sourceReport: report, now: () => NOW, sleep: () => Promise.resolve(), ...extra})
}

describe("rollback: インポート分の取り消し（US4 / FR-008）", () => {
	it("vinica- 接頭辞の ID だけを 4 namespace 全てから削除し、UUID の記録に触れない", async () => {
		const state = makeStatefulStore()
		const uuid = "550e8400-e29b-41d4-a716-446655440000"
		seedAllNamespaces(state, ["vinica-aaa", "vinica-bbb", uuid])
		const warnings: string[] = []
		const reportPath = await tempReportPath()
		const report = await rollback(state.store, sourceReport(["vinica-aaa", uuid, "vinica-bbb"]), {reportPath, onWarning: id => warnings.push(id)})

		expect(report.mode).toBe("rollback")
		expect(report.executedAt).toBe(NOW)
		expect(report.inputSha256).toBe(INPUT_SHA256)
		expect(report.failure).toBeNull()
		expect(report.counts).toEqual({input: 3, targets: 2, saved: 0, skipped: 1, repaired: 0, excluded: 0, errors: 0})
		expect(report.savedIds).toEqual(["vinica-aaa", "vinica-bbb"])
		expect(report.skippedIds).toEqual([uuid])
		expect(warnings).toEqual([uuid])
		for (const namespace of ["overall", "appearance", "aroma", "taste"] as const) {
			expect([...(state.data.get(namespace)?.keys() ?? [])]).toEqual([uuid])
		}
		expect(state.deletes.map(d => d.namespace)).toEqual(["overall", "appearance", "aroma", "taste"])
		expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual(report)
	})

	it("削除前に件数が提示され、レポートが書き出されてから削除される", async () => {
		const state = makeStatefulStore()
		seedAllNamespaces(state, ["vinica-aaa"])
		const reportPath = await tempReportPath()
		const events: string[] = []
		const report = await rollback(state.store, sourceReport(["vinica-aaa"]), {
			reportPath,
			onBeforeDelete: async ({targetIds, rejectedIds}) => {
				events.push(`before:${targetIds.length}:${rejectedIds.length}`)
				// 提示時点ではまだ削除されておらず、レポートは書き出し済み
				expect(state.data.get("overall")?.has("vinica-aaa")).toBe(true)
				const written = JSON.parse(await readFile(reportPath, "utf8")) as ImportReport
				expect(written.mode).toBe("rollback")
				expect(written.savedIds).toEqual(["vinica-aaa"])
			},
		})
		expect(events).toEqual(["before:1:0"])
		expect(report.counts.targets).toBe(1)
		expect(state.data.get("overall")?.size).toBe(0)
	})

	it("namespace ごとに 100 件単位でバッチ削除する", async () => {
		const state = makeStatefulStore()
		const ids = Array.from({length: 205}, (_, i) => `vinica-${String(i).padStart(3, "0")}`)
		seedAllNamespaces(state, ids)
		await rollback(state.store, sourceReport(ids))
		for (const namespace of ["overall", "appearance", "aroma", "taste"] as const) {
			expect(state.deletes.filter(d => d.namespace === namespace).map(d => d.ids.length)).toEqual([100, 100, 5])
			expect(state.data.get(namespace)?.size).toBe(0)
		}
	})

	it("重複した savedIds は 1 回だけ削除対象になる", async () => {
		const state = makeStatefulStore()
		seedAllNamespaces(state, ["vinica-aaa"])
		const report = await rollback(state.store, sourceReport(["vinica-aaa", "vinica-aaa"]))
		expect(report.counts).toMatchObject({input: 2, targets: 1})
		expect(report.savedIds).toEqual(["vinica-aaa"])
		expect(state.deletes.filter(d => d.namespace === "overall")).toHaveLength(1)
	})

	it("途中失敗で停止してレポートに失敗を残し、再実行で残りが消える", async () => {
		const state = makeStatefulStore()
		seedAllNamespaces(state, ["vinica-aaa"])
		const reportPath = await tempReportPath()
		const {store} = failingStore(state, call => (call.method === "deleteMany" && call.namespace === "aroma" ? httpError(401) : null))
		const error = await rollback(store, sourceReport(["vinica-aaa"]), {reportPath}).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ImportRollbackError)
		const report = (error as ImportRollbackError).report
		expect(report.failure).toContain("401")
		expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual(report)
		// overall・appearance は削除済み、aroma・taste が残る
		expect(state.data.get("overall")?.size).toBe(0)
		expect(state.data.get("aroma")?.size).toBe(1)

		const retry = await rollback(state.store, sourceReport(["vinica-aaa"]))
		expect(retry.failure).toBeNull()
		for (const namespace of ["overall", "appearance", "aroma", "taste"] as const) {
			expect(state.data.get(namespace)?.size).toBe(0)
		}
	})

	it("429 はバックオフ付きでリトライする", async () => {
		const state = makeStatefulStore()
		seedAllNamespaces(state, ["vinica-aaa"])
		let failures = 0
		const {store} = failingStore(state, call => {
			if (call.method === "deleteMany" && call.namespace === "overall" && failures < 2) {
				failures += 1
				return httpError(429)
			}
			return null
		})
		const sleep = vi.fn((_ms: number) => Promise.resolve())
		const report = await rollback(store, sourceReport(["vinica-aaa"]), {sleep, baseDelayMs: 100})
		expect(report.failure).toBeNull()
		expect(sleep.mock.calls.map(c => c[0])).toEqual([100, 200])
		expect(state.data.get("overall")?.size).toBe(0)
	})

	it("対象が無い場合（空・全て接頭辞なし）は削除せず、警告だけ出す", async () => {
		const state = makeStatefulStore()
		const uuid = "550e8400-e29b-41d4-a716-446655440000"
		seedAllNamespaces(state, [uuid])
		const warnings: string[] = []
		const report = await rollback(state.store, sourceReport([uuid]), {onWarning: id => warnings.push(id)})
		expect(report.counts).toMatchObject({input: 1, targets: 0, skipped: 1})
		expect(warnings).toEqual([uuid])
		expect(state.deletes).toEqual([])
		expect(state.data.get("overall")?.has(uuid)).toBe(true)

		const empty = await rollback(state.store, sourceReport([]))
		expect(empty.counts).toMatchObject({input: 0, targets: 0, skipped: 0})
		expect(state.deletes).toEqual([])
	})
})

describe("now をメソッドとして渡した場合の this（CodeRabbit 指摘）", () => {
	it("apply / probe / rollback の全経路で options を this として now が呼ばれる", async () => {
		const plan = planOf([{"ワイン名(名称1)": "品種あり", 投稿日時: "2024/01/16 21:30", ...VARIETY}])

		const applyOptions = {
			store: makeStatefulStore().store,
			plan,
			inputSha256: INPUT_SHA256,
			timestamp: NOW,
			now() {
				return this.timestamp
			},
			sleep: () => Promise.resolve(),
		}
		expect((await applyImport(applyOptions)).executedAt).toBe(NOW)

		const probeOptions = {
			store: makeStatefulStore().store,
			plan,
			inputSha256: INPUT_SHA256,
			timestamp: NOW,
			now() {
				return this.timestamp
			},
			sleep: () => Promise.resolve(),
		}
		expect((await probeImport(probeOptions)).executedAt).toBe(NOW)

		const rollbackOptions = {
			store: makeStatefulStore().store,
			sourceReport: sourceReport([]),
			timestamp: NOW,
			now() {
				return this.timestamp
			},
			sleep: () => Promise.resolve(),
		}
		expect((await rollbackImport(rollbackOptions)).executedAt).toBe(NOW)
	})
})
