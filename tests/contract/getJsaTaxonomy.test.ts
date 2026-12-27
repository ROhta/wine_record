import {describe, it, expect} from "vite-plus/test"
import type {ExpressionTaxonomy} from "../../src/domain/taxonomy.js"
import {makeServerDeps} from "../fixtures/deps.js"
import {connectClient, textOf} from "../fixtures/mcp.js"

const taxonomy: ExpressionTaxonomy = {
	version: "2020.01.11",
	white: {
		appearance: [{name: "清澄度", selectCount: 1, terms: ["澄んだ", "濁った"]}],
		aroma: [{name: "第一印象", selectCount: 2, terms: ["閉じている", "華やか"]}],
		taste: [{name: "アタック", selectCount: 1, terms: ["軽い"]}],
	},
	red: {
		appearance: [{name: "清澄度", selectCount: 1, terms: ["澄んだ"]}],
		aroma: [{name: "第一印象", selectCount: 1, terms: ["閉じている"]}],
		taste: [{name: "タンニン分", selectCount: 1, terms: ["緻密"]}],
	},
}

const call = async (args: Record<string, unknown>) => (await connectClient(makeServerDeps(taxonomy).deps)).callTool({name: "get_jsa_taxonomy", arguments: args})

describe("get_jsa_taxonomy 契約", () => {
	it("color=white で白の 3 カテゴリを返し、テキストにも用語を並べる", async () => {
		const res = await call({color: "white"})
		expect(res.structuredContent).toEqual({color: "white", version: "2020.01.11", ...taxonomy.white})
		expect(textOf(res)).toContain("- 第一印象（目安 2 個）: 閉じている / 華やか")
	})

	it("category 指定で該当カテゴリのみ返す", async () => {
		const res = await call({color: "red", category: "taste"})
		expect(res.structuredContent).toEqual({color: "red", version: "2020.01.11", taste: taxonomy.red.taste})
	})

	it.each([
		[{color: "rose"}, "color"],
		[{color: "white", category: "bouquet"}, "category"],
	])("%o は %s のエラーを返す", async (args, field) => {
		expect(await call(args)).toMatchObject({isError: true, structuredContent: {errors: [{field}]}})
	})
})
