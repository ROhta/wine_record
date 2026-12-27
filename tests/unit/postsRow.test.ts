import {describe, it, expect} from "vite-plus/test"
import {classifyPostsRow} from "../../src/import/postsRow.js"
import {makePostsRow} from "../fixtures/postsRow.js"
import {VINICA_STYLE_LABELS} from "../fixtures/vinicaValueDomain.js"

/** 対象行として写像された入力を取り出す（対象でなければ失敗）。 */
function targetInput(row: Parameters<typeof classifyPostsRow>[0]): {input: Record<string, unknown>; inferredColor: string | null} {
	const result = classifyPostsRow(row)
	if (result.kind !== "target") throw new Error(`対象行のはずが ${result.kind}: ${JSON.stringify(result)}`)
	return result
}

describe("写像（006 写像表）", () => {
	it("全項目ありの代表行が写像表どおりに写像される", () => {
		const {input, inferredColor} = targetInput(
			makePostsRow({
				"ワイン名(名称1)": "テスト・キュヴェ",
				"ワイン名(名称2)": "Test Cuvee",
				ヴィンテージ: "2019年",
				スタイル: "赤ワイン",
				アルコール度数: "13.50%",
				"生産者(名称1)": "テスト生産者",
				"生産者(名称2)": "Test Producer",
				生産国: "フランス",
				"生産地域(大)": "ボルドー",
				"生産地域(中)": "メドック",
				"生産地域(小)": "ポイヤック",
				"品種1(名称1)": "Cabernet Sauvignon",
				"品種1(名称2)": "カベルネ・ソーヴィニヨン",
				"品種2(名称1)": "Merlot",
				"品種2(名称2)": "メルロー",
				飲んだ感想: "テスト用の感想",
				評価: "3.5",
				ボリューム: "やや重い",
				甘み: "やや辛い",
				果実味: "ややフルーティ",
				渋み: "やや強い",
				酸味: "ややシャープ",
				香り: "Blackberry, Cedar",
				飲んだ日: "2024-01-15",
				買った日: "2024-01-10",
				買った場所: "テスト酒店",
				飲んだ場所: "家",
				メモ: "テスト用のメモ",
			}),
		)
		expect(inferredColor).toBeNull()
		expect(input).toEqual({
			name: "テスト・キュヴェ",
			nameAlt: "Test Cuvee",
			vintage: 2019,
			style: "red",
			alcoholPercent: 13.5,
			producer: "テスト生産者",
			producerAlt: "Test Producer",
			region: {country: "フランス", region: "ボルドー", subregion: "メドック", commune: "ポイヤック"},
			grapeVarieties: [
				{nameEn: "Cabernet Sauvignon", nameJa: "カベルネ・ソーヴィニヨン"},
				{nameEn: "Merlot", nameJa: "メルロー"},
			],
			impression: "テスト用の感想",
			rating: 3.5,
			tasteStages: {volume: "やや重い", sweetness: "やや辛い", fruitiness: "ややフルーティ", astringency: "やや強い", acidity: "ややシャープ"},
			aromaDescriptors: ["Blackberry, Cedar"],
			drankAt: "2024-01-15",
			purchasedAt: "2024-01-10",
			store: "テスト酒店",
			drankPlace: "家",
			memo: "テスト用のメモ",
		})
	})

	it("プレースホルダ（不明・年・%）と空文字は未入力へ写像される", () => {
		const {input} = targetInput(
			makePostsRow({
				"ワイン名(名称2)": "不明",
				ヴィンテージ: "年",
				アルコール度数: "%",
				"生産者(名称1)": "不明",
				"生産者(名称2)": "不明",
				生産国: "",
				ボリューム: "不明",
				甘み: "不明",
				果実味: "不明",
				渋み: "不明",
				酸味: "不明",
				香り: "",
				買った日: "",
			}),
		)
		expect(input).toMatchObject({
			nameAlt: undefined,
			vintage: undefined,
			alcoholPercent: undefined,
			producer: undefined,
			producerAlt: undefined,
			region: {country: undefined, region: undefined, subregion: undefined, commune: undefined},
			tasteStages: {volume: undefined, sweetness: undefined, fruitiness: undefined, astringency: undefined, acidity: undefined},
			aromaDescriptors: undefined,
			purchasedAt: undefined,
		})
	})

	it("アルコール度数「不明」も未入力になる", () => {
		expect(targetInput(makePostsRow({アルコール度数: "不明"})).input["alcoholPercent"]).toBeUndefined()
	})

	it("品種の空ペアは詰め、片方だけのペアは残す", () => {
		const {input} = targetInput(
			makePostsRow({
				"品種1(名称1)": "",
				"品種1(名称2)": "",
				"品種2(名称1)": "Merlot",
				"品種2(名称2)": "不明",
				"品種3(名称1)": "不明",
				"品種3(名称2)": "メルロー",
			}),
		)
		expect(input["grapeVarieties"]).toEqual([
			{nameEn: "Merlot", nameJa: null},
			{nameEn: null, nameJa: "メルロー"},
		])
	})

	it("スタイル 9 値のうち「不明」以外 8 値が style へ写像される（値域フィクスチャ）", () => {
		const expected: Record<string, string> = {
			赤ワイン: "red",
			白ワイン: "white",
			ロゼワイン: "rose",
			"スパークリングワイン（白）": "sparkling-white",
			"スパークリングワイン（ロゼ）": "sparkling-rose",
			"スパークリングワイン（赤）": "sparkling-red",
			酒精強化ワイン: "fortified",
			フレーバードワイン: "flavored",
		}
		expect(VINICA_STYLE_LABELS).toHaveLength(9)
		for (const label of VINICA_STYLE_LABELS) {
			if (label === "不明") continue
			expect(targetInput(makePostsRow({スタイル: label})).input["style"], label).toBe(expected[label])
		}
	})

	it("値域外のヴィンテージ・アルコール度数・評価・スタイルは検証エラーになる（黙って落とさない）", () => {
		for (const overrides of [{ヴィンテージ: "2019"}, {ヴィンテージ: "不明年"}, {アルコール度数: "13.5"}, {評価: "三つ星"}, {スタイル: "オレンジワイン"}]) {
			const result = classifyPostsRow(makePostsRow(overrides))
			expect(result.kind, JSON.stringify(overrides)).toBe("error")
		}
	})
})

describe("除外と推定色の判定表（対象 756 件・除外 7 件の確定判定）", () => {
	it("ワイン名が空の行は理由「ワイン名が空」で除外される", () => {
		for (const name of ["", "   "]) {
			expect(classifyPostsRow(makePostsRow({"ワイン名(名称1)": name, スタイル: "不明"}))).toEqual({kind: "excluded", name: "", reason: "ワイン名が空"})
		}
	})

	it("ワイン以外の 2 件は除外される", () => {
		for (const name of ["ワイン以外の飲料", "alcohol free drink (not wine)"]) {
			const result = classifyPostsRow(makePostsRow({"ワイン名(名称1)": name, スタイル: "不明"}))
			expect(result.kind, name).toBe("excluded")
			if (result.kind === "excluded") expect(result.name).toBe(name)
		}
	})

	it("スタイル「不明」のワイン 6 件が判定表の推定色で対象化され style が未入力になる", () => {
		const inferred: Record<string, string> = {
			"Romio Chianti": "red",
			"Tokaji Aszú 5 Puttonyos": "white",
			"Laseda Cava Brut": "white",
			"Lion d'Or Rouge Sec": "red",
			"Argatia Naoussa Single Vineyard": "red",
			"Huis Ten Bosch Piemonte Barbera": "red",
		}
		for (const [name, color] of Object.entries(inferred)) {
			const {input, inferredColor} = targetInput(makePostsRow({"ワイン名(名称1)": name, スタイル: "不明"}))
			expect(inferredColor, name).toBe(color)
			expect(input["color"], name).toBe(color)
			expect(input["style"], name).toBeUndefined()
		}
	})

	it("スタイル「不明」で判定表に無い名前は検証エラーになる（黙って色を決めない）", () => {
		const result = classifyPostsRow(makePostsRow({"ワイン名(名称1)": "判定表に無いワイン", スタイル: "不明"}))
		expect(result.kind).toBe("error")
		if (result.kind === "error") {
			expect(result.name).toBe("判定表に無いワイン")
			expect(result.errors.length).toBeGreaterThan(0)
		}
	})

	it("推定色の対象でも名前の前後空白は無視して判定する", () => {
		const {inferredColor} = targetInput(makePostsRow({"ワイン名(名称1)": "  Romio Chianti  ", スタイル: "不明"}))
		expect(inferredColor).toBe("red")
	})
})
