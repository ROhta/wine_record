import {describe, it, expect} from "vite-plus/test"
import {createSearchWines} from "../../src/search/searchWines.js"
import {makeSearchStore} from "../fixtures/vectorStore.js"
import type {Metadata, VectorStore} from "../../src/storage/vectorStore.js"

/** overall メタデータ（001 buildOverallUpsert のキーに準拠）の最小ヘルパ。 */
function rec(over: Partial<Metadata>): Metadata {
	return {name: null, color: null, producer: null, country: null, region: null, subregion: null, commune: null, vintage: null, importer: null, store: null, imageUrl: null, recordedAt: null, ...over}
}

describe("searchWines（観点独立検索の結合）", () => {
	it("US1: 単一観点で意味順に返し、表示情報＋スコアを付ける。観点を持たないワインは出ない（US1#3）", async () => {
		const store = makeSearchStore({
			queryHits: {
				taste: [
					{id: "w1", score: 0.9},
					{id: "w2", score: 0.5},
				],
			}, // w3 は taste に出ない
			records: {
				w1: rec({name: "A", color: "red", country: "スペイン", vintage: 2019}),
				w2: rec({name: "B", color: "red", country: "フランス", vintage: 2020}),
				w3: rec({name: "C", color: "white"}),
			},
		})
		const search = createSearchWines({store})
		const r = await search({taste: "なめらかなタンニン"})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.items.map(i => i.wineId)).toEqual(["w1", "w2"]) // w3 は不在
			expect(r.items[0]?.name).toBe("A")
			expect(r.items[0]?.score).toBeCloseTo(0.9, 6)
			expect(r.items[0]?.aspectScores?.taste).toBeCloseTo(0.9, 6)
		}
	})

	it("limit で件数を絞る", async () => {
		const store = makeSearchStore({
			queryHits: {
				taste: [
					{id: "w1", score: 0.9},
					{id: "w2", score: 0.5},
				],
			},
			records: {w1: rec({name: "A"}), w2: rec({name: "B"})},
		})
		const search = createSearchWines({store})
		const r = await search({taste: "x", limit: 1})
		expect(r.ok && r.items.length).toBe(1)
	})

	it("検証エラー（観点も構造も空）→ errors を返す", async () => {
		const search = createSearchWines({store: makeSearchStore({})})
		const r = await search({})
		expect(r.ok).toBe(false)
	})

	it("空コーパス → 空結果（エラーにしない・エッジ）", async () => {
		const search = createSearchWines({store: makeSearchStore({})})
		const r = await search({taste: "x"})
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.items).toEqual([])
	})
})

describe("searchWines（US2: 複数観点）", () => {
	it("SC-002 統合: 両観点を満たすワインが片方のみより上位・内訳スコア（FR-006）を返す", async () => {
		const store = makeSearchStore({
			queryHits: {
				appearance: [{id: "both", score: 0.8}],
				taste: [
					{id: "both", score: 0.8},
					{id: "tasteOnly", score: 0.9},
				],
			},
			records: {both: rec({name: "Both"}), tasteOnly: rec({name: "TasteOnly"})},
		})
		const r = await createSearchWines({store})({appearance: "澄んだ", taste: "なめらか"})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.items.map(i => i.wineId)).toEqual(["both", "tasteOnly"])
			expect(r.items[0]?.aspectScores?.appearance).toBeCloseTo(0.8, 6)
			expect(r.items[0]?.aspectScores?.taste).toBeCloseTo(0.8, 6)
		}
	})

	it("FR-001 観点独立: 外観句は appearance、味わい句は taste の namespace にのみ渡る（取り違えない）", async () => {
		const calls: {namespace: string; data: string}[] = []
		const base = makeSearchStore({
			queryHits: {appearance: [{id: "w1", score: 0.5}], taste: [{id: "w1", score: 0.5}]},
			records: {w1: rec({name: "A"})},
		})
		const store: VectorStore = {
			...base,
			query: (ns, opts) => {
				calls.push({namespace: ns, data: opts.data})
				return base.query(ns, opts)
			},
		}
		await createSearchWines({store})({appearance: "澄んだ輝き", taste: "なめらかタンニン"})
		expect(calls.find(c => c.namespace === "appearance")?.data).toBe("澄んだ輝き")
		expect(calls.find(c => c.namespace === "taste")?.data).toBe("なめらかタンニン")
		expect(calls.some(c => c.namespace === "aroma")).toBe(false) // 指定していない観点は引かない
	})

	it("FR-003 重み: 味わい重視で高 taste のワインが上位に動く", async () => {
		const store = makeSearchStore({
			queryHits: {
				appearance: [
					{id: "appHi", score: 0.9},
					{id: "tasteHi", score: 0.3},
				],
				taste: [
					{id: "appHi", score: 0.3},
					{id: "tasteHi", score: 0.9},
				],
			},
			records: {appHi: rec({name: "AppHi"}), tasteHi: rec({name: "TasteHi"})},
		})
		const r = await createSearchWines({store})({appearance: "x", taste: "y", weights: {taste: 2}})
		expect(r.ok && r.items.map(i => i.wineId)).toEqual(["tasteHi", "appHi"])
	})
})

describe("searchWines（US3: 構造的絞り込み）", () => {
	it("SC-003: 構造条件（色・産地）で exact フィルタ・条件外は0件", async () => {
		const store = makeSearchStore({
			queryHits: {
				taste: [
					{id: "es", score: 0.9},
					{id: "fr", score: 0.8},
				],
			},
			records: {
				es: rec({name: "ES", color: "red", country: "スペイン"}),
				fr: rec({name: "FR", color: "red", country: "フランス"}),
			},
		})
		const r = await createSearchWines({store})({taste: "x", color: "red", region: {country: "スペイン"}})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.items.map(i => i.wineId)).toEqual(["es"]) // フランスは混入しない
		}
	})

	it("FR-012 構造のみ: 観点表現なし→合致一覧を wineId 昇順・スコアなしで返す", async () => {
		const store = makeSearchStore({
			records: {
				w2: rec({name: "B", color: "red"}),
				w1: rec({name: "A", color: "red"}),
				w3: rec({name: "C", color: "white"}),
			},
		})
		const r = await createSearchWines({store})({color: "red"})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.items.map(i => i.wineId)).toEqual(["w1", "w2"]) // wineId 昇順・白は除外
			expect(r.items[0]?.score).toBeUndefined() // 意味順位なし
		}
	})

	it("構造のみで合致ゼロ → 空結果（エラーにしない）", async () => {
		const store = makeSearchStore({records: {w1: rec({color: "white"})}})
		const r = await createSearchWines({store})({color: "red"})
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.items).toEqual([])
	})

	it("SC-003: vintage(number) で exact 一致・他の年は除外", async () => {
		const store = makeSearchStore({
			queryHits: {
				taste: [
					{id: "v19", score: 0.9},
					{id: "v20", score: 0.8},
				],
			},
			records: {v19: rec({name: "V19", vintage: 2019}), v20: rec({name: "V20", vintage: 2020})},
		})
		const r = await createSearchWines({store})({taste: "x", vintage: 2019})
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.items.map(i => i.wineId)).toEqual(["v19"])
	})

	it('SC-003: vintage "NV" で exact 一致（vintageFromMeta の NV 解釈・構造のみ）', async () => {
		const store = makeSearchStore({
			records: {nv: rec({name: "NV", vintage: "NV"}), v19: rec({name: "V19", vintage: 2019})},
		})
		const r = await createSearchWines({store})({vintage: "NV"})
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.items.map(i => i.wineId)).toEqual(["nv"])
	})

	it("SC-003: 産地の深い階層（region.region）で exact 一致・他地方は除外", async () => {
		const store = makeSearchStore({
			queryHits: {
				taste: [
					{id: "rioja", score: 0.9},
					{id: "ribera", score: 0.8},
				],
			},
			records: {
				rioja: rec({name: "Rioja", country: "スペイン", region: "リオハ"}),
				ribera: rec({name: "Ribera", country: "スペイン", region: "リベラ・デル・ドゥエロ"}),
			},
		})
		const r = await createSearchWines({store})({taste: "x", region: {country: "スペイン", region: "リオハ"}})
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.items.map(i => i.wineId)).toEqual(["rioja"])
	})
})

describe("searchWines（006 Phase 3: 拡張絞り込み・overall 軸・拡張項目復元）", () => {
	const extended = {
		style: "rose",
		grapeVarieties: [{nameEn: "Pinot Noir", nameJa: "ピノ・ノワール"}],
		rating: 4.5,
		alcoholPercent: 13,
		drankAt: "2026-12-01",
		drankPlace: "家",
		purchasedAt: "2026-11-20",
		impression: "海を思い出す塩味",
		memo: "また買う",
		nameAlt: "別名",
		producerAlt: "別生産者",
	}

	it("品種絞り込み: 英名の大文字小文字無視・日本語名の exact 一致", async () => {
		const store = makeSearchStore({
			records: {
				w1: rec({name: "A", ...extended}),
				w2: rec({name: "B", grapeVarieties: [{nameEn: "Merlot", nameJa: "メルロー"}]}),
				w3: rec({name: "C"}), // 拡張項目なし
			},
		})
		const search = createSearchWines({store})
		for (const q of ["pinot noir", "PINOT NOIR", "ピノ・ノワール"]) {
			const r = await search({grapeVariety: q})
			expect(r.ok && r.items.map(i => i.wineId)).toEqual(["w1"])
		}
		const none = await search({grapeVariety: "Pinot"}) // 部分一致はしない（exact）
		expect(none.ok && none.items).toEqual([])
	})

	it("スタイル・評価下限・飲んだ場所の絞り込みと既存条件との AND", async () => {
		const store = makeSearchStore({
			records: {
				w1: rec({name: "A", color: "red", ...extended}),
				w2: rec({name: "B", color: "red", style: "red", rating: 3, drankPlace: "家"}),
				w3: rec({name: "C", color: "white"}), // 拡張項目なし
			},
		})
		const search = createSearchWines({store})
		const byStyle = await search({style: "rose"})
		expect(byStyle.ok && byStyle.items.map(i => i.wineId)).toEqual(["w1"])
		const byRating = await search({minRating: 4})
		expect(byRating.ok && byRating.items.map(i => i.wineId)).toEqual(["w1"]) // 評価なし w3 は除外
		const byPlace = await search({drankPlace: "家"})
		expect(byPlace.ok && byPlace.items.map(i => i.wineId)).toEqual(["w1", "w2"])
		const and = await search({color: "red", drankPlace: "家", minRating: 4})
		expect(and.ok && and.items.map(i => i.wineId)).toEqual(["w1"])
	})

	it("拡張項目なし記録は絞り込みなしでは返り、拡張絞り込みでは除外される（FR-010）", async () => {
		const store = makeSearchStore({records: {w1: rec({name: "A", color: "white"})}})
		const search = createSearchWines({store})
		const plain = await search({color: "white"})
		expect(plain.ok && plain.items.map(i => i.wineId)).toEqual(["w1"])
		for (const q of [{style: "white"}, {grapeVariety: "Chardonnay"}, {minRating: 0}, {drankPlace: "家"}]) {
			const r = await search(q)
			expect(r.ok && r.items).toEqual([])
		}
	})

	it("検索結果アイテムへ拡張項目全件を復元し、欠落時は null / 空配列", async () => {
		const store = makeSearchStore({
			records: {
				w1: rec({name: "A", ...extended}),
				w2: rec({name: "B", color: "white"}),
				w3: rec({name: "C", style: "bogus", rating: "high", grapeVarieties: "Pinot Noir"}), // 型不一致は防御的に読む
			},
		})
		const r = await createSearchWines({store})({style: "rose"})
		expect(r.ok).toBe(true)
		if (r.ok) {
			const it1 = r.items[0]
			expect(it1?.style).toBe("rose")
			expect(it1?.grapeVarieties).toEqual([{nameEn: "Pinot Noir", nameJa: "ピノ・ノワール"}])
			expect(it1?.rating).toBe(4.5)
			expect(it1?.alcoholPercent).toBe(13)
			expect(it1?.drankAt).toBe("2026-12-01")
			expect(it1?.drankPlace).toBe("家")
			expect(it1?.purchasedAt).toBe("2026-11-20")
			expect(it1?.impression).toBe("海を思い出す塩味")
			expect(it1?.memo).toBe("また買う")
			expect(it1?.nameAlt).toBe("別名")
			expect(it1?.producerAlt).toBe("別生産者")
		}
		const all = await createSearchWines({store})({minRating: 0})
		expect(all.ok && all.items.map(i => i.wineId)).toEqual(["w1"]) // 型不一致 rating は評価なし扱いで除外
		const byName = makeSearchStore({records: {w2: rec({name: "B", color: "white"}), w3: rec({name: "C", style: "bogus", rating: "high", grapeVarieties: "Pinot Noir"})}})
		const plain = await createSearchWines({store: byName})({color: "white"})
		expect(plain.ok).toBe(true)
		if (plain.ok) {
			expect(plain.items[0]?.style).toBeNull()
			expect(plain.items[0]?.grapeVarieties).toEqual([])
			expect(plain.items[0]?.rating).toBeNull()
			expect(plain.items[0]?.impression).toBeNull()
			expect(plain.items[0]?.purchasedAt).toBeNull()
			expect(plain.items[0]?.memo).toBeNull()
		}
	})

	it("overall 単独指定で意味検索が成立し、感想内容の記録が候補・順位に反映される", async () => {
		const store = makeSearchStore({
			queryHits: {
				overall: [
					{id: "w1", score: 0.9},
					{id: "w2", score: 0.4},
				],
			},
			records: {w1: rec({name: "A", ...extended}), w2: rec({name: "B"})},
		})
		const r = await createSearchWines({store})({overall: "海を思い出す塩味"})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.items.map(i => i.wineId)).toEqual(["w1", "w2"])
			expect(r.items[0]?.score).toBeCloseTo(0.9, 6)
			expect(r.items[0]?.overallScore).toBeCloseTo(0.9, 6)
			expect(r.items[0]?.impression).toBe("海を思い出す塩味")
		}
	})

	it("overall 未指定の観点検索では overall がクエリされず従来結果と一致する", async () => {
		const calls: string[] = []
		const base = makeSearchStore({
			queryHits: {taste: [{id: "w1", score: 0.9}], overall: [{id: "w2", score: 0.99}]},
			records: {w1: rec({name: "A"}), w2: rec({name: "B"})},
		})
		const store: VectorStore = {
			...base,
			query: (ns, opts) => {
				calls.push(ns)
				return base.query(ns, opts)
			},
		}
		const r = await createSearchWines({store})({taste: "なめらか"})
		expect(calls).toEqual(["taste"])
		expect(r.ok && r.items.map(i => i.wineId)).toEqual(["w1"])
		if (r.ok) expect(r.items[0]?.overallScore).toBeUndefined()
	})

	it("観点 + overall は候補の和集合で重み合成し、内訳スコアを返す", async () => {
		const store = makeSearchStore({
			queryHits: {
				taste: [
					{id: "tasteOnly", score: 0.9},
					{id: "both", score: 0.8},
				],
				overall: [
					{id: "overallOnly", score: 0.9},
					{id: "both", score: 0.8},
				],
			},
			records: {tasteOnly: rec({name: "T"}), overallOnly: rec({name: "O"}), both: rec({name: "B"})},
		})
		const r = await createSearchWines({store})({taste: "なめらか", overall: "感想", weights: {overall: 1}})
		expect(r.ok).toBe(true)
		if (r.ok) {
			expect(r.items[0]?.wineId).toBe("both") // (0.8+0.8)/2=0.8 > 片方のみ 0.45
			expect(r.items[0]?.aspectScores?.taste).toBeCloseTo(0.8, 6)
			expect(r.items[0]?.overallScore).toBeCloseTo(0.8, 6)
			expect(r.items.map(i => i.wineId)).toContain("overallOnly")
			expect(r.items.map(i => i.wineId)).toContain("tasteOnly")
		}
	})

	it("overall 検索時も構造条件が exact に効く（原則 IV）", async () => {
		const store = makeSearchStore({
			queryHits: {
				overall: [
					{id: "w1", score: 0.9},
					{id: "w2", score: 0.95},
				],
			},
			records: {w1: rec({name: "A", ...extended}), w2: rec({name: "B", style: "red", rating: 5})},
		})
		const r = await createSearchWines({store})({overall: "感想", style: "rose", minRating: 4})
		expect(r.ok && r.items.map(i => i.wineId)).toEqual(["w1"])
	})
})
