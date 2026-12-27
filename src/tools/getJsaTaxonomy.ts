import {FieldReader, type Result} from "../domain/fieldReader.js"
import {EXPRESSION_CATEGORIES, parseWineColor, type ColorTaxonomy, type ExpressionTaxonomy, type WineColor} from "../domain/taxonomy.js"

/** `category` を指定したときは、そのカテゴリのキーだけがある。 */
export interface TaxonomyView extends Partial<ColorTaxonomy> {
	color: WineColor
	version: string
}

export type GetJsaTaxonomyResult = Result<{value: TaxonomyView}>

export function getJsaTaxonomy(input: unknown, taxonomy: ExpressionTaxonomy): GetJsaTaxonomyResult {
	const reader = new FieldReader(input)
	const color = parseWineColor(reader.raw["color"]) ?? reader.fail("color", 'color は "white" または "red" が必須です')
	const category = reader.optional("category", "category は appearance / aroma / taste のいずれかです", raw => EXPRESSION_CATEGORIES.find(c => c === raw) ?? null)
	if (color === null || reader.errors.length > 0) return {ok: false, errors: reader.errors}
	const {version, [color]: all} = taxonomy
	return {ok: true, value: {color, version, ...(category === null ? all : {[category]: all[category]})}}
}
