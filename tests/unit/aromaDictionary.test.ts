import {describe, it, expect} from "vite-plus/test"
import {convertAromaDescriptors, lookupAromaTerm, AROMA_DICTIONARY} from "../../src/domain/aromaDictionary.js"
import rawTaxonomy from "../../src/data/jsa-taxonomy.json" with {type: "json"}
import {parseTaxonomy} from "../../src/domain/taxonomyLoader.js"

/**
 * spec 006 T002: 香り辞書の contracts 突合。
 * オラクルは specs/006-record-columns/contracts/conversion-tables.md の辞書表
 * （vinica 実測 75 語 × 白/赤。null は当該 color で変換なし）。
 * 変換先タグがタクソノミーの当該 color・香りカテゴリ内に存在することも担保する。
 */
const taxonomy = parseTaxonomy(rawTaxonomy)

/** [vinica 語, 白の変換先, 赤の変換先] */
const EXPECTED: readonly (readonly [string, string | null, string | null])[] = [
	["Wooden barrels", "木樽からのニュアンス", "木樽からのニュアンス"],
	["Grapefruit", "柑橘類", null],
	["White flowers", "アカシア", null],
	["Blackberry", null, "ブラックベリー"],
	["Blackcurrant", null, "カシス"],
	["Rose", "白バラ", "バラ"],
	["Lemon", "柑橘類", null],
	["Orange", "柑橘類", null],
	["Blueberry", null, "ブルーベリー"],
	["Raspberry", null, "ラズベリー"],
	["Violet", null, "すみれ"],
	["Lime", "柑橘類", null],
	["Pear", "洋ナシ", null],
	["Strawberry", null, "イチゴ"],
	["Green apple", "青リンゴ", null],
	["Vanilla", "ヴァニラ", "ヴァニラ"],
	["Apple", "リンゴ", null],
	["Black cherry", null, "ブラックチェリー"],
	["White peach", "白桃", null],
	["Chocolate", null, "カカオ"],
	["Hay", null, "ドライハーブ"],
	["Raisins", null, "干しプラム"],
	["Coffee", null, "コーヒー"],
	["Cinnamon", "シナモン", "シナモン"],
	["Prune", null, "干しプラム"],
	["Leaf mold", null, "腐葉土"],
	["Black tea", null, "紅茶"],
	["Yellow flowers", "キンモクセイ", null],
	["Toast", "トースト", "ロースト"],
	["Cedar", "香木", "杉"],
	["Yellow peach", "白桃", null],
	["Quince", "花梨", null],
	["Strawberry jam", null, "イチゴ"],
	["Muscat", "マスカット", null],
	["Apricot", "アプリコット", null],
	["Mint", "ミント", "メントール"],
	["Black pepper", null, "黒胡椒"],
	["Cloves", "丁子", "丁子"],
	["Black olives", null, "黒オリーブ"],
	["Honey", "ハチミツ", null],
	["Alcohol", null, null],
	["Thyme", null, "ドライハーブ"],
	["Passion fruit", "パッションフルーツ", null],
	["Yeast", "パン・ドゥ・ミ", null],
	["Dried flower", null, null],
	["Almond", "アーモンド", null],
	["Leather", null, "なめし皮"],
	["Mushroom", null, "キノコ"],
	["Lychee", "ライチ", null],
	["Musk", "麝香", null],
	["Butter", "バター", null],
	["Raw meat", null, "生肉"],
	["Green pepper", null, "赤ピーマン"],
	["Compote", null, null],
	["Candle", "花の蜜", null],
	["Anise", "アニス", "甘草"],
	["Tobacco leaves", "タバコ", "タバコ"],
	["Saffron", null, null],
	["Cassis buds", null, null],
	["Pineapple", "パイナップル", null],
	["Sanzashi", null, null],
	["Bacon", null, "乾いた肉"],
	["White pepper", "白胡椒", "黒胡椒"],
	["Rosemary", null, "ドライハーブ"],
	["Dried apricot", "アプリコット", "乾燥イチジク"],
	["Cantaloupe", "メロン", null],
	["Iron", null, null],
	["Yoghurt", null, null],
	["Licorice", "アニス", "甘草"],
	["Coconut milk", "木樽からのニュアンス", null],
	["White tea", null, null],
	["Green asparagus", null, null],
	["Ink", null, null],
	["Gum", "樹脂", "樹脂"],
	["Banana", "バナナ", null],
]

describe("香り自由記述 → JSA 香り語彙（spec 006 T002 / FR-006）", () => {
	it("辞書は contracts の 75 語ちょうどを持つ", () => {
		expect(Object.keys(AROMA_DICTIONARY.entries).toSorted()).toEqual(EXPECTED.map(([word]) => word).toSorted())
	})

	it("75 語 × 白/赤の変換先が contracts の辞書表どおりである", () => {
		for (const [word, white, red] of EXPECTED) {
			expect(lookupAromaTerm(word, "white"), `${word} (white)`).toBe(white)
			expect(lookupAromaTerm(word, "red"), `${word} (red)`).toBe(red)
		}
	})

	it("変換先タグがすべてタクソノミーの当該 color・香りカテゴリ内に存在する", () => {
		for (const color of ["white", "red"] as const) {
			const aromaTerms = new Set(taxonomy[color].aroma.flatMap(sub => sub.terms))
			for (const [word] of EXPECTED) {
				const term = lookupAromaTerm(word, color)
				if (term !== null) {
					expect(aromaTerms.has(term), `${word} -> ${term} (${color})`).toBe(true)
				}
			}
		}
	})

	it("カンマ区切りを分解し、大文字小文字と前後空白を正規化して照合する", () => {
		const result = convertAromaDescriptors(["Lemon, Grapefruit", "  white FLOWERS "], "white")
		expect(result.terms).toEqual(["柑橘類", "アカシア"])
		expect(result.unconverted).toEqual([])
	})

	it("変換先タグは重複排除する（順序は初出順）", () => {
		// 重複する柑橘類（Lemon/Orange）の間に別タグを挟み、重複排除後も
		// 初出順（柑橘類 → アカシア）が保たれることを検証する
		const result = convertAromaDescriptors(["Lemon", "White flowers", "Orange"], "white")
		expect(result.terms).toEqual(["柑橘類", "アカシア"])
	})

	it("辞書に無い語は未変換になる", () => {
		const result = convertAromaDescriptors(["Durian"], "white")
		expect(result.terms).toEqual([])
		expect(result.unconverted).toEqual([{field: "aromaDescriptors", value: "Durian", reason: "no-mapping"}])
	})

	it("当該 color で変換先が無い語は未変換になる", () => {
		const result = convertAromaDescriptors(["Blackberry", "Alcohol"], "white")
		expect(result.terms).toEqual([])
		expect(result.unconverted).toEqual([
			{field: "aromaDescriptors", value: "Blackberry", reason: "no-mapping"},
			{field: "aromaDescriptors", value: "Alcohol", reason: "no-mapping"},
		])
	})

	it("空要素は無視する", () => {
		const result = convertAromaDescriptors(["", " , ", "Lemon,"], "white")
		expect(result.terms).toEqual(["柑橘類"])
		expect(result.unconverted).toEqual([])
	})
})
