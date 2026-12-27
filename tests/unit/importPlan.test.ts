import {describe, it, expect, vi} from "vite-plus/test"
import {createHash} from "node:crypto"
import {createImportPlan, deriveWineId, parseRecordedAt} from "../../src/import/importPlan.js"
import {makePostsRow} from "../fixtures/postsRow.js"

// 計画生成が保存境界（VectorStore 生成）に触れたら検出できるよう、実際の保存境界をモックする。
// importPlan が将来 createVectorStore を import して呼ぶ回帰が入れば、ここで記録される
const {createVectorStoreMock} = vi.hoisted(() => ({createVectorStoreMock: vi.fn()}))
vi.mock("../../src/storage/vectorStore.js", () => ({createVectorStore: createVectorStoreMock}))

describe("ID 導出（vinica- + sha256(投稿日時 + ワイン名) 先頭 32 hex）", () => {
	it("同じ行から常に同じ ID が導かれ、形式は vinica- + 32 hex", () => {
		const id = deriveWineId("2024/01/15 21:30", "テストワイン")
		expect(id).toBe(deriveWineId("2024/01/15 21:30", "テストワイン"))
		expect(id).toMatch(/^vinica-[0-9a-f]{32}$/)
		// 導出規則そのものを独立に再計算して突合する（data-model.md）
		const expected = `vinica-${createHash("sha256").update("2024/01/15 21:30\nテストワイン").digest("hex").slice(0, 32)}`
		expect(id).toBe(expected)
	})

	it("投稿日時またはワイン名が違えば ID が変わる", () => {
		const base = deriveWineId("2024/01/15 21:30", "テストワイン")
		expect(deriveWineId("2024/01/15 21:31", "テストワイン")).not.toBe(base)
		expect(deriveWineId("2024/01/15 21:30", "別のワイン")).not.toBe(base)
	})

	it("前後空白はトリムしてから導出する", () => {
		expect(deriveWineId(" 2024/01/15 21:30 ", " テストワイン ")).toBe(deriveWineId("2024/01/15 21:30", "テストワイン"))
	})
})

describe("recordedAt 変換（JST → UTC ISO 8601）", () => {
	it("2021/04/17 8:52（JST）が 2021-04-16T23:52:00.000Z になる", () => {
		expect(parseRecordedAt("2021/04/17 8:52")).toBe("2021-04-16T23:52:00.000Z")
	})

	it("ゼロ埋めされた時刻も同じく変換される", () => {
		expect(parseRecordedAt("2024/01/15 21:30")).toBe("2024-01-15T12:30:00.000Z")
	})

	it("形式不正・実在しない日時は null になる（黙って補正しない）", () => {
		for (const raw of ["2021-04-17 08:52", "2021/04/17", "2021/02/30 8:52", "2021/13/01 8:52", "2021/04/17 25:52", "2021/04/17 8:60", "", "不明"]) {
			expect(parseRecordedAt(raw), raw).toBeNull()
		}
	})
})

describe("計画生成（dry-run の中核）", () => {
	it("対象・除外・エラーへ振り分け、件数不変条件 inputCount = targets + excluded + errors が成り立つ", () => {
		const plan = createImportPlan([
			makePostsRow(),
			makePostsRow({"ワイン名(名称1)": "", スタイル: "不明", 投稿日時: "2024/01/16 21:30"}),
			makePostsRow({"ワイン名(名称1)": "ワイン以外の飲料", スタイル: "不明", 投稿日時: "2024/01/17 21:30"}),
			makePostsRow({"ワイン名(名称1)": "Romio Chianti", スタイル: "不明", 投稿日時: "2024/01/18 21:30"}),
			makePostsRow({"ワイン名(名称1)": "判定表に無いワイン", スタイル: "不明", 投稿日時: "2024/01/19 21:30"}),
			makePostsRow({"ワイン名(名称1)": "評価が範囲外", 評価: "9", 投稿日時: "2024/01/20 21:30"}),
		])
		expect(plan.inputCount).toBe(6)
		expect(plan.targets).toHaveLength(2)
		expect(plan.excluded).toHaveLength(2)
		expect(plan.errors).toHaveLength(2)
		expect(plan.inputCount).toBe(plan.targets.length + plan.excluded.length + plan.errors.length)
		// 行番号はヘッダ行を 1 とする CSV の行番号
		expect(plan.excluded.map(e => e.rowNumber)).toEqual([3, 4])
		expect(plan.excluded[0]?.reason).toBe("ワイン名が空")
		expect(plan.errors.map(e => e.rowNumber)).toEqual([6, 7])
		expect(plan.errors[1]?.errors.map(e => e.field)).toContain("rating")
	})

	it("対象行は wineId・recordedAt 設定済みの WineRecord と未変換一覧を持つ", () => {
		const plan = createImportPlan([makePostsRow({香り: "Blackberry, Alcohol", 果実味: "普通"})])
		expect(plan.targets).toHaveLength(1)
		const target = plan.targets[0]
		expect(target?.wineId).toBe(deriveWineId("2024/01/15 21:30", "テストワイン"))
		expect(target?.record.wineId).toBe(target?.wineId)
		expect(target?.record.recordedAt).toBe("2024-01-15T12:30:00.000Z")
		expect(target?.record.name).toBe("テストワイン")
		expect(target?.record.color).toBe("red")
		expect(target?.record.style).toBe("red")
		expect(target?.record.imageUrl).toBeNull()
		expect(target?.record.importer).toBeNull()
		expect(target?.inferredColor).toBeNull()
		expect(target?.unconverted).toEqual(
			expect.arrayContaining([
				{field: "aromaDescriptors", value: "Alcohol", reason: "no-mapping"},
				{field: "tasteStages.fruitiness", value: "普通", reason: "no-mapping"},
			]),
		)
	})

	it("推定色一覧に名前と色が残り、記録は推定色・style null で保存される形になる", () => {
		const plan = createImportPlan([makePostsRow({"ワイン名(名称1)": "Tokaji Aszú 5 Puttonyos", スタイル: "不明"})])
		expect(plan.inferredColors).toEqual([{rowNumber: 2, name: "Tokaji Aszú 5 Puttonyos", color: "white"}])
		expect(plan.targets[0]?.inferredColor).toBe("white")
		expect(plan.targets[0]?.record.color).toBe("white")
		expect(plan.targets[0]?.record.style).toBeNull()
	})

	it("同一自然キー（投稿日時 + ワイン名）の重複行は計画の検証エラーになる", () => {
		const plan = createImportPlan([makePostsRow(), makePostsRow({評価: "4"})])
		expect(plan.targets).toHaveLength(1)
		expect(plan.errors).toHaveLength(1)
		expect(plan.errors[0]?.rowNumber).toBe(3)
		expect(plan.inputCount).toBe(plan.targets.length + plan.excluded.length + plan.errors.length)
	})

	it("投稿日時が不正な行は検証エラーになる", () => {
		const plan = createImportPlan([makePostsRow({投稿日時: "2024/02/30 21:30"})])
		expect(plan.targets).toHaveLength(0)
		expect(plan.errors).toHaveLength(1)
		expect(plan.errors[0]?.errors.map(e => e.field)).toContain("投稿日時")
	})

	it("未変換の集計（香りの未変換語の延べ・語別件数、果実味の未変換件数）が計画に含まれる", () => {
		const plan = createImportPlan([
			makePostsRow({香り: "Alcohol, Dried flower", 果実味: "普通"}),
			makePostsRow({"ワイン名(名称1)": "別のワイン", 投稿日時: "2024/01/16 21:30", 香り: "Alcohol, Blackberry", 果実味: "スパイシー"}),
			makePostsRow({"ワイン名(名称1)": "三つ目のワイン", 投稿日時: "2024/01/17 21:30", 香り: "Blackberry", 果実味: "フルーティ"}),
		])
		expect(plan.targets).toHaveLength(3)
		expect(plan.unconvertedSummary).toEqual({
			aromaTotal: 3,
			aromaByWord: {Alcohol: 2, "Dried flower": 1},
			fruitinessTotal: 2,
		})
	})

	it("計画生成は書き込みを一切行わない（保存境界に触れず、繰り返しても同じ計画になる）", () => {
		createVectorStoreMock.mockClear()
		const rows = [makePostsRow(), makePostsRow({"ワイン名(名称1)": "", スタイル: "不明", 投稿日時: "2024/01/16 21:30"})]
		const first = createImportPlan(rows)
		const second = createImportPlan(rows)
		expect(second).toEqual(first)
		expect(createVectorStoreMock).not.toHaveBeenCalled()
	})

	it("空入力では全件数 0 の計画になる", () => {
		const plan = createImportPlan([])
		expect(plan).toEqual({
			inputCount: 0,
			targets: [],
			excluded: [],
			errors: [],
			unconvertedSummary: {aromaTotal: 0, aromaByWord: {}, fruitinessTotal: 0},
			inferredColors: [],
		})
	})
})
