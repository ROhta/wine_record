import {describe, it, expect} from "vite-plus/test"
import {makeServerDeps} from "../fixtures/deps.js"
import {connectClient, textOf} from "../fixtures/mcp.js"

const args = {
	name: "ロゼワイン",
	style: "rose",
	vintage: 2020,
	region: {country: "フランス"},
	grapeVarieties: [{nameEn: "Grenache", nameJa: "グルナッシュ"}],
	rating: 4.5,
	drankPlace: "アカデミーデュバン",
	tasteStages: {fruitiness: "普通", astringency: "控えめ"},
	aromaDescriptors: ["Lemon", "UnknownWord"],
}

describe("preview_record 契約", () => {
	it("保存される内容と未変換の一覧を返し、保存しない", async () => {
		const {deps, upserts} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "preview_record", arguments: args})
		expect(res.isError).toBeFalsy()
		expect(res.structuredContent).toEqual({
			preview: {
				name: "ロゼワイン",
				color: "red",
				producer: null,
				region: {country: "フランス", region: null, subregion: null, commune: null},
				vintage: 2020,
				importer: null,
				store: null,
				appearanceTerms: [],
				aromaTerms: [],
				tasteTerms: ["溶け込んだ"],
				imageUrl: null,
				style: "rose",
				grapeVarieties: [{nameEn: "Grenache", nameJa: "グルナッシュ"}],
				rating: 4.5,
				alcoholPercent: null,
				drankAt: null,
				purchasedAt: null,
				drankPlace: "アカデミーデュバン",
				impression: null,
				memo: null,
				nameAlt: null,
				producerAlt: null,
			},
			unconverted: [
				{field: "tasteStages.fruitiness", value: "普通", reason: "no-mapping"},
				{field: "aromaDescriptors", value: "Lemon", reason: "no-mapping"},
				{field: "aromaDescriptors", value: "UnknownWord", reason: "no-mapping"},
			],
		})
		expect(textOf(res)).toContain("品種: Grenache / グルナッシュ")
		expect(textOf(res)).toContain("- aromaDescriptors: UnknownWord（対応する JSA 語彙なし）")
		expect(upserts).toHaveLength(0)
	})

	it("name/color 欠落はフィールド別エラーを返す", async () => {
		const res = await (await connectClient(makeServerDeps().deps)).callTool({name: "preview_record", arguments: {vintage: "NV"}})
		expect(res).toMatchObject({isError: true, structuredContent: {errors: [{field: "name"}, {field: "color"}]}})
	})

	it("record_wine は preview で見せた内容をそのまま保存する", async () => {
		const {deps, upserts} = makeServerDeps()
		const client = await connectClient(deps)
		const {preview} = (await client.callTool({name: "preview_record", arguments: args})).structuredContent as {preview: Record<string, unknown>}
		await client.callTool({name: "record_wine", arguments: args})
		const {region, ...rest} = preview
		expect(upserts[0]?.item.metadata).toEqual({...rest, ...(region as object), recordedAt: "2026-06-18T00:00:00.000Z"})
	})
})

describe("preview_record 画像契約", () => {
	const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
	const imageBase64 = jpeg.toString("base64")

	it("imageBase64 指定時は形式とサイズのみ表示し、base64 本体を含めない", async () => {
		const {deps, upserts, imageStore} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "preview_record", arguments: {name: "Chablis", color: "white", imageBase64}})
		expect(res.isError).toBeFalsy()
		expect(textOf(res)).toContain("base64 添付（JPEG、1 KiB）")
		expect(res.structuredContent).toMatchObject({image: {contentType: "image/jpeg", sizeBytes: jpeg.length}})
		expect(textOf(res)).not.toContain(imageBase64)
		expect(JSON.stringify(res.structuredContent)).not.toContain(imageBase64)
		expect(upserts).toHaveLength(0)
		expect(imageStore.puts).toHaveLength(0)
	})

	it("検証（同時指定）は record と同一経路で効く", async () => {
		const {deps} = makeServerDeps()
		const res = await (
			await connectClient(deps)
		).callTool({
			name: "preview_record",
			arguments: {name: "Chablis", color: "white", imageBase64, imageUrl: `https://img.example.com/images/${"d".repeat(64)}.jpg`},
		})
		expect(res.isError).toBe(true)
	})

	it.each([
		["サイズ超過", Buffer.concat([jpeg, Buffer.alloc(1024 * 1024)]).toString("base64")],
		["非画像", Buffer.from("hello").toString("base64")],
	])("検証（%s）は record と同一経路で効く", async (_label, bad) => {
		const {deps, upserts, imageStore} = makeServerDeps()
		const res = await (await connectClient(deps)).callTool({name: "preview_record", arguments: {name: "Chablis", color: "white", imageBase64: bad}})
		expect(res).toMatchObject({isError: true, structuredContent: {errors: [{field: "imageBase64"}]}})
		expect(upserts).toHaveLength(0)
		expect(imageStore.puts).toHaveLength(0)
	})

	it("imageUrl 指定時は従来どおり URL が表示される", async () => {
		const {deps} = makeServerDeps()
		const imageUrl = `https://img.example.com/images/${"d".repeat(64)}.jpg`
		const res = await (await connectClient(deps)).callTool({name: "preview_record", arguments: {name: "Chablis", color: "white", imageUrl}})
		expect(res.isError).toBeFalsy()
		expect(textOf(res)).toContain(`画像: ${imageUrl}`)
	})
})
