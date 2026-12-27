import {describe, it, expect} from "vite-plus/test"
import {makeServerDeps} from "../fixtures/deps.js"
import {connectClient} from "../fixtures/mcp.js"

describe("preview_record 契約", () => {
	it("preview_record がツール一覧に登録されている", async () => {
		const {deps} = makeServerDeps()
		const client = await connectClient(deps)
		const list = await client.listTools()
		expect(list.tools.map(t => t.name)).toContain("preview_record")
	})

	it("正規化した「保存される内容」を structuredContent.preview で返し、保存しない", async () => {
		const {deps, upserts} = makeServerDeps()
		const client = await connectClient(deps)
		const res = await client.callTool({
			name: "preview_record",
			arguments: {
				name: "シャブリ",
				color: "white",
				vintage: 2020,
				region: {country: "フランス"},
			},
		})
		expect(res.isError).toBeFalsy()
		const sc = res.structuredContent as {
			preview: {
				name: string
				color: string
				vintage: number | string | null
				region: {country: string | null}
			}
		}
		expect(sc.preview.name).toBe("シャブリ")
		expect(sc.preview.color).toBe("white")
		expect(sc.preview.vintage).toBe(2020)
		expect(sc.preview.region.country).toBe("フランス")
		// spec 006 Phase 2（T012）: preview の公開形に拡張フィールド 11 項目を含む
		expect(Object.keys(sc.preview).sort()).toEqual(
			[
				"name",
				"color",
				"producer",
				"region",
				"vintage",
				"importer",
				"store",
				"appearanceTerms",
				"aromaTerms",
				"tasteTerms",
				"imageUrl",
				"style",
				"grapeVarieties",
				"rating",
				"alcoholPercent",
				"drankAt",
				"purchasedAt",
				"drankPlace",
				"impression",
				"memo",
				"nameAlt",
				"producerAlt",
			].sort(),
		)
		expect(upserts).toHaveLength(0) // 読み取り専用＝副作用なし
	})

	it("name/color 欠落はフィールド別エラーを返し、保存しない", async () => {
		const {deps, upserts} = makeServerDeps()
		const client = await connectClient(deps)
		const res = await client.callTool({name: "preview_record", arguments: {vintage: "NV"}})
		expect(res.isError).toBe(true)
		const sc = res.structuredContent as {errors: {field: string}[]}
		const fields = sc.errors.map(e => e.field)
		expect(fields).toContain("name")
		expect(fields).toContain("color")
		expect(upserts).toHaveLength(0)
	})
})

/**
 * spec 006 T009: preview の未変換一覧提示と、record_wine 応答形の不変・
 * preview と保存内容の一致（quickstart 3、D7）。
 */
describe("preview_record 拡張契約（spec 006）", () => {
	const extendedArgs = {
		name: "ロゼワイン",
		style: "rose",
		grapeVarieties: [{nameEn: "Grenache", nameJa: "グルナッシュ"}],
		rating: 4.5,
		drankPlace: "アカデミーデュバン",
		tasteStages: {fruitiness: "普通", astringency: "控えめ"},
		aromaDescriptors: ["Lemon", "UnknownWord"],
	}

	it("preview 結果に拡張項目と unconverted（field / value / reason）が含まれ、テキストにも未変換が示される", async () => {
		const {deps, upserts} = makeServerDeps()
		const client = await connectClient(deps)
		const res = await client.callTool({name: "preview_record", arguments: extendedArgs})
		expect(res.isError).toBeFalsy()
		const sc = res.structuredContent as {
			preview: {color: string; style: string; rating: number; tasteTerms: string[]}
			unconverted: {field: string; value: string; reason: string}[]
		}
		expect(sc.preview.color).toBe("red") // style rose から導出
		expect(sc.preview.style).toBe("rose")
		expect(sc.preview.rating).toBe(4.5)
		expect(sc.preview.tasteTerms).toContain("溶け込んだ")
		expect(sc.unconverted).toEqual(
			expect.arrayContaining([
				{field: "tasteStages.fruitiness", value: "普通", reason: "no-mapping"},
				{field: "aromaDescriptors", value: "Lemon", reason: "no-mapping"},
				{field: "aromaDescriptors", value: "UnknownWord", reason: "no-mapping"},
			]),
		)
		const text = (res.content as {type: string; text: string}[]).map(c => c.text).join("\n")
		expect(text).toContain("未変換")
		expect(text).toContain("UnknownWord")
		expect(upserts).toHaveLength(0)
	})

	it("record_wine の成功応答形は {wineId, recordedAt} のまま不変で、保存内容が preview と一致する", async () => {
		const {deps, upserts} = makeServerDeps()
		const client = await connectClient(deps)
		const previewRes = await client.callTool({name: "preview_record", arguments: extendedArgs})
		const preview = (previewRes.structuredContent as {preview: Record<string, unknown>}).preview

		const res = await client.callTool({name: "record_wine", arguments: extendedArgs})
		expect(res.isError).toBeFalsy()
		const sc = res.structuredContent as Record<string, unknown>
		expect(Object.keys(sc).sort()).toEqual(["recordedAt", "wineId"])

		const overall = upserts.find(u => u.namespace === "overall")
		expect(overall).toBeDefined()
		// preview で提示した保存内容（拡張項目・変換後タグ）がそのまま overall メタデータに入る
		for (const key of ["name", "color", "style", "grapeVarieties", "rating", "drankPlace", "tasteTerms", "aromaTerms"] as const) {
			expect(overall?.item.metadata[key]).toEqual(preview[key])
		}
	})
})
