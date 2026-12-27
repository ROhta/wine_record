import type {ExpressionTaxonomy} from "../domain/taxonomy.js"
import {validateRecordInput, type FieldError, type ValidatedRecord} from "../domain/recordInput.js"

/** preview_record の依存。検証・正規化に必要なものだけ（保存しないので store/ID は不要）。 */
export interface PreviewRecordDeps {
	taxonomy: ExpressionTaxonomy
	/** 許可するラベル画像 URL の接頭辞（自ストレージ公開ベース URL）。 */
	allowedImageBaseUrl: string
}

/**
 * preview_record が公開する形。spec 006 Phase 1 はツール契約に触れず挙動不変が
 * 受け入れ条件のため、拡張フィールド（style 等 11 項目）は含めない。
 * 拡張項目の preview 公開は Phase 2（T012）で行う。
 */
export type PreviewRecord = Omit<ValidatedRecord, "style" | "grapeVarieties" | "rating" | "alcoholPercent" | "drankAt" | "purchasedAt" | "drankPlace" | "impression" | "memo" | "nameAlt" | "producerAlt">

export type PreviewRecordResult = {ok: true; preview: PreviewRecord} | {ok: false; errors: FieldError[]}

/**
 * preview_record ツールのハンドラを生成する（読み取り専用）。
 * record_wine と同じ `validateRecordInput` を通すため、「プレビューした正規化結果」＝
 * 「実際に保存される内容」が一致する（検証ロジックを二重化しない）。保存はしない。
 */
export function createPreviewRecord(deps: PreviewRecordDeps) {
	return function previewRecord(input: unknown): PreviewRecordResult {
		const validated = validateRecordInput(input, deps.taxonomy, deps.allowedImageBaseUrl)
		if (!validated.ok) {
			return {ok: false, errors: validated.errors}
		}
		const v = validated.value
		return {
			ok: true,
			preview: {
				name: v.name,
				color: v.color,
				producer: v.producer,
				region: v.region,
				vintage: v.vintage,
				importer: v.importer,
				store: v.store,
				appearanceTerms: v.appearanceTerms,
				aromaTerms: v.aromaTerms,
				tasteTerms: v.tasteTerms,
				imageUrl: v.imageUrl,
			},
		}
	}
}
