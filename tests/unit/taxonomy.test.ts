import {describe, it, expect} from "vite-plus/test"
import {EXPRESSION_CATEGORIES, JSA_TAXONOMY, type ExpressionCategory, type WineColor} from "../../src/domain/taxonomy.js"

const termsOf = (color: WineColor, category: ExpressionCategory, name: string): readonly string[] | undefined => JSA_TAXONOMY[color][category].find(s => s.name === name)?.terms

describe("JSA タクソノミー", () => {
	it("用紙からの転記内容が正しい", () => {
		expect(JSA_TAXONOMY.version).toBe("2020.01.11")
		expect(termsOf("white", "appearance", "色調")).toHaveLength(7)
		expect(termsOf("red", "appearance", "色調")).toHaveLength(10)
		expect(termsOf("red", "aroma", "特徴（果実・花・植物）")).toHaveLength(28)
		expect(termsOf("white", "taste", "苦味")).toBeDefined()
		expect(termsOf("red", "taste", "タンニン分")).toBeDefined()
	})

	it("空のカテゴリ・サブカテゴリ・用語が無い", () => {
		for (const color of ["white", "red"] as const) {
			for (const category of EXPRESSION_CATEGORIES) {
				const subcategories = JSA_TAXONOMY[color][category]
				expect(subcategories).not.toHaveLength(0)
				for (const {name, selectCount, terms} of subcategories) {
					expect(name).not.toBe("")
					expect(selectCount).toBeGreaterThan(0)
					expect(terms).not.toHaveLength(0)
					expect(terms).not.toContain("")
				}
			}
		}
	})
})
