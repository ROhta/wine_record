import {describe, it, expect} from "vite-plus/test"
import type {WineRecord} from "../../src/domain/wineRecord.js"
import {buildAspectUpserts, buildOverallText, buildOverallUpsert} from "../../src/storage/recordMapping.js"

const record: WineRecord = {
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

describe("buildOverallText", () => {
	it("名前・産地・スタイル・品種・感想・表現を結合し、null と評価・度数・日付は含めない", () => {
		expect(buildOverallText(record)).toBe("Chablis Rosé Wine Domaine X ドメーヌ・X France Bourgogne ロゼワイン Grenache グルナッシュ Syrah アカデミーデュバン 果実味が豊か 再購入したい 澄んだ 閉じている 軽い")
	})
})

describe("buildOverallUpsert", () => {
	it("wineId 以外を同名キーで metadata に入れ、産地は平坦化する", () => {
		const {wineId, region: _region, ...rest} = record
		expect(buildOverallUpsert(record)).toEqual({id: wineId, data: buildOverallText(record), metadata: {...rest, country: "France", region: "Bourgogne", subregion: null, commune: null}})
	})
})

describe("buildAspectUpserts", () => {
	it("表現だけを観点ごとに分け、空の観点は飛ばす", () => {
		expect(buildAspectUpserts({...record, aromaTerms: []})).toEqual([
			{namespace: "appearance", item: {id: "w1", data: "澄んだ", metadata: {wineId: "w1"}}},
			{namespace: "taste", item: {id: "w1", data: "軽い", metadata: {wineId: "w1"}}},
		])
	})
})
