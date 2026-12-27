import {describe, it, expect, vi} from "vite-plus/test"
import type {Namespace} from "../../src/storage/vectorStore.js"
import {createSearchWines, type SearchResultItem} from "../../src/search/searchWines.js"
import {errorFields, expectOk} from "../fixtures/result.js"
import {makeSearchStore, type SearchStoreConfig} from "../fixtures/vectorStore.js"

type Hits = Partial<Record<Namespace, Record<string, number>>>

async function search(query: unknown, records: SearchStoreConfig["records"] = {}, hits: Hits = {}): Promise<SearchResultItem[]> {
	const queryHits = Object.fromEntries(Object.entries(hits).map(([namespace, scores]) => [namespace, Object.entries(scores).map(([id, score]) => ({id, score}))]))
	return expectOk(await createSearchWines({store: makeSearchStore({queryHits, records})})(query)).items
}
const ids = (items: SearchResultItem[]): string[] => items.map(i => i.wineId)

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

describe("意味検索", () => {
	it("スコア順に返し、内訳を付け、limit で絞る", async () => {
		const records = {w1: {name: "A"}, w2: {name: "B"}, w3: {name: "C"}}
		const hits = {taste: {w2: 0.5, w1: 0.9}}
		const items = await search({taste: "x"}, records, hits)
		expect(items).toMatchObject([
			{wineId: "w1", name: "A", score: 0.9, aspectScores: {taste: 0.9}},
			{wineId: "w2", name: "B", score: 0.5},
		])
		expect(items[0]).not.toHaveProperty("overallScore")
		expect(ids(await search({taste: "x", limit: 1}, records, hits))).toEqual(["w1"])
	})

	it("各軸の表現は、その軸の namespace にだけ渡す", async () => {
		const store = makeSearchStore({})
		const query = vi.spyOn(store, "query")
		await createSearchWines({store})({appearance: "澄んだ輝き", taste: "なめらか"})
		expect(query.mock.calls.map(([namespace, {data}]) => [namespace, data])).toEqual([
			["appearance", "澄んだ輝き"],
			["taste", "なめらか"],
		])
	})

	it("候補の和集合を重み付きで合成し、両軸を満たすワインを上位にする", async () => {
		const records = {both: {}, tasteOnly: {}, overallOnly: {}}
		const hits = {taste: {tasteOnly: 0.9, both: 0.8}, overall: {overallOnly: 0.9, both: 0.8}}
		const items = await search({taste: "x", overall: "y"}, records, hits)
		expect(ids(items)).toEqual(["both", "overallOnly", "tasteOnly"])
		expect(items[0]).toMatchObject({aspectScores: {taste: 0.8}, overallScore: 0.8})
		expect(ids(await search({taste: "x", overall: "y", weights: {taste: 9}}, records, hits))).toEqual(["tasteOnly", "both", "overallOnly"])
	})

	it("overall だけでも検索でき、aspectScores は付かない", async () => {
		const [item] = await search({overall: "海"}, {w1: extended}, {overall: {w1: 0.9}})
		expect(item).toMatchObject({score: 0.9, overallScore: 0.9, impression: "海を思い出す塩味"})
		expect(item).not.toHaveProperty("aspectScores")
	})

	it("構造条件は意味の近さより優先して完全一致で効く", async () => {
		const records = {es: {color: "red", country: "スペイン"}, fr: {color: "red", country: "フランス"}}
		expect(ids(await search({taste: "x", color: "red", region: {country: "スペイン"}}, records, {taste: {fr: 0.9, es: 0.1}}))).toEqual(["es"])
	})

	it("候補が無い、または overall に記録が無ければ空を返す", async () => {
		expect(await search({taste: "x"})).toEqual([])
		expect(await search({taste: "x"}, {}, {taste: {lost: 0.9}})).toEqual([])
	})
})

describe("構造条件だけの検索", () => {
	const records = {
		w2: {color: "red", vintage: 2019, country: "スペイン", region: "リオハ", style: "red", rating: 3, drankPlace: "家", grapeVarieties: [{nameEn: "Merlot", nameJa: "メルロー"}]},
		w1: {color: "red", vintage: "NV", country: "スペイン", region: "リベラ・デル・ドゥエロ", ...extended},
		w3: {color: "white"},
	}

	it.each([
		[{color: "red"}, ["w1", "w2"]],
		[{vintage: 2019}, ["w2"]],
		[{vintage: "NV"}, ["w1"]],
		[{region: {country: "スペイン", region: "リオハ"}}, ["w2"]],
		[{grapeVariety: "PINOT NOIR"}, ["w1"]],
		[{grapeVariety: "ピノ・ノワール"}, ["w1"]],
		[{grapeVariety: "Pinot"}, []],
		[{style: "rose"}, ["w1"]],
		[{minRating: 0}, ["w1", "w2"]],
		[{drankPlace: "家"}, ["w1", "w2"]],
		[{color: "red", drankPlace: "家", minRating: 4}, ["w1"]],
		[{color: "white", minRating: 0}, []],
	])("%o → %o", async (query, expected) => {
		const items = await search(query, records)
		expect(ids(items)).toEqual(expected)
		for (const item of items) expect(item).not.toHaveProperty("score")
	})
})

describe("検索結果の復元", () => {
	it("拡張項目を全件返す", async () => {
		expect(await search({style: "rose"}, {w1: extended})).toEqual([{wineId: "w1", name: null, producer: null, region: {country: null, region: null, subregion: null, commune: null}, vintage: null, color: null, imageUrl: null, ...extended}])
	})

	it("欠落と型の違いは null / 空配列として読む", async () => {
		const [item] = await search({color: "white"}, {w1: {color: "white", style: "bogus", rating: "high", grapeVarieties: "Pinot Noir"}})
		expect(item).toMatchObject({style: null, rating: null, grapeVarieties: [], impression: null, memo: null})
	})
})

it("検証エラーはフィールド別に返す", async () => {
	expect(errorFields(await createSearchWines({store: makeSearchStore({})})({}))).toEqual(["query"])
})
