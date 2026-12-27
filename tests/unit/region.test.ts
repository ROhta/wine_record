import {describe, it, expect} from "vite-plus/test"
import {cleanOptionalString} from "../../src/domain/fieldReader.js"
import {normalizeRegion} from "../../src/domain/region.js"

describe("cleanOptionalString", () => {
	it("トリムし、空・非文字列は null", () => {
		expect([" Bourgogne ", "   ", 123, undefined].map(cleanOptionalString)).toEqual(["Bourgogne", null, null, null])
	})
})

describe("normalizeRegion", () => {
	it("各層をトリムし、欠落・空・非オブジェクトは null", () => {
		expect(normalizeRegion({country: "France", region: " Bourgogne ", commune: ""})).toEqual({country: "France", region: "Bourgogne", subregion: null, commune: null})
		expect(normalizeRegion(null)).toEqual({country: null, region: null, subregion: null, commune: null})
	})
})
