import {describe, it, expect} from "vite-plus/test"
import {validateRecordInput} from "../../src/domain/recordInput.js"
import type {ValidatedRecord} from "../../src/domain/recordInput.js"
import {WINE_STYLE_LABELS, deriveColorFromStyle} from "../../src/domain/wineRecord.js"
import type {WineRecord, WineStyle} from "../../src/domain/wineRecord.js"
import {STAGE_LABELS, TASTE_STAGE_AXES, UNKNOWN_STAGE_LABEL} from "../../src/domain/stageConversion.js"
import {buildOverallUpsert} from "../../src/storage/recordMapping.js"
import rawTaxonomy from "../../src/data/jsa-taxonomy.json" with {type: "json"}
import {parseTaxonomy} from "../../src/domain/taxonomyLoader.js"
import {VINICA_ALCOHOL_LABELS, VINICA_AROMA_WORDS, VINICA_RATING_LABELS, VINICA_STAGE_LABELS, VINICA_STYLE_LABELS, VINICA_VARIETY_PAIRS, VINICA_VINTAGE_YEARS} from "../fixtures/vinicaValueDomain.js"

/**
 * spec 006 T023 / T024: posts 35 カラム写像表（data-model.md）の器の検証（US3）。
 *
 * 実データ（763 件）の値域フィクスチャ（tests/fixtures/vinicaValueDomain.ts）が
 * 写像表どおりに変換して validateRecordInput を通り、保存形（overall メタデータ）へ
 * 落ちることを機械的に確認する。写像ヘルパー mapPostsRow は後続インポート（#123）の
 * インポート層が担う変換の再現であり、本仕様の実装ではない。境界:
 * スタイル「不明」13 件の color 判断・名前空 5 件の除外・投稿日時 → recordedAt は
 * #123 の判断・実装であり、ここでは器がそれらを受け付けない／開いていないことまでを確認する。
 */
const taxonomy = parseTaxonomy(rawTaxonomy)
const BASE = "https://img.example.com"

/** posts の 35 カラム名（data-model.md 写像表の左辺と一致すること）。 */
const POSTS_COLUMNS = [
	"投稿日時",
	"ワイン名(名称1)",
	"ワイン名(名称2)",
	"ヴィンテージ",
	"スタイル",
	"アルコール度数",
	"生産者(名称1)",
	"生産者(名称2)",
	"生産国",
	"生産地域(大)",
	"生産地域(中)",
	"生産地域(小)",
	"品種1(名称1)",
	"品種1(名称2)",
	"品種2(名称1)",
	"品種2(名称2)",
	"品種3(名称1)",
	"品種3(名称2)",
	"品種4(名称1)",
	"品種4(名称2)",
	"品種5(名称1)",
	"品種5(名称2)",
	"飲んだ感想",
	"評価",
	"ボリューム",
	"甘み",
	"果実味",
	"渋み",
	"酸味",
	"香り",
	"飲んだ日",
	"買った日",
	"買った場所",
	"飲んだ場所",
	"メモ",
] as const

type PostsRow = Partial<Record<(typeof POSTS_COLUMNS)[number], string>>

/** スタイル日本語ラベル → WineStyle（「不明」は写像先なし = null）。 */
const STYLE_BY_LABEL: ReadonlyMap<string, WineStyle> = new Map(Object.entries(WINE_STYLE_LABELS).map(([style, label]) => [label, style as WineStyle]))

/** プレースホルダ「不明」と空文字を未入力（undefined）へ写像する。 */
function textOrUndefined(raw: string | undefined): string | undefined {
	const trimmed = (raw ?? "").trim()
	return trimmed === "" || trimmed === "不明" ? undefined : trimmed
}

/**
 * posts 1 行を記録入力へ写像する（data-model.md 写像表どおり）。
 * 投稿日時 → recordedAt はインポート層が設定するため、ここでは写像しない。
 */
function mapPostsRow(row: PostsRow): Record<string, unknown> {
	const vintageRaw = (row["ヴィンテージ"] ?? "").trim()
	const vintageMatch = /^(\d{4})年$/.exec(vintageRaw)
	const alcoholRaw = (row["アルコール度数"] ?? "").trim()
	const alcoholMatch = /^(\d+(?:\.\d+)?)%$/.exec(alcoholRaw)
	const styleLabel = (row["スタイル"] ?? "").trim()
	const grapeVarieties = [1, 2, 3, 4, 5].map(slot => ({nameEn: textOrUndefined(row[`品種${slot}(名称1)` as keyof PostsRow]) ?? null, nameJa: textOrUndefined(row[`品種${slot}(名称2)` as keyof PostsRow]) ?? null})).filter(v => v.nameEn !== null || v.nameJa !== null)
	return {
		name: textOrUndefined(row["ワイン名(名称1)"]),
		nameAlt: textOrUndefined(row["ワイン名(名称2)"]),
		vintage: vintageMatch === null ? undefined : Number(vintageMatch[1]),
		style: STYLE_BY_LABEL.get(styleLabel),
		alcoholPercent: alcoholMatch === null ? undefined : Number(alcoholMatch[1]),
		producer: textOrUndefined(row["生産者(名称1)"]),
		producerAlt: textOrUndefined(row["生産者(名称2)"]),
		region: {
			country: textOrUndefined(row["生産国"]),
			region: textOrUndefined(row["生産地域(大)"]),
			subregion: textOrUndefined(row["生産地域(中)"]),
			commune: textOrUndefined(row["生産地域(小)"]),
		},
		grapeVarieties,
		impression: textOrUndefined(row["飲んだ感想"]),
		rating: row["評価"] === undefined || row["評価"].trim() === "" ? undefined : Number(row["評価"]),
		tasteStages: {
			volume: textOrUndefined(row["ボリューム"]),
			sweetness: textOrUndefined(row["甘み"]),
			fruitiness: textOrUndefined(row["果実味"]),
			astringency: textOrUndefined(row["渋み"]),
			acidity: textOrUndefined(row["酸味"]),
		},
		aromaDescriptors: textOrUndefined(row["香り"]) === undefined ? undefined : [row["香り"]],
		drankAt: textOrUndefined(row["飲んだ日"]),
		purchasedAt: textOrUndefined(row["買った日"]),
		store: textOrUndefined(row["買った場所"]),
		drankPlace: textOrUndefined(row["飲んだ場所"]),
		memo: textOrUndefined(row["メモ"]),
	}
}

/** 写像 → 検証を通し、成功を前提に検証済み記録と未変換一覧を返す。 */
function validateRow(row: PostsRow): {value: ValidatedRecord; unconverted: {field: string; value: string; reason: string}[]} {
	const result = validateRecordInput(mapPostsRow(row), taxonomy, BASE)
	if (!result.ok) throw new Error(`写像後の検証に失敗: ${JSON.stringify(result.errors)} / row=${JSON.stringify(row)}`)
	return result
}

/** 最小の妥当行（値域テストの土台。個別カラムだけ差し替えて使う）。 */
const BASE_ROW: PostsRow = {"ワイン名(名称1)": "テストワイン", スタイル: "赤ワイン", 評価: "3", 飲んだ日: "2024-01-15"}

describe("posts 写像表の完備（T024）", () => {
	it("35 カラム全てに写像先があり、意図的に落とすカラムが無い", () => {
		// 写像先の対応表（data-model.md）。投稿日時のみインポート層（#123）が recordedAt へ設定する。
		const mapping: Record<(typeof POSTS_COLUMNS)[number], string> = {
			投稿日時: "recordedAt（#123 インポート層）",
			"ワイン名(名称1)": "name",
			"ワイン名(名称2)": "nameAlt",
			ヴィンテージ: "vintage",
			スタイル: "style + color 導出",
			アルコール度数: "alcoholPercent",
			"生産者(名称1)": "producer",
			"生産者(名称2)": "producerAlt",
			生産国: "region.country",
			"生産地域(大)": "region.region",
			"生産地域(中)": "region.subregion",
			"生産地域(小)": "region.commune",
			"品種1(名称1)": "grapeVarieties[0].nameEn",
			"品種1(名称2)": "grapeVarieties[0].nameJa",
			"品種2(名称1)": "grapeVarieties[1].nameEn",
			"品種2(名称2)": "grapeVarieties[1].nameJa",
			"品種3(名称1)": "grapeVarieties[2].nameEn",
			"品種3(名称2)": "grapeVarieties[2].nameJa",
			"品種4(名称1)": "grapeVarieties[3].nameEn",
			"品種4(名称2)": "grapeVarieties[3].nameJa",
			"品種5(名称1)": "grapeVarieties[4].nameEn",
			"品種5(名称2)": "grapeVarieties[4].nameJa",
			飲んだ感想: "impression",
			評価: "rating",
			ボリューム: "tasteStages.volume",
			甘み: "tasteStages.sweetness",
			果実味: "tasteStages.fruitiness",
			渋み: "tasteStages.astringency",
			酸味: "tasteStages.acidity",
			香り: "aromaDescriptors",
			飲んだ日: "drankAt",
			買った日: "purchasedAt",
			買った場所: "store",
			飲んだ場所: "drankPlace",
			メモ: "memo",
		}
		expect(POSTS_COLUMNS).toHaveLength(35)
		expect(Object.keys(mapping).toSorted()).toEqual(POSTS_COLUMNS.toSorted())
	})

	it("ツール契約に recordedAt 入力を開いていない（検証結果に recordedAt が現れない）", () => {
		const {value} = validateRow({...BASE_ROW, 投稿日時: "2024/01/15 21:30"})
		expect(value).not.toHaveProperty("recordedAt")
	})
})

describe("実データ値域の受理（T023）", () => {
	it("スタイル 9 値のうち「不明」以外 8 値が style + color 導出で受理される", () => {
		expect(VINICA_STYLE_LABELS).toHaveLength(9)
		for (const label of VINICA_STYLE_LABELS) {
			if (label === "不明") continue
			const style = STYLE_BY_LABEL.get(label)
			expect(style, label).toBeDefined()
			const {value} = validateRow({...BASE_ROW, スタイル: label})
			expect(value.style).toBe(style)
			expect(value.color).toBe(deriveColorFromStyle(style as WineStyle))
		}
	})

	it("スタイル「不明」は style null となり color 必須で弾かれる（#123 の個別判断に残る境界）", () => {
		const result = validateRecordInput(mapPostsRow({...BASE_ROW, スタイル: "不明"}), taxonomy, BASE)
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.errors.map(e => e.field)).toContain("color")
	})

	it("評価 0〜4.5 の 10 値がすべて受理される", () => {
		expect(VINICA_RATING_LABELS).toHaveLength(10)
		for (const label of VINICA_RATING_LABELS) {
			const {value} = validateRow({...BASE_ROW, 評価: label})
			expect(value.rating).toBe(Number(label))
		}
	})

	it("段階ラベル全値 + 「不明」が白/赤とも受理され、「不明」は未変換にも載らない", () => {
		const axisColumns = {volume: "ボリューム", sweetness: "甘み", fruitiness: "果実味", astringency: "渋み", acidity: "酸味"} as const
		for (const axis of TASTE_STAGE_AXES) {
			// 実データの値域が実装の値域（5 段階 + 不明）と一致すること
			expect([...VINICA_STAGE_LABELS[axis]].toSorted()).toEqual([...STAGE_LABELS[axis], UNKNOWN_STAGE_LABEL].toSorted())
			for (const label of VINICA_STAGE_LABELS[axis]) {
				for (const styleLabel of ["赤ワイン", "白ワイン"]) {
					const {value, unconverted} = validateRow({...BASE_ROW, スタイル: styleLabel, [axisColumns[axis]]: label})
					if (label === UNKNOWN_STAGE_LABEL) {
						expect(unconverted.filter(u => u.field === `tasteStages.${axis}`)).toEqual([])
						expect(value.tasteTerms).toEqual([])
						expect(value.aromaTerms).toEqual([])
					}
				}
			}
		}
	})

	it("香り 75 語が白/赤とも受理され、変換タグか未変換一覧のどちらかに必ず現れる", () => {
		expect(VINICA_AROMA_WORDS).toHaveLength(75)
		for (const word of VINICA_AROMA_WORDS) {
			for (const styleLabel of ["赤ワイン", "白ワイン"]) {
				const {value, unconverted} = validateRow({...BASE_ROW, スタイル: styleLabel, 香り: word})
				const listed = unconverted.some(u => u.field === "aromaDescriptors" && u.value === word)
				// 変換できた語は aromaTerms に 1 件入り、できなかった語は未変換に載る（黙って落ちない）
				expect(value.aromaTerms.length === 1 || listed, `${word} / ${styleLabel}`).toBe(true)
				expect(value.aromaTerms.length === 1 && listed, `${word} / ${styleLabel}`).toBe(false)
			}
		}
	})

	it("品種の英名/日本語名ペア全件が受理される（5 件ずつに分けて検証）", () => {
		expect(VINICA_VARIETY_PAIRS.length).toBeGreaterThan(100)
		for (let i = 0; i < VINICA_VARIETY_PAIRS.length; i += 5) {
			const chunk = VINICA_VARIETY_PAIRS.slice(i, i + 5)
			const row: PostsRow = {...BASE_ROW}
			chunk.forEach((pair, index) => {
				row[`品種${index + 1}(名称1)` as keyof PostsRow] = pair.nameEn
				row[`品種${index + 1}(名称2)` as keyof PostsRow] = pair.nameJa
			})
			const {value} = validateRow(row)
			expect(value.grapeVarieties).toEqual(chunk.map(p => ({nameEn: p.nameEn, nameJa: p.nameJa})))
		}
	})

	it("アルコール度数の実測値全件とヴィンテージ実測年全件が受理される", () => {
		for (const label of VINICA_ALCOHOL_LABELS) {
			const {value} = validateRow({...BASE_ROW, アルコール度数: label})
			expect(value.alcoholPercent).toBe(Number(label.replace("%", "")))
		}
		for (const year of VINICA_VINTAGE_YEARS) {
			const {value} = validateRow({...BASE_ROW, ヴィンテージ: `${year}年`})
			expect(value.vintage).toBe(year)
		}
	})

	it("飲んだ日・買った日の YYYY-MM-DD 形式が受理される", () => {
		const {value} = validateRow({...BASE_ROW, 飲んだ日: "2016-04-17", 買った日: "2016-04-10"})
		expect(value.drankAt).toBe("2016-04-17")
		expect(value.purchasedAt).toBe("2016-04-10")
	})
})

describe("プレースホルダの未入力写像（T023）", () => {
	it("「不明」「年」「%」が値として残らず未入力になる", () => {
		const {value, unconverted} = validateRow({
			...BASE_ROW,
			"ワイン名(名称2)": "不明",
			ヴィンテージ: "年",
			アルコール度数: "%",
			"生産者(名称1)": "不明",
			"生産者(名称2)": "不明",
			ボリューム: "不明",
			甘み: "不明",
			果実味: "不明",
			渋み: "不明",
			酸味: "不明",
		})
		expect(value.nameAlt).toBeNull()
		expect(value.vintage).toBeNull()
		expect(value.alcoholPercent).toBeNull()
		expect(value.producer).toBeNull()
		expect(value.producerAlt).toBeNull()
		expect(value.tasteTerms).toEqual([])
		expect(value.aromaTerms).toEqual([])
		expect(unconverted).toEqual([])
		expect(JSON.stringify(value)).not.toContain("不明")
	})

	it("アルコール度数「不明」も未入力になる", () => {
		const {value} = validateRow({...BASE_ROW, アルコール度数: "不明"})
		expect(value.alcoholPercent).toBeNull()
	})

	it("ワイン名が空の行は name 必須で弾かれる（全項目不明 5 件の除外判断は #123）", () => {
		const result = validateRecordInput(mapPostsRow({...BASE_ROW, "ワイン名(名称1)": ""}), taxonomy, BASE)
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.errors.map(e => e.field)).toContain("name")
	})
})

describe("全カラム入力ありの代表行（T023 / US3 シナリオ 1）", () => {
	it("写像表どおりに変換され、保存形（overall メタデータ）へ落ちる", () => {
		const row: PostsRow = {
			投稿日時: "2024/01/15 21:30",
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
		}
		const {value, unconverted} = validateRow(row)
		expect(value).toMatchObject({
			name: "テスト・キュヴェ",
			nameAlt: "Test Cuvee",
			color: "red",
			style: "red",
			vintage: 2019,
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
			drankAt: "2024-01-15",
			purchasedAt: "2024-01-10",
			store: "テスト酒店",
			drankPlace: "家",
			memo: "テスト用のメモ",
		})
		// 段階表現・香りは JSA タグへ変換され、生値は残らない
		expect(value.tasteTerms.length).toBeGreaterThan(0)
		expect(value.aromaTerms.length).toBeGreaterThan(0)
		expect(unconverted).toEqual([])

		const record: WineRecord = {...value, wineId: "test-id", recordedAt: "2024-01-15T21:30:00.000Z"}
		const upsert = buildOverallUpsert(record)
		expect(upsert.metadata).toMatchObject({
			name: "テスト・キュヴェ",
			style: "red",
			rating: 3.5,
			alcoholPercent: 13.5,
			drankAt: "2024-01-15",
			purchasedAt: "2024-01-10",
			drankPlace: "家",
			impression: "テスト用の感想",
			memo: "テスト用のメモ",
			nameAlt: "Test Cuvee",
			producerAlt: "Test Producer",
			grapeVarieties: [
				{nameEn: "Cabernet Sauvignon", nameJa: "カベルネ・ソーヴィニヨン"},
				{nameEn: "Merlot", nameJa: "メルロー"},
			],
		})
		expect(upsert.data).toContain("テスト・キュヴェ")
	})
})
