import type {WineRecord} from "../domain/wineRecord.js"
import {WINE_STYLE_LABELS} from "../domain/wineRecord.js"
import {regionToParts} from "../domain/region.js"
import type {Namespace, UpsertItem} from "./vectorStore.js"

/** 観点別 namespace（overall を除く）。 */
type AspectNamespace = Exclude<Namespace, "overall">

/**
 * `overall` namespace 用の結合テキスト。埋め込みモデルでベクトル化される。
 * 名前・別表記・生産者・別表記・産地・スタイル日本語ラベル・品種英名/日本語名・
 * 飲んだ場所・感想・メモ・全表現タグを含む（spec 006 D6）。
 * 評価・アルコール度数・日付は意味的近さにならないため含めない。
 */
export function buildOverallText(r: WineRecord): string {
	const parts: (string | null)[] = [r.name, r.nameAlt, r.producer, r.producerAlt, ...regionToParts(r.region), r.style === null ? null : WINE_STYLE_LABELS[r.style], ...r.grapeVarieties.flatMap(v => [v.nameEn, v.nameJa]), r.drankPlace, r.impression, r.memo, ...r.appearanceTerms, ...r.aromaTerms, ...r.tasteTerms]
	return parts.filter((x): x is string => typeof x === "string" && x.trim() !== "").join(" ")
}

/**
 * WineRecord を `overall` namespace の upsert アイテムに変換する。
 * 産地は階層を平坦化して metadata に持たせる（後続の構造的近接検索の前提）。
 * 拡張項目（spec 006）は同名キーで格納し、品種はオブジェクト配列のまま持つ（D5）。
 */
export function buildOverallUpsert(r: WineRecord): UpsertItem {
	return {
		id: r.wineId,
		data: buildOverallText(r),
		metadata: {
			name: r.name,
			color: r.color,
			producer: r.producer,
			country: r.region.country,
			region: r.region.region,
			subregion: r.region.subregion,
			commune: r.region.commune,
			vintage: r.vintage,
			importer: r.importer,
			store: r.store,
			appearanceTerms: r.appearanceTerms,
			aromaTerms: r.aromaTerms,
			tasteTerms: r.tasteTerms,
			imageUrl: r.imageUrl,
			recordedAt: r.recordedAt,
			style: r.style,
			grapeVarieties: r.grapeVarieties,
			rating: r.rating,
			alcoholPercent: r.alcoholPercent,
			drankAt: r.drankAt,
			purchasedAt: r.purchasedAt,
			drankPlace: r.drankPlace,
			impression: r.impression,
			memo: r.memo,
			nameAlt: r.nameAlt,
			producerAlt: r.producerAlt,
		},
	}
}

/** 観点別 namespace の一覧。各 namespace `X` は記録の `${X}Terms` フィールドを格納する。 */
const ASPECT_NAMESPACES = ["appearance", "aroma", "taste"] as const satisfies readonly AspectNamespace[]

/**
 * 観点別 namespace（appearance/aroma/taste）の upsert アイテムを構築する。
 * 各アイテムの id は wineId、metadata は `{ wineId }` のみ（観点別は検索時に `overall` から
 * `fetch(ids)` でハイドレートする前提・原則 IV）。data は選択タームの結合テキスト。
 * 表現が空のカテゴリはスキップする（空テキストの埋め込みを避ける）。
 */
export function buildAspectUpserts(r: WineRecord): {namespace: AspectNamespace; item: UpsertItem}[] {
	const items: {namespace: AspectNamespace; item: UpsertItem}[] = []
	for (const namespace of ASPECT_NAMESPACES) {
		const terms = r[`${namespace}Terms`]
		if (terms.length === 0) continue
		items.push({
			namespace,
			item: {id: r.wineId, data: terms.join(" "), metadata: {wineId: r.wineId}},
		})
	}
	return items
}
