import {regionToParts} from "../domain/region.js"
import {EXPRESSION_CATEGORIES, type ExpressionCategory} from "../domain/taxonomy.js"
import {WINE_STYLE_LABELS, type WineRecord} from "../domain/wineRecord.js"
import type {UpsertItem} from "./vectorStore.js"

/** ベクトル化するテキスト。評価・度数・日付は意味の近さにならないため含めない。 */
export function buildOverallText(r: WineRecord): string {
	return [r.name, r.nameAlt, r.producer, r.producerAlt, ...regionToParts(r.region), r.style && WINE_STYLE_LABELS[r.style], ...r.grapeVarieties.flatMap(v => [v.nameEn, v.nameJa]), r.drankPlace, r.impression, r.memo, ...r.appearanceTerms, ...r.aromaTerms, ...r.tasteTerms].filter(x => x !== null).join(" ")
}

/** 産地は階層を平坦化して metadata に入れる（`region` キーは地方名になる）。 */
export function buildOverallUpsert(r: WineRecord): UpsertItem {
	const {wineId, region, ...rest} = r
	return {id: wineId, data: buildOverallText(r), metadata: {...rest, ...region}}
}

/** 表現が空の観点は含めない。 */
export function buildAspectUpserts(r: WineRecord): {namespace: ExpressionCategory; item: UpsertItem}[] {
	return EXPRESSION_CATEGORIES.filter(c => r[`${c}Terms`].length > 0).map(namespace => ({
		namespace,
		item: {id: r.wineId, data: r[`${namespace}Terms`].join(" "), metadata: {wineId: r.wineId}},
	}))
}
