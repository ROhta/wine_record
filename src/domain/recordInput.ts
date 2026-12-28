import {convertAromaDescriptors} from "./aromaDictionary.js"
import {decodeBase64Image, isAllowedImageUrl, type DecodedImage} from "./imageInput.js"
import {FieldReader, asRecord, cleanOptionalString, isOmitted, type Result} from "./fieldReader.js"
import {normalizeRegion} from "./region.js"
import {STAGE_LABELS, TASTE_STAGE_AXES, UNKNOWN_STAGE_LABEL, convertTasteStage, type TasteStageAxis} from "./stageConversion.js"
import {parseWineColor, type ExpressionCategory, type ExpressionTaxonomy, type WineColor} from "./taxonomy.js"
import {WINE_STYLE_LIST, deriveColorFromStyle, parseWineStyle, type GrapeVariety, type UnconvertedConversion, type WineRecord} from "./wineRecord.js"

export type ValidatedRecord = Omit<WineRecord, "wineId" | "recordedAt">

/** imageBase64 の検証結果。preview 表示と record 時のアップロードに使う（base64 本体は含めない形で表示する）。 */
export type ValidationResult = Result<{value: ValidatedRecord; unconverted: UnconvertedConversion[]; image: DecodedImage | null}>

function parseDate(raw: unknown): string | null {
	if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
	try {
		return Temporal.PlainDate.from(raw).toString()
	} catch {
		return null
	}
}

function readGrapeVarieties(reader: FieldReader): GrapeVariety[] {
	const items = reader.optional("grapeVarieties", "品種は {nameEn, nameJa} の配列で指定してください", raw => (Array.isArray(raw) ? raw : null)) ?? []
	if (items.length > 5) reader.fail("grapeVarieties", "品種は最大 5 件までです")
	return items.map(item => {
		const {nameEn, nameJa} = asRecord(item)
		const variety = {nameEn: cleanOptionalString(nameEn), nameJa: cleanOptionalString(nameJa)}
		if (variety.nameEn === null && variety.nameJa === null) reader.fail("grapeVarieties", "品種は英名・日本語名の少なくとも一方を指定してください")
		return variety
	})
}

/** 文字列、または {subcategory, term} の配列を読む。後者のサブカテゴリは explicit に入れる。 */
function readTerms(reader: FieldReader, category: ExpressionCategory, taxonomy: ExpressionTaxonomy, color: WineColor | null, explicit?: Set<string>): string[] {
	const field = `${category}Terms`
	const raw = reader.raw[field]
	if (color === null || !Array.isArray(raw)) return []
	const subcategories = taxonomy[color][category]
	const terms = raw.flatMap((item: unknown) => {
		if (typeof item === "string") return [item]
		if (explicit === undefined || typeof item !== "object" || item === null) return []
		const {subcategory, term} = asRecord(item)
		const sub = subcategories.find(s => s.name === subcategory)
		if (sub === undefined || typeof term !== "string" || !sub.terms.includes(term)) {
			reader.fail(field, `構造化形式の味わいタグが不正です（サブカテゴリとその中の用語を指定してください）: ${JSON.stringify(item)}`)
			return []
		}
		explicit.add(sub.name)
		return [term]
	})
	const allowed = new Set(subcategories.flatMap(s => s.terms))
	const unknownTerms = terms.filter(t => !allowed.has(t))
	if (unknownTerms.length > 0) reader.fail(field, `JSA 語彙にない表現: ${unknownTerms.join(", ")}`)
	return terms
}

function readTasteStages(reader: FieldReader): [TasteStageAxis, string][] {
	const raw = asRecord(reader.optional("tasteStages", "段階表現は軸ごとのラベルを持つオブジェクトで指定してください", v => (typeof v === "object" && !Array.isArray(v) ? v : null)))
	for (const key of Object.keys(raw)) {
		if (!Object.hasOwn(STAGE_LABELS, key)) reader.fail("tasteStages", `未知の段階表現の軸です: ${key}`)
	}
	return TASTE_STAGE_AXES.flatMap(axis => {
		const label = raw[axis]
		if (isOmitted(label) || label === UNKNOWN_STAGE_LABEL) return []
		if (typeof label === "string" && STAGE_LABELS[axis].includes(label)) return [[axis, label]]
		reader.fail(`tasteStages.${axis}`, `段階表現の値域外です（${STAGE_LABELS[axis].join(" / ")} / ${UNKNOWN_STAGE_LABEL} のいずれか）: ${String(label)}`)
		return []
	})
}

/** 記録の入力を検証し、保存する形に直す。preview と record の両方が使うので、見せた内容と保存する内容は一致する。 */
export function validateRecordInput(input: unknown, taxonomy: ExpressionTaxonomy, allowedImageBaseUrl: string): ValidationResult {
	const reader = new FieldReader(input)
	const {raw, errors} = reader

	const name = reader.text("name") ?? reader.fail("name", "ワイン名は必須です")
	const style = reader.optional("style", `style は ${WINE_STYLE_LIST} のいずれかです`, parseWineStyle)
	const color = parseWineColor(raw["color"]) ?? (isOmitted(raw["color"]) && style !== null ? deriveColorFromStyle(style) : reader.fail("color", 'color は "white" または "red" が必須です（style 指定時は省略可）'))
	const vintage = reader.vintage()

	const explicitTaste = new Set<string>()
	const terms = {
		appearance: readTerms(reader, "appearance", taxonomy, color),
		aroma: readTerms(reader, "aroma", taxonomy, color),
		taste: readTerms(reader, "taste", taxonomy, color, explicitTaste),
	}

	const grapeVarieties = readGrapeVarieties(reader)
	const rating = reader.optional("rating", "評価は 0〜5 の 0.5 刻みで指定してください", v => (typeof v === "number" && v >= 0 && v <= 5 && Number.isInteger(v * 2) ? v : null))
	const alcoholPercent = reader.optional("alcoholPercent", "アルコール度数は 0 超 100 以下の数値で指定してください", v => (typeof v === "number" && v > 0 && v <= 100 ? v : null))
	const drankAt = reader.optional("drankAt", "飲んだ日は YYYY-MM-DD 形式の実在する日付で指定してください", parseDate)
	const purchasedAt = reader.optional("purchasedAt", "買った日は YYYY-MM-DD 形式の実在する日付で指定してください", parseDate)
	const stages = readTasteStages(reader)
	const aromaDescriptors = reader.optional("aromaDescriptors", "香りの自由記述は文字列の配列で指定してください", v => (Array.isArray(v) && v.every(x => typeof x === "string") ? v : null)) ?? []
	const imageUrl = reader.optional("imageUrl", "許可された画像ストレージの https URL のみ指定できます", v => (typeof v === "string" && isAllowedImageUrl(v, allowedImageBaseUrl) ? v : null))
	let image: DecodedImage | null = null
	if (!isOmitted(raw["imageBase64"])) {
		if (!isOmitted(raw["imageUrl"])) {
			reader.fail("imageBase64", "imageUrl と imageBase64 は同時指定できません")
		} else {
			const decoded = decodeBase64Image(raw["imageBase64"])
			if (decoded.ok) image = decoded
			else errors.push(...decoded.errors)
		}
	}

	if (errors.length > 0 || name === null || color === null) return {ok: false, errors}

	const aroma = convertAromaDescriptors(aromaDescriptors, color)
	const unconverted: UnconvertedConversion[] = []
	for (const [axis, label] of stages) {
		const target = convertTasteStage(axis, label, color)
		if (target !== null && terms[target.category].includes(target.term)) continue
		// 同じサブカテゴリの味わいが明示されていれば、そちらを優先する
		if (target === null || explicitTaste.has(target.subcategory)) {
			unconverted.push({field: `tasteStages.${axis}`, value: label, reason: target === null ? "no-mapping" : "superseded-by-explicit"})
		} else {
			terms[target.category].push(target.term)
		}
	}
	unconverted.push(...aroma.unconverted)

	return {
		ok: true,
		unconverted,
		image,
		value: {
			name,
			color,
			producer: reader.text("producer"),
			region: normalizeRegion(raw["region"]),
			vintage,
			importer: reader.text("importer"),
			store: reader.text("store"),
			appearanceTerms: terms.appearance,
			aromaTerms: [...terms.aroma, ...aroma.terms.filter(t => !terms.aroma.includes(t))],
			tasteTerms: terms.taste,
			imageUrl,
			style,
			grapeVarieties,
			rating,
			alcoholPercent,
			drankAt,
			purchasedAt,
			drankPlace: reader.text("drankPlace"),
			impression: reader.text("impression"),
			memo: reader.text("memo"),
			nameAlt: reader.text("nameAlt"),
			producerAlt: reader.text("producerAlt"),
		},
	}
}
