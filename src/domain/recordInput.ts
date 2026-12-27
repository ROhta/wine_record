import type {ExpressionTaxonomy, ExpressionCategory, WineColor} from "./taxonomy.js"
import {parseWineColor} from "./taxonomy.js"
import type {RegionPath} from "./region.js"
import type {GrapeVariety, UnconvertedConversion, Vintage, WineStyle} from "./wineRecord.js"
import {deriveColorFromStyle, parseWineStyle} from "./wineRecord.js"
import {normalizeVintage} from "./vintage.js"
import {normalizeRegion, cleanOptionalString, asRecord} from "./region.js"
import {STAGE_LABELS, TASTE_STAGE_AXES, UNKNOWN_STAGE_LABEL, convertTasteStage} from "./stageConversion.js"
import type {TasteStageAxis} from "./stageConversion.js"
import {convertAromaDescriptors} from "./aromaDictionary.js"

/** フィールド単位の検証エラー（LLM が修正提示できるよう構造化）。 */
export interface FieldError {
	field: string
	message: string
}

/** 検証・正規化済みの記録（wineId/recordedAt はツール側で付与）。 */
export interface ValidatedRecord {
	name: string
	color: WineColor
	producer: string | null
	region: RegionPath
	vintage: Vintage
	importer: string | null
	store: string | null
	appearanceTerms: string[]
	aromaTerms: string[]
	tasteTerms: string[]
	imageUrl: string | null
	// spec 006 拡張フィールド（すべて任意入力。未入力は null、品種のみ空配列）
	style: WineStyle | null
	grapeVarieties: GrapeVariety[]
	rating: number | null
	alcoholPercent: number | null
	drankAt: string | null
	purchasedAt: string | null
	drankPlace: string | null
	impression: string | null
	memo: string | null
	nameAlt: string | null
	producerAlt: string | null
}

/**
 * 検証結果。成功時は保存内容に加え、段階表現・香り自由記述のうち
 * JSA 語彙へ変換できなかったものの一覧を返す（preview 提示用。D7）。
 */
export type ValidationResult = {ok: true; value: ValidatedRecord; unconverted: UnconvertedConversion[]} | {ok: false; errors: FieldError[]}

/** ある色・カテゴリで許可される全用語の集合（サブカテゴリ横断）。 */
function collectAllowedTerms(taxonomy: ExpressionTaxonomy, color: WineColor, category: ExpressionCategory): Set<string> {
	const set = new Set<string>()
	for (const sub of taxonomy[color][category]) {
		for (const term of sub.terms) set.add(term)
	}
	return set
}

function asStringArray(v: unknown): string[] {
	if (!Array.isArray(v)) return []
	return v.filter((x): x is string => typeof x === "string")
}

/** 未入力として扱う値か（null / undefined / 空文字列）。 */
function isOmitted(v: unknown): boolean {
	return v === null || v === undefined || v === ""
}

/**
 * imageUrl が許可された自ストレージの https URL かを検証する。
 * 単純な前方一致だと `https://img.example.com.evil.com/x.jpg` を誤許可するため、
 * URL としてパースし「ホスト完全一致」＋「パス境界」で判定する。
 */
function isAllowedImageUrl(rawUrl: string, allowedBaseUrl: string): boolean {
	let url: URL
	let base: URL
	try {
		url = new URL(rawUrl)
		base = new URL(allowedBaseUrl)
	} catch {
		return false
	}
	if (url.protocol !== "https:") return false
	if (url.host !== base.host) return false
	const basePath = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`
	const urlPath = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`
	return urlPath.startsWith(basePath)
}

/** YYYY-MM-DD 形式かつ実在する日付か（うるう年含め Date の往復で判定）。 */
function isRealDateString(v: string): boolean {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
	if (m === null) return false
	const [, y, mo, d] = m
	const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)))
	return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(mo) - 1 && date.getUTCDate() === Number(d)
}

/** 拡張項目の日付フィールドを検証する。不正ならエラーを積んで null を返す。 */
function validateDateField(obj: Record<string, unknown>, field: "drankAt" | "purchasedAt", label: string, errors: FieldError[]): string | null {
	const raw = obj[field]
	if (isOmitted(raw)) return null
	if (typeof raw === "string" && isRealDateString(raw)) return raw
	errors.push({field, message: `${label}は YYYY-MM-DD 形式の実在する日付で指定してください`})
	return null
}

/** 品種リストを検証・正規化する（最大 5 件、各要素は英名・日本語名の少なくとも一方が非空）。 */
function validateGrapeVarieties(raw: unknown, errors: FieldError[]): GrapeVariety[] {
	if (isOmitted(raw)) return []
	if (!Array.isArray(raw)) {
		errors.push({field: "grapeVarieties", message: "品種は {nameEn, nameJa} の配列で指定してください"})
		return []
	}
	if (raw.length > 5) {
		errors.push({field: "grapeVarieties", message: "品種は最大 5 件までです"})
	}
	const varieties: GrapeVariety[] = []
	for (const item of raw) {
		const pair = asRecord(item)
		const variety: GrapeVariety = {nameEn: cleanOptionalString(pair["nameEn"]), nameJa: cleanOptionalString(pair["nameJa"])}
		if (variety.nameEn === null && variety.nameJa === null) {
			errors.push({field: "grapeVarieties", message: "品種は英名・日本語名の少なくとも一方を指定してください"})
		} else {
			varieties.push(variety)
		}
	}
	return varieties
}

/**
 * 明示 tasteTerms を検証して文字列へ平坦化する。
 * 従来形式の文字列に加え、構造化形式 {subcategory, term} を受け付ける（contracts 共通規則）。
 * 構造化形式で特定できたサブカテゴリ集合を併せて返す（変換抑制の判定に使う）。
 * 従来形式の曖昧なタグ（複数サブカテゴリに属する文字列）はサブカテゴリを特定しない。
 */
function validateTasteTerms(raw: unknown, taxonomy: ExpressionTaxonomy, color: WineColor | null, errors: FieldError[]): {terms: string[]; explicitSubcategories: Set<string>} {
	const terms: string[] = []
	const explicitSubcategories = new Set<string>()
	if (!Array.isArray(raw)) return {terms, explicitSubcategories}
	const allowed = color === null ? null : collectAllowedTerms(taxonomy, color, "taste")
	const unknownTerms: string[] = []
	for (const item of raw) {
		if (typeof item === "string") {
			terms.push(item)
			if (allowed !== null && !allowed.has(item)) unknownTerms.push(item)
			continue
		}
		if (typeof item === "object" && item !== null) {
			const {subcategory, term} = item as {subcategory?: unknown; term?: unknown}
			if (color === null) {
				// color 不正時は語彙照合をスキップする（従来セマンティクス）。平坦化のみ行う。
				if (typeof term === "string") terms.push(term)
				continue
			}
			const sub = taxonomy[color].taste.find(s => s.name === subcategory)
			if (sub === undefined || typeof term !== "string" || !sub.terms.includes(term)) {
				errors.push({
					field: "tasteTerms",
					message: `構造化形式の味わいタグが不正です（サブカテゴリとその中の用語を指定してください）: ${JSON.stringify(item)}`,
				})
				continue
			}
			terms.push(term)
			explicitSubcategories.add(sub.name)
		}
		// 文字列でもオブジェクトでもない要素は従来どおり無視する
	}
	if (unknownTerms.length > 0) {
		errors.push({field: "tasteTerms", message: `JSA 語彙にない表現: ${unknownTerms.join(", ")}`})
	}
	return {terms, explicitSubcategories}
}

/**
 * 段階表現入力を検証し、軸 → ラベルの対応を返す。
 * 値域外ラベル・未知の軸は項目エラー（黙って落とさない）。「不明」は未入力として除く。
 */
function validateTasteStages(raw: unknown, errors: FieldError[]): Partial<Record<TasteStageAxis, string>> {
	const stages: Partial<Record<TasteStageAxis, string>> = {}
	if (isOmitted(raw)) return stages
	if (typeof raw !== "object" || Array.isArray(raw)) {
		errors.push({field: "tasteStages", message: "段階表現は軸ごとのラベルを持つオブジェクトで指定してください"})
		return stages
	}
	const obj = raw as Record<string, unknown>
	for (const key of Object.keys(obj)) {
		if (!(TASTE_STAGE_AXES as readonly string[]).includes(key)) {
			errors.push({field: "tasteStages", message: `未知の段階表現の軸です: ${key}`})
		}
	}
	for (const axis of TASTE_STAGE_AXES) {
		const label = obj[axis]
		if (isOmitted(label)) continue
		if (typeof label !== "string" || (label !== UNKNOWN_STAGE_LABEL && !STAGE_LABELS[axis].includes(label))) {
			errors.push({
				field: `tasteStages.${axis}`,
				message: `段階表現の値域外です（${STAGE_LABELS[axis].join(" / ")} / ${UNKNOWN_STAGE_LABEL} のいずれか）: ${String(label)}`,
			})
			continue
		}
		if (label !== UNKNOWN_STAGE_LABEL) stages[axis] = label
	}
	return stages
}

/** 香り自由記述入力を検証する（文字列配列。各要素内のカンマ区切りは変換側で分解）。 */
function validateAromaDescriptors(raw: unknown, errors: FieldError[]): string[] {
	if (isOmitted(raw)) return []
	if (!Array.isArray(raw) || raw.some(x => typeof x !== "string")) {
		errors.push({field: "aromaDescriptors", message: "香りの自由記述は文字列の配列で指定してください"})
		return []
	}
	return raw as string[]
}

/**
 * record_wine の入力（型不定）を検証・正規化する。
 * 最初のエラーで止めず、全フィールドのエラーを収集して返す（contract 準拠）。
 * 段階表現・香り自由記述の JSA 変換とマージもここで一本化し、
 * preview と record で「保存される内容」が一致することを担保する（D7）。
 *
 * @param taxonomy JSA タクソノミー（語彙照合に使用）
 * @param allowedImageBaseUrl 許可するラベル画像 URL の接頭辞（自ストレージの公開ベース URL）
 */
export function validateRecordInput(input: unknown, taxonomy: ExpressionTaxonomy, allowedImageBaseUrl: string): ValidationResult {
	const errors: FieldError[] = []
	const obj = asRecord(input)

	const name = cleanOptionalString(obj["name"])
	if (name === null) errors.push({field: "name", message: "ワイン名は必須です"})

	// style（任意 enum）と color（必須。省略時は style から導出、明示優先。D1）
	let style: WineStyle | null = null
	if (!isOmitted(obj["style"])) {
		style = parseWineStyle(obj["style"])
		if (style === null) {
			errors.push({field: "style", message: "style は red / white / rose / sparkling-white / sparkling-rose / sparkling-red / fortified / flavored のいずれかです"})
		}
	}
	let color = parseWineColor(obj["color"])
	if (color === null && isOmitted(obj["color"]) && style !== null) {
		color = deriveColorFromStyle(style)
	}
	if (color === null) {
		errors.push({field: "color", message: 'color は "white" または "red" が必須です（style 指定時は省略可）'})
	}

	let vintage: Vintage = null
	try {
		vintage = normalizeVintage(obj["vintage"])
	} catch (e) {
		errors.push({
			field: "vintage",
			message: e instanceof Error ? e.message : "不正なヴィンテージです",
		})
	}

	// 明示指定の表現タグ（語彙照合。color 不正時はスキップする従来セマンティクス）
	const terms: Record<ExpressionCategory, string[]> = {appearance: [], aroma: [], taste: []}
	for (const category of ["appearance", "aroma"] as const) {
		const field = `${category}Terms` as const
		const arr = asStringArray(obj[field])
		terms[category] = arr
		if (color !== null) {
			const allowed = collectAllowedTerms(taxonomy, color, category)
			const unknownTerms = arr.filter(t => !allowed.has(t))
			if (unknownTerms.length > 0) {
				errors.push({field, message: `JSA 語彙にない表現: ${unknownTerms.join(", ")}`})
			}
		}
	}
	const taste = validateTasteTerms(obj["tasteTerms"], taxonomy, color, errors)
	terms.taste = taste.terms

	// 拡張項目の検証（data-model.md の検証規則どおり。日付の前後関係は検証しない）
	const grapeVarieties = validateGrapeVarieties(obj["grapeVarieties"], errors)

	let rating: number | null = null
	if (!isOmitted(obj["rating"])) {
		const raw = obj["rating"]
		if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= 5 && Number.isInteger(raw * 2)) {
			rating = raw
		} else {
			errors.push({field: "rating", message: "評価は 0〜5 の 0.5 刻みで指定してください"})
		}
	}

	let alcoholPercent: number | null = null
	if (!isOmitted(obj["alcoholPercent"])) {
		const raw = obj["alcoholPercent"]
		if (typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw <= 100) {
			alcoholPercent = raw
		} else {
			errors.push({field: "alcoholPercent", message: "アルコール度数は 0 超 100 以下の数値で指定してください"})
		}
	}

	const drankAt = validateDateField(obj, "drankAt", "飲んだ日", errors)
	const purchasedAt = validateDateField(obj, "purchasedAt", "買った日", errors)

	// 変換入力の検証
	const stages = validateTasteStages(obj["tasteStages"], errors)
	const aromaDescriptors = validateAromaDescriptors(obj["aromaDescriptors"], errors)

	let imageUrl: string | null = null
	const imgRaw = obj["imageUrl"]
	if (imgRaw !== null && imgRaw !== undefined && imgRaw !== "") {
		if (typeof imgRaw === "string" && isAllowedImageUrl(imgRaw, allowedImageBaseUrl)) {
			imageUrl = imgRaw
		} else {
			errors.push({
				field: "imageUrl",
				message: "許可された画像ストレージの https URL のみ指定できます",
			})
		}
	}

	if (errors.length > 0 || name === null || color === null) {
		// name/color が null の場合は必ず errors に入っている
		return {ok: false, errors}
	}

	// 段階表現・香り自由記述の変換とマージ（D2〜D4）。
	// 明示タグを先頭に保ち、変換タグは重複排除して末尾へ追加する。
	// selectCount による切り捨てはしない。
	const unconverted: UnconvertedConversion[] = []
	const mergeTerm = (category: ExpressionCategory, term: string): void => {
		if (!terms[category].includes(term)) terms[category].push(term)
	}
	for (const axis of TASTE_STAGE_AXES) {
		const label = stages[axis]
		if (label === undefined) continue
		const result = convertTasteStage(axis, label, color)
		if (result.status === "unconverted") {
			unconverted.push({field: `tasteStages.${axis}`, value: label, reason: result.reason})
		} else if (result.status === "converted") {
			if (terms[result.category].includes(result.term)) {
				// 明示タグと同一なら重複排除で吸収し、未変換に載せない（contracts 共通規則）
			} else if (result.category === "taste" && taste.explicitSubcategories.has(result.subcategory)) {
				// 味わいはサブカテゴリ単位で明示指定を優先する（D4）
				unconverted.push({field: `tasteStages.${axis}`, value: label, reason: "superseded-by-explicit"})
			} else {
				mergeTerm(result.category, result.term)
			}
		}
	}
	const aroma = convertAromaDescriptors(aromaDescriptors, color)
	for (const term of aroma.terms) mergeTerm("aroma", term)
	unconverted.push(...aroma.unconverted)

	return {
		ok: true,
		unconverted,
		value: {
			name,
			color,
			producer: cleanOptionalString(obj["producer"]),
			region: normalizeRegion(obj["region"]),
			vintage,
			importer: cleanOptionalString(obj["importer"]),
			store: cleanOptionalString(obj["store"]),
			appearanceTerms: terms.appearance,
			aromaTerms: terms.aroma,
			tasteTerms: terms.taste,
			imageUrl,
			style,
			grapeVarieties,
			rating,
			alcoholPercent,
			drankAt,
			purchasedAt,
			drankPlace: cleanOptionalString(obj["drankPlace"]),
			impression: cleanOptionalString(obj["impression"]),
			memo: cleanOptionalString(obj["memo"]),
			nameAlt: cleanOptionalString(obj["nameAlt"]),
			producerAlt: cleanOptionalString(obj["producerAlt"]),
		},
	}
}
