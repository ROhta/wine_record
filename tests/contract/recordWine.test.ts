import {describe, it, expect, vi} from "vite-plus/test"
import {createRecordWine} from "../../src/tools/recordWine.js"
import {makeRecordWineDeps, makeServerDeps} from "../fixtures/deps.js"
import {connectClient, textOf} from "../fixtures/mcp.js"
import {makeFakeStore} from "../fixtures/vectorStore.js"

const args = {name: "Chablis", color: "white", vintage: "2020", appearanceTerms: ["澄んだ"], aromaTerms: ["閉じている"], tasteTerms: ["軽い"]}

describe("record_wine 契約", () => {
	it("wineId/recordedAt を返し、overall の後に観点別の namespace へ書く", async () => {
		const {deps, upserts} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "record_wine", arguments: args})
		expect(res.isError).toBeFalsy()
		expect(res.structuredContent).toEqual({wineId: "wine-123", recordedAt: "2026-06-18T00:00:00.000Z"})
		expect(upserts.map(u => [u.namespace, u.item.id])).toEqual(["overall", "appearance", "aroma", "taste"].map(namespace => [namespace, "wine-123"]))
	})

	it("不正な入力は構造化されたエラーを返し、保存しない", async () => {
		const {deps, upserts} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "record_wine", arguments: {color: "white"}})
		expect(res).toMatchObject({isError: true, structuredContent: {errors: [{field: "name"}]}})
		expect(textOf(res)).toBe("name: ワイン名は必須です")
		expect(upserts).toHaveLength(0)
	})

	it("観点別の書き込みが失敗しても、overall に書けていれば記録は成立し、警告を出す", async () => {
		const {store, upserts} = makeFakeStore()
		const upsert: typeof store.upsert = (namespace, item) => (namespace === "overall" ? store.upsert(namespace, item) : Promise.reject(new Error("aspect namespace down")))
		using warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const result = await createRecordWine(makeRecordWineDeps({...store, upsert}))(args)
		expect(result.ok).toBe(true)
		expect(upserts.map(u => u.namespace)).toEqual(["overall"])
		expect(warn).toHaveBeenCalledTimes(3)
	})
})
