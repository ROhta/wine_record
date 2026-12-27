import {describe, it, expect} from "vite-plus/test"
import {convertAromaDescriptors, lookupAromaTerm, AROMA_DICTIONARY} from "../../src/domain/aromaDictionary.js"
import {JSA_TAXONOMY} from "../../src/domain/taxonomy.js"

/** [vinica 語, 白, 赤]。specs/006-record-columns/contracts/conversion-tables.md の辞書表。 */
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
		expect(Object.keys(AROMA_DICTIONARY).toSorted()).toEqual(EXPECTED.map(([word]) => word).toSorted())
	})

	it("75 語 × 白/赤の変換先が contracts どおりで、タクソノミーの香りにある", () => {
		for (const [index, color] of (["white", "red"] as const).entries()) {
			const allowed = JSA_TAXONOMY[color].aroma.flatMap(sub => sub.terms)
			for (const row of EXPECTED) {
				const term = lookupAromaTerm(row[0], color)
				expect(term, `${row[0]} (${color})`).toBe(row[index + 1])
				if (term !== null) expect(allowed).toContain(term)
			}
		}
	})

	it("カンマ区切り・大文字小文字・空白を正規化し、変換先は初出順で重複を除く", () => {
		expect(convertAromaDescriptors(["", " , ", "Lemon, Grapefruit,", "  white FLOWERS ", "Orange"], "white")).toEqual({terms: ["柑橘類", "アカシア"], unconverted: []})
	})

	it("辞書に無い語と、その色の変換先が無い語は未変換になる", () => {
		expect(convertAromaDescriptors(["Durian", "Blackberry", "Alcohol"], "white")).toEqual({
			terms: [],
			unconverted: ["Durian", "Blackberry", "Alcohol"].map(value => ({field: "aromaDescriptors", value, reason: "no-mapping"})),
		})
	})
})
