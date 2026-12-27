import {describe, it, expect} from "vite-plus/test"
import {buildAspectUpserts, buildOverallText, buildOverallUpsert} from "../../src/storage/recordMapping.js"
import type {WineRecord} from "../../src/domain/wineRecord.js"

const rec: WineRecord = {
	wineId: "w1",
	name: "Chablis",
	color: "white",
	producer: "Domaine X",
	region: {country: "France", region: "Bourgogne", subregion: null, commune: null},
	vintage: 2020,
	importer: null,
	store: null,
	appearanceTerms: ["澄んだ"],
	aromaTerms: ["閉じている"],
	tasteTerms: ["軽い"],
	imageUrl: null,
	recordedAt: "2026-06-18T00:00:00.000Z",
	style: null,
	grapeVarieties: [],
	rating: null,
	alcoholPercent: null,
	drankAt: null,
	purchasedAt: null,
	drankPlace: null,
	impression: null,
	memo: null,
	nameAlt: null,
	producerAlt: null,
}

describe("buildOverallText", () => {
	it("名前・生産者・産地・全表現を結合し、null/空は除外する", () => {
		const t = buildOverallText(rec)
		expect(t).toContain("Chablis")
		expect(t).toContain("France")
		expect(t).toContain("澄んだ")
		expect(t).toContain("閉じている")
		expect(t).not.toContain("null")
	})
})

describe("buildOverallUpsert", () => {
	it("id/data/metadata を構築し、産地を階層展開する", () => {
		const item = buildOverallUpsert(rec)
		expect(item.id).toBe("w1")
		expect(item.data).toContain("Chablis")
		expect(item.metadata["country"]).toBe("France")
		expect(item.metadata["vintage"]).toBe(2020)
		expect(item.metadata["color"]).toBe("white")
		expect(item.metadata["aromaTerms"]).toEqual(["閉じている"])
	})
})

/** spec 006 T008: 拡張項目のメタデータ写像と overall 結合テキスト（quickstart 4）。 */
const extendedRec: WineRecord = {
	...rec,
	style: "rose",
	grapeVarieties: [
		{nameEn: "Grenache", nameJa: "グルナッシュ"},
		{nameEn: "Syrah", nameJa: null},
	],
	rating: 4.5,
	alcoholPercent: 13.5,
	drankAt: "2026-01-02",
	purchasedAt: "2025-12-20",
	drankPlace: "アカデミーデュバン",
	impression: "果実味が豊か",
	memo: "再購入したい",
	nameAlt: "Rosé Wine",
	producerAlt: "ドメーヌ・X",
}

describe("buildOverallUpsert 拡張項目（spec 006）", () => {
	it("拡張項目を同名キーでメタデータに格納し、品種はオブジェクト配列のまま持つ", () => {
		const item = buildOverallUpsert(extendedRec)
		expect(item.metadata["style"]).toBe("rose")
		expect(item.metadata["grapeVarieties"]).toEqual([
			{nameEn: "Grenache", nameJa: "グルナッシュ"},
			{nameEn: "Syrah", nameJa: null},
		])
		expect(item.metadata["rating"]).toBe(4.5)
		expect(item.metadata["alcoholPercent"]).toBe(13.5)
		expect(item.metadata["drankAt"]).toBe("2026-01-02")
		expect(item.metadata["purchasedAt"]).toBe("2025-12-20")
		expect(item.metadata["drankPlace"]).toBe("アカデミーデュバン")
		expect(item.metadata["impression"]).toBe("果実味が豊か")
		expect(item.metadata["memo"]).toBe("再購入したい")
		expect(item.metadata["nameAlt"]).toBe("Rosé Wine")
		expect(item.metadata["producerAlt"]).toBe("ドメーヌ・X")
	})

	it("overall 結合テキストに別表記・スタイルラベル・品種・場所・感想・メモを含み、評価・度数・日付を含まない", () => {
		const t = buildOverallText(extendedRec)
		expect(t).toContain("Rosé Wine")
		expect(t).toContain("ドメーヌ・X")
		expect(t).toContain("ロゼワイン")
		expect(t).toContain("Grenache")
		expect(t).toContain("グルナッシュ")
		expect(t).toContain("Syrah")
		expect(t).toContain("アカデミーデュバン")
		expect(t).toContain("果実味が豊か")
		expect(t).toContain("再購入したい")
		expect(t).not.toContain("4.5")
		expect(t).not.toContain("13.5")
		expect(t).not.toContain("2026-01-02")
		expect(t).not.toContain("2025-12-20")
	})

	it("観点別 namespace は表現タグのみで不変（拡張項目を混ぜない）", () => {
		const aspects = buildAspectUpserts(extendedRec)
		expect(aspects.map(a => a.namespace)).toEqual(["appearance", "aroma", "taste"])
		for (const {item} of aspects) {
			expect(item.metadata).toEqual({wineId: "w1"})
			expect(item.data).not.toContain("グルナッシュ")
			expect(item.data).not.toContain("アカデミーデュバン")
		}
	})
})
